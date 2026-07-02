import { getDb } from '@nexus-ai/storage';
import type { MemoryProfile, MemoryEntry } from '@nexus-ai/shared';

/**
 * Builds and maintains a persistent user profile from memory entries.
 * Stores preferences, facts, and decisions in a SQLite memory_profile table.
 */
export class ProfileMemory {
  constructor() {
    this.ensureTable();
  }

  /** Build a complete user profile from all session and profile-scoped memory entries. */
  buildProfile(): MemoryProfile {
    const db = getDb();

    // Collect from in-memory entries table (profile-scoped and cross-session entries)
    const rows = db
      .prepare(
        "SELECT content, category, created_at FROM memory_entries WHERE scope IN ('profile', 'cross-session') ORDER BY importance DESC, created_at DESC",
      )
      .all() as Array<{ content: string; category: string; created_at: string }>;

    // Also load from the dedicated memory_profile table for persisted profile items
    const profileRows = db
      .prepare(
        'SELECT content, category, created_at FROM memory_profile ORDER BY importance DESC, updated_at DESC',
      )
      .all() as Array<{ content: string; category: string; created_at: string }>;

    const allRows = [...rows, ...profileRows];

    const preferences: Record<string, string> = {};
    const facts: string[] = [];
    const recentDecisions: string[] = [];

    for (const row of allRows) {
      switch (row.category) {
        case 'preference': {
          // Parse "key: value" or "key=value" preference strings
          const match = row.content.match(/^([^:=]+)[:=](.*)/);
          if (match) {
            const key = match[1].trim();
            const value = match[2].trim();
            // Only set if not already present (first/highest importance wins)
            if (!(key in preferences)) {
              preferences[key] = value;
            }
          }
          break;
        }
        case 'fact':
          if (!facts.includes(row.content)) {
            facts.push(row.content);
          }
          break;
        case 'decision':
          if (!recentDecisions.includes(row.content)) {
            recentDecisions.push(row.content);
          }
          break;
      }
    }

    return { preferences, facts, recentDecisions };
  }

  /** Incrementally update the profile with a new entry, persisting to the profile table. */
  updateProfile(entry: MemoryEntry): void {
    const db = getDb();

    if (entry.category === 'preference') {
      const match = entry.content.match(/^([^:=]+)[:=](.*)/);
      if (match) {
        const key = match[1].trim();
        const value = match[2].trim();
        // Upsert: replace if key already exists
        const existing = db
          .prepare('SELECT id FROM memory_profile WHERE content LIKE ?')
          .get(`${key}:%`) as { id: string } | undefined;
        if (existing) {
          db.prepare(
            'UPDATE memory_profile SET content = ?, importance = ?, updated_at = ? WHERE id = ?',
          ).run(entry.content, entry.importance, new Date().toISOString(), existing.id);
        } else {
          db.prepare(
            'INSERT INTO memory_profile (id, category, content, importance, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
          ).run(
            crypto.randomUUID(),
            entry.category,
            entry.content,
            entry.importance,
            new Date().toISOString(),
            new Date().toISOString(),
          );
        }
      }
    } else {
      // For facts and decisions: avoid exact duplicates
      const exists = db
        .prepare('SELECT id FROM memory_profile WHERE content = ? AND category = ?')
        .get(entry.content, entry.category);
      if (!exists) {
        db.prepare(
          'INSERT INTO memory_profile (id, category, content, importance, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
        ).run(
          crypto.randomUUID(),
          entry.category,
          entry.content,
          entry.importance,
          new Date().toISOString(),
          new Date().toISOString(),
        );
      }
    }
  }

  /** Get the formatted profile text for system prompt injection. */
  getProfileContext(): string {
    const profile = this.buildProfile();
    const lines: string[] = ['<user_profile>'];

    if (Object.keys(profile.preferences).length > 0) {
      lines.push('  <preferences>');
      for (const [key, value] of Object.entries(profile.preferences)) {
        lines.push(`    ${key}: ${value}`);
      }
      lines.push('  </preferences>');
    }

    if (profile.facts.length > 0) {
      lines.push('  <facts>');
      for (const fact of profile.facts) {
        lines.push(`    - ${fact}`);
      }
      lines.push('  </facts>');
    }

    if (profile.recentDecisions.length > 0) {
      lines.push('  <recent_decisions>');
      for (const decision of profile.recentDecisions) {
        lines.push(`    - ${decision}`);
      }
      lines.push('  </recent_decisions>');
    }

    lines.push('</user_profile>');

    // Return empty string if no profile data exists
    if (lines.length === 2) return '';

    return lines.join('\n');
  }

  private ensureTable(): void {
    const db = getDb();
    db.exec(`
      CREATE TABLE IF NOT EXISTS memory_profile (
        id TEXT PRIMARY KEY,
        category TEXT NOT NULL CHECK (category IN ('preference', 'fact', 'decision')),
        content TEXT NOT NULL,
        importance REAL NOT NULL DEFAULT 0.5,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )
    `);
    db.exec(
      `CREATE INDEX IF NOT EXISTS idx_memory_profile_category ON memory_profile(category)`,
    );
  }
}
