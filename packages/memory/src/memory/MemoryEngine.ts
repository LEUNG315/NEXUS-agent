import { getDb } from '@nexus-ai/storage';
import { DEFAULTS } from '@nexus-ai/shared';
import type { MemoryEntry, MemoryCategory, MemoryProfile } from '@nexus-ai/shared';
import { ProfileMemory } from './ProfileMemory.js';
import { CrossSessionMemory } from './CrossSessionMemory.js';
import type { Embedder } from '../knowledge/Embedder.js';
import { existsSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// ── CC 4-type memory files ──────────────────────────────────
const MEMORY_DIR = resolve(process.cwd(), '.nexus', 'memory');
const MEMORY_FILES = {
  memory:   '.claude-memory.md',    // general knowledge
  patterns: '.claude-patterns.md',  // code conventions
  decisions:'.claude-decisions.md', // architecture decisions
  bugs:     '.claude-bugs.md',      // known issues/fixes
};
const LOCK_FILE = '.consolidate-lock';
const MAX_MEMORY_FILE_SIZE = 25000; // 25KB per file

/**
 * Persistent memory engine backed by SQLite.
 * Stores, retrieves, prunes, and formats memory entries for session context.
 */
export class MemoryEngine {
  private profileMemory: ProfileMemory;
  private crossSessionMemory: CrossSessionMemory | null = null;

  constructor(embedder?: Embedder) {
    this.ensureTable();
    this.profileMemory = new ProfileMemory();
    if (embedder) {
      this.crossSessionMemory = new CrossSessionMemory(embedder);
    }
  }

  async storeEntry(
    entry: Omit<MemoryEntry, 'id' | 'createdAt'>,
  ): Promise<MemoryEntry> {
    const id = crypto.randomUUID();
    const createdAt = new Date().toISOString();
    const scope = entry.scope ?? 'session';
    const full: MemoryEntry = { id, createdAt, ...entry, scope };

    const db = getDb();
    db.prepare(
      `INSERT INTO memory_entries (id, session_id, content, importance, category, scope, created_at, metadata)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      full.id,
      full.sessionId,
      full.content,
      full.importance,
      full.category,
      full.scope,
      full.createdAt,
      full.metadata ? JSON.stringify(full.metadata) : null,
    );

    // Also prune after insertion if we've exceeded the limit
    await this.pruneEntries(full.sessionId);

    // Index for cross-session retrieval if embedder is available
    if (this.crossSessionMemory) {
      this.crossSessionMemory.indexEntry(full).catch(() => {
        // Indexing failures should not block the store operation
      });
    }

    return full;
  }

  async getSessionMemory(sessionId: string): Promise<MemoryEntry[]> {
    const rows = getDb()
      .prepare(
        'SELECT * FROM memory_entries WHERE session_id = ? ORDER BY importance DESC, created_at DESC',
      )
      .all(sessionId) as Array<Record<string, unknown>>;

    return rows.map((r) => this.mapRow(r));
  }

  async getMemoryContext(sessionId: string, query?: string): Promise<string> {
    const parts: string[] = [];

    // 1. Profile context (always included)
    const profileContext = this.profileMemory.getProfileContext();
    if (profileContext) {
      parts.push(profileContext);
    }

    // 2. Cross-session context (only if query provided and embedder available)
    if (query && this.crossSessionMemory) {
      const crossContext =
        await this.crossSessionMemory.getCrossSessionContext(query);
      if (crossContext) {
        parts.push(crossContext);
      }
    }

    // 3. Session memory context
    const entries = await this.getSessionMemory(sessionId);
    if (entries.length > 0) {
      const lines: string[] = ['<session_memory>'];
      for (const entry of entries) {
        const label = this.categoryLabel(entry.category);
        lines.push(`[${label}] ${entry.content}`);
      }
      lines.push('</session_memory>');
      parts.push(lines.join('\n'));
    }

    return parts.join('\n');
  }

  /** Build a user profile from all session memories. Delegates to ProfileMemory. */
  async buildProfile(): Promise<MemoryProfile> {
    return this.profileMemory.buildProfile();
  }

  async pruneEntries(sessionId: string): Promise<void> {
    const db = getDb();
    const maxEntries = DEFAULTS.MAX_SESSION_MEMORY_ENTRIES;

    const countRow = db
      .prepare('SELECT COUNT(*) as cnt FROM memory_entries WHERE session_id = ?')
      .get(sessionId) as { cnt: number };

    if (countRow.cnt <= maxEntries) return;

    // Delete the lowest-importance, oldest entries beyond the limit
    db.prepare(
      `DELETE FROM memory_entries WHERE id IN (
         SELECT id FROM memory_entries WHERE session_id = ?
         ORDER BY importance ASC, created_at ASC
         LIMIT ?
       )`,
    ).run(sessionId, countRow.cnt - maxEntries);
  }

  private ensureTable(): void {
    const db = getDb();
    db.exec(`
      CREATE TABLE IF NOT EXISTS memory_entries (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        content TEXT NOT NULL,
        importance REAL NOT NULL DEFAULT 0.5,
        category TEXT NOT NULL CHECK (category IN ('fact', 'preference', 'decision', 'summary', 'pattern', 'bug', 'insight', 'error')),
        scope TEXT NOT NULL DEFAULT 'session' CHECK (scope IN ('session', 'cross-session', 'profile')),
        created_at TEXT NOT NULL,
        metadata TEXT
      )
    `);
    db.exec(
      `CREATE INDEX IF NOT EXISTS idx_memory_entries_session ON memory_entries(session_id)`,
    );

    // Migration: add scope column to existing tables that lack it
    try {
      db.exec(`ALTER TABLE memory_entries ADD COLUMN scope TEXT NOT NULL DEFAULT 'session' CHECK (scope IN ('session', 'cross-session', 'profile'))`);
    } catch {
      // Column already exists — safe to ignore
    }
  }

  private mapRow(r: Record<string, unknown>): MemoryEntry {
    return {
      id: r.id as string,
      sessionId: r.session_id as string,
      content: r.content as string,
      importance: r.importance as number,
      category: r.category as MemoryCategory,
      scope: (r.scope as MemoryEntry['scope']) ?? 'session',
      createdAt: r.created_at as string,
      metadata: r.metadata ? JSON.parse(r.metadata as string) : undefined,
    };
  }

  private categoryLabel(category: MemoryCategory): string {
    switch (category) {
      case 'fact': return 'FACT';
      case 'preference': return 'PREF';
      case 'decision': return 'DECISION';
      case 'summary': return 'SUMMARY';
      case 'pattern': return 'PATTERN';
      case 'bug': return 'BUG';
      case 'insight': return 'INSIGHT';
      case 'error': return 'ERROR';
      default: return 'MEM';
    }
  }

  // ── CC-style memory consolidation (dreaming) ──────────────

  /** Consolidate cross-session memories into 4-type files. From CC L5-L6. */
  async consolidate(): Promise<string> {
    const lockPath = resolve(MEMORY_DIR, LOCK_FILE);

    // Lock file mutual exclusion
    if (existsSync(lockPath)) {
      try {
        const lockData = JSON.parse(readFileSync(lockPath, 'utf-8'));
        const age = Date.now() - lockData.ts;
        if (age < 300_000) return 'Consolidation skipped: another task is running'; // 5 min lock
        // Stale lock — proceed
      } catch { /* corrupted lock — proceed */ }
    }

    mkdirSync(MEMORY_DIR, { recursive: true });
    writeFileSync(lockPath, JSON.stringify({ pid: process.pid, ts: Date.now() }), 'utf-8');

    try {
      // 1. Survey: read existing memory files
      const existing: Record<string, string> = {};
      for (const [key, filename] of Object.entries(MEMORY_FILES)) {
        const path = resolve(MEMORY_DIR, filename);
        existing[key] = existsSync(path) ? readFileSync(path, 'utf-8') : '';
      }

      // 2. Collect: get all cross-session entries not yet merged
      const db = getDb();
      const rows = db.prepare(
        "SELECT * FROM memory_entries WHERE scope = 'cross-session' AND category IN ('fact','pattern','decision','bug','insight','error') ORDER BY importance DESC"
      ).all() as Array<Record<string, unknown>>;

      if (rows.length === 0) return 'No new memories to consolidate';

      const entries = rows.map(r => this.mapRow(r));

      // 3. Merge: categorize and append to files
      const merged: Record<string, string[]> = { memory: [], patterns: [], decisions: [], bugs: [] };

      for (const entry of entries) {
        const content = entry.content.slice(0, 500);
        if (entry.category === 'pattern') merged.patterns.push(`- ${content}`);
        else if (entry.category === 'decision') merged.decisions.push(`- ${content}`);
        else if (entry.category === 'bug') merged.bugs.push(`- ${content}`);
        else merged.memory.push(`- ${content}`);
      }

      // Append to existing files, capping size
      for (const [key, filename] of Object.entries(MEMORY_FILES)) {
        const newLines = merged[key];
        if (newLines.length === 0) continue;
        const path = resolve(MEMORY_DIR, filename);
        let content = existing[key] || `# ${key === 'memory' ? 'General Knowledge' : key === 'patterns' ? 'Code Patterns & Conventions' : key === 'decisions' ? 'Architecture Decisions' : 'Known Bugs & Fixes'}\n\n`;
        content += newLines.join('\n') + '\n';
        if (content.length > MAX_MEMORY_FILE_SIZE) {
          content = content.slice(-MAX_MEMORY_FILE_SIZE); // keep most recent
        }
        writeFileSync(path, content, 'utf-8');
      }

      // 4. Organize: update MEMORY.md index
      const indexPath = resolve(MEMORY_DIR, 'MEMORY.md');
      const indexLines: string[] = ['# Memory Index\n'];
      for (const [key, filename] of Object.entries(MEMORY_FILES)) {
        const path = resolve(MEMORY_DIR, filename);
        if (existsSync(path)) {
          const size = readFileSync(path, 'utf-8').length;
          indexLines.push(`- [${key}](${filename}) — ${size} bytes`);
        }
      }
      writeFileSync(indexPath, indexLines.join('\n'), 'utf-8');

      return `Consolidated ${entries.length} memories into ${Object.values(MEMORY_FILES).join(', ')}`;
    } catch (err) {
      return `Consolidation failed: ${err instanceof Error ? err.message : String(err)}`;
    } finally {
      try { const { unlinkSync } = require('node:fs'); unlinkSync(lockPath); } catch { /* ok */ }
    }
  }

  /** Read all consolidated memory files as context. */
  readConsolidatedMemory(): string {
    const parts: string[] = [];
    for (const [key, filename] of Object.entries(MEMORY_FILES)) {
      const path = resolve(MEMORY_DIR, filename);
      if (existsSync(path)) {
        const content = readFileSync(path, 'utf-8');
        if (content.trim()) parts.push(`## ${key}\n\n${content}`);
      }
    }
    return parts.join('\n\n');
  }
}
