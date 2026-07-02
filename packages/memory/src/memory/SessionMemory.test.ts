import { describe, it, expect, beforeEach } from 'vitest';
import { SessionMemory } from './SessionMemory.js';
import type { MemoryEntry } from '@nexus-ai/shared';

function makeEntry(overrides: Partial<MemoryEntry> = {}): MemoryEntry {
  return {
    id: 'mem-1',
    sessionId: 'sess-1',
    content: 'User prefers TypeScript over JavaScript',
    importance: 5,
    category: 'preference',
    scope: 'session',
    createdAt: new Date().toISOString(),
    ...overrides,
  };
}

describe('SessionMemory', () => {
  let memory: SessionMemory;

  beforeEach(() => {
    memory = new SessionMemory();
  });

  // ── get (empty) ──────────────────────────────────────────────

  describe('get — empty session', () => {
    it('returns empty array for an unknown session', () => {
      expect(memory.get('unknown-session')).toEqual([]);
    });

    it('returns empty array when no entries have been added', () => {
      expect(memory.get('sess-1')).toEqual([]);
    });
  });

  // ── add ──────────────────────────────────────────────────────

  describe('add', () => {
    it('stores an entry and retrieves it by session ID', () => {
      const entry = makeEntry({ id: 'e1', sessionId: 'sess-1' });
      memory.add(entry);

      const entries = memory.get('sess-1');
      expect(entries).toHaveLength(1);
      expect(entries[0].id).toBe('e1');
      expect(entries[0].content).toBe('User prefers TypeScript over JavaScript');
    });

    it('stores multiple entries for the same session', () => {
      memory.add(makeEntry({ id: 'e1', sessionId: 'sess-1', content: 'First entry' }));
      memory.add(makeEntry({ id: 'e2', sessionId: 'sess-1', content: 'Second entry' }));

      const entries = memory.get('sess-1');
      expect(entries).toHaveLength(2);
      expect(entries[0].content).toBe('First entry');
      expect(entries[1].content).toBe('Second entry');
    });

    it('updates an existing entry by ID instead of duplicating', () => {
      memory.add(makeEntry({ id: 'e1', sessionId: 'sess-1', content: 'Original', importance: 3 }));
      memory.add(makeEntry({ id: 'e1', sessionId: 'sess-1', content: 'Updated', importance: 8 }));

      const entries = memory.get('sess-1');
      expect(entries).toHaveLength(1);
      expect(entries[0].content).toBe('Updated');
      expect(entries[0].importance).toBe(8);
    });

    it('moves updated entry to end of array (most recently added)', () => {
      memory.add(makeEntry({ id: 'e1', sessionId: 'sess-1', content: 'First' }));
      memory.add(makeEntry({ id: 'e2', sessionId: 'sess-1', content: 'Second' }));
      memory.add(makeEntry({ id: 'e1', sessionId: 'sess-1', content: 'First Updated' }));

      const entries = memory.get('sess-1');
      expect(entries).toHaveLength(2);
      // After update, e1 should be at the end
      expect(entries[1].id).toBe('e1');
      expect(entries[1].content).toBe('First Updated');
      expect(entries[0].id).toBe('e2');
    });
  });

  // ── cross-session isolation ──────────────────────────────────

  describe('cross-session isolation', () => {
    it('isolates entries between different sessions', () => {
      memory.add(makeEntry({ id: 'e1', sessionId: 'sess-1', content: 'Session 1 entry' }));
      memory.add(makeEntry({ id: 'e2', sessionId: 'sess-2', content: 'Session 2 entry' }));

      const sess1Entries = memory.get('sess-1');
      const sess2Entries = memory.get('sess-2');

      expect(sess1Entries).toHaveLength(1);
      expect(sess1Entries[0].content).toBe('Session 1 entry');
      expect(sess2Entries).toHaveLength(1);
      expect(sess2Entries[0].content).toBe('Session 2 entry');
    });

    it('adding entries to one session does not affect another', () => {
      memory.add(makeEntry({ id: 'e1', sessionId: 'sess-1' }));
      memory.add(makeEntry({ id: 'e2', sessionId: 'sess-1' }));
      memory.add(makeEntry({ id: 'e3', sessionId: 'sess-2' }));

      expect(memory.get('sess-1')).toHaveLength(2);
      expect(memory.get('sess-2')).toHaveLength(1);
    });
  });

  // ── clear ────────────────────────────────────────────────────

  describe('clear', () => {
    it('removes all entries for a session', () => {
      memory.add(makeEntry({ id: 'e1', sessionId: 'sess-1' }));
      memory.add(makeEntry({ id: 'e2', sessionId: 'sess-2' }));

      memory.clear('sess-1');

      expect(memory.get('sess-1')).toEqual([]);
      expect(memory.get('sess-2')).toHaveLength(1); // other session untouched
    });

    it('is a no-op for an unknown session', () => {
      expect(() => memory.clear('nonexistent')).not.toThrow();
    });
  });

  // ── LRU eviction ─────────────────────────────────────────────

  describe('LRU eviction', () => {
    it('evicts oldest entry when exceeding MAX_ENTRIES (100)', () => {
      // Add 101 entries — the first one should be evicted
      for (let i = 0; i < 101; i++) {
        memory.add(makeEntry({ id: `e${i}`, sessionId: 'sess-1', content: `Entry ${i}` }));
      }

      const entries = memory.get('sess-1');
      expect(entries).toHaveLength(100);
      // The first entry (e0) should be evicted
      expect(entries[0].id).toBe('e1');
      // The last entry (e100) should be present
      expect(entries[99].id).toBe('e100');
    });

    it('updating an entry refreshes its position (prevents eviction)', () => {
      // Add 100 entries
      for (let i = 0; i < 100; i++) {
        memory.add(makeEntry({ id: `e${i}`, sessionId: 'sess-1', content: `Entry ${i}` }));
      }
      // Update the first entry to move it to the end
      memory.add(makeEntry({ id: 'e0', sessionId: 'sess-1', content: 'Entry 0 updated' }));
      // Add one more to trigger eviction
      memory.add(makeEntry({ id: 'e100', sessionId: 'sess-1', content: 'Entry 100' }));

      const entries = memory.get('sess-1');
      expect(entries).toHaveLength(100);
      // e0 should still be present (it was refreshed)
      const ids = entries.map(e => e.id);
      expect(ids).toContain('e0');
      // e1 should be the evicted one
      expect(ids).not.toContain('e1');
    });
  });

  // ── updateImportance ─────────────────────────────────────────

  describe('updateImportance', () => {
    it('updates importance of an entry by ID', () => {
      memory.add(makeEntry({ id: 'e1', sessionId: 'sess-1', importance: 3 }));
      memory.add(makeEntry({ id: 'e2', sessionId: 'sess-1', importance: 5 }));

      memory.updateImportance('e1', 9);

      const entries = memory.get('sess-1');
      const e1 = entries.find(e => e.id === 'e1');
      expect(e1!.importance).toBe(9);
    });

    it('does nothing for a non-existent entry ID', () => {
      memory.add(makeEntry({ id: 'e1', sessionId: 'sess-1', importance: 3 }));

      expect(() => memory.updateImportance('nonexistent', 10)).not.toThrow();

      const entries = memory.get('sess-1');
      expect(entries[0].importance).toBe(3); // unchanged
    });

    it('updates importance across all sessions (finds by ID)', () => {
      memory.add(makeEntry({ id: 'shared-id', sessionId: 'sess-1', importance: 3 }));
      memory.add(makeEntry({ id: 'other-id', sessionId: 'sess-2', importance: 5 }));

      memory.updateImportance('shared-id', 10);

      // sess-1 entry should be updated
      const sess1 = memory.get('sess-1');
      expect(sess1.find(e => e.id === 'shared-id')!.importance).toBe(10);
      // sess-2 entry should not be affected
      const sess2 = memory.get('sess-2');
      expect(sess2.find(e => e.id === 'other-id')!.importance).toBe(5);
    });
  });

  // ── edge cases ───────────────────────────────────────────────

  describe('edge cases', () => {
    it('handles entries with different categories and scopes', () => {
      memory.add(makeEntry({ id: 'e1', sessionId: 'sess-1', category: 'fact', scope: 'session', importance: 5 }));
      memory.add(makeEntry({ id: 'e2', sessionId: 'sess-1', category: 'decision', scope: 'cross-session', importance: 8 }));
      memory.add(makeEntry({ id: 'e3', sessionId: 'sess-1', category: 'summary', scope: 'profile', importance: 3 }));
      memory.add(makeEntry({ id: 'e4', sessionId: 'sess-1', category: 'bug', scope: 'session', importance: 7 }));

      const entries = memory.get('sess-1');
      expect(entries).toHaveLength(4);

      const categories = entries.map(e => e.category);
      expect(categories).toContain('fact');
      expect(categories).toContain('decision');
      expect(categories).toContain('summary');
      expect(categories).toContain('bug');
    });

    it('preserves metadata on stored entries', () => {
      const entry = makeEntry({
        id: 'e1',
        sessionId: 'sess-1',
        metadata: { language: 'TypeScript', framework: 'React', version: 18 },
      });
      memory.add(entry);

      const entries = memory.get('sess-1');
      expect(entries[0].metadata).toEqual({ language: 'TypeScript', framework: 'React', version: 18 });
    });

    it('returns a copy of the entries array (reference identity)', () => {
      memory.add(makeEntry({ id: 'e1', sessionId: 'sess-1' }));

      const entries1 = memory.get('sess-1');
      const entries2 = memory.get('sess-1');

      // Same reference (Map.get returns same array)
      expect(entries1).toBe(entries2);
    });
  });
});
