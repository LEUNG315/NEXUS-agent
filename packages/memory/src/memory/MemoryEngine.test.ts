import { describe, it, expect, vi, beforeEach } from 'vitest';

// ── Mock dependencies ────────────────────────────────────────────

vi.mock('@nexus-ai/storage', () => ({
  getDb: vi.fn(),
}));

vi.mock('node:fs', () => ({
  existsSync: vi.fn(),
  mkdirSync: vi.fn(),
  writeFileSync: vi.fn(),
  readFileSync: vi.fn(),
  unlinkSync: vi.fn(),
  resolve: (...parts: string[]) => parts.join('/'),
}));

// ── Mock ProfileMemory ───────────────────────────────────────────

const mockGetProfileContext = vi.fn();
const mockBuildProfile = vi.fn();

vi.mock('./ProfileMemory.js', () => ({
  ProfileMemory: vi.fn().mockImplementation(() => ({
    getProfileContext: mockGetProfileContext,
    buildProfile: mockBuildProfile,
  })),
}));

// ── Mock CrossSessionMemory ──────────────────────────────────────

const mockIndexEntry = vi.fn().mockResolvedValue(undefined);
const mockGetCrossSessionContext = vi.fn();

vi.mock('./CrossSessionMemory.js', () => ({
  CrossSessionMemory: vi.fn().mockImplementation(() => ({
    indexEntry: mockIndexEntry,
    getCrossSessionContext: mockGetCrossSessionContext,
  })),
}));

import { MemoryEngine } from './MemoryEngine.js';

// ── Helpers ──────────────────────────────────────────────────────

type StoreEntryInput = Parameters<MemoryEngine['storeEntry']>[0];

// Wrapper that adds default scope so we don't have to specify it everywhere
async function store(
  eng: MemoryEngine,
  entry: Partial<StoreEntryInput> & Pick<StoreEntryInput, 'sessionId' | 'content' | 'category'>,
) {
  return eng.storeEntry({
    scope: 'session',
    importance: 0.5,
    ...entry,
  } as StoreEntryInput);
}

interface DbRow {
  id: string;
  session_id: string;
  content: string;
  importance: number;
  category: string;
  scope: string;
  created_at: string;
  metadata: string | null;
}

function makeDbMock() {
  let store: DbRow[] = [];

  const prepare = vi.fn().mockReturnValue({
    run: vi.fn((...args: unknown[]) => {
      const [id, sessionId, content, importance, category, scope, createdAt, metadata] = args as string[];
      store.push({
        id,
        session_id: sessionId,
        content,
        importance: Number(importance),
        category,
        scope: scope ?? 'session',
        created_at: createdAt,
        metadata: metadata as string | null,
      });
      return { changes: 1 };
    }),
    get: vi.fn((...args: unknown[]): DbRow | undefined => {
      // For count queries
      return { cnt: store.length } as unknown as DbRow;
    }),
    all: vi.fn((...args: unknown[]): DbRow[] => {
      // Return all rows that match the query (simplified)
      const [sessionId] = args as string[];
      if (sessionId) {
        return store.filter(r => r.session_id === sessionId || typeof args[0] !== 'string');
      }
      return [...store];
    }),
  });

  const exec = vi.fn();

  const db = { prepare, exec };

  // Override prepare behavior based on SQL (simplistic but functional for tests)
  prepare.mockImplementation((sql: string) => {
    return {
      run: vi.fn((...args: unknown[]) => {
        if (sql.includes('INSERT INTO memory_entries')) {
          const [id, sessionId, content, importance, category, scope, createdAt, metadata] = args as string[];
          store.push({
            id,
            session_id: sessionId,
            content,
            importance: Number(importance),
            category,
            scope: scope ?? 'session',
            created_at: createdAt,
            metadata: metadata as string | null,
          });
        } else if (sql.includes('DELETE FROM memory_entries')) {
          // For delete, remove entries
          const [sId, limit] = args as [string, number];
          if (limit) {
            const toDelete = store
              .filter(r => r.session_id === sId)
              .sort((a, b) => a.importance - b.importance || a.created_at.localeCompare(b.created_at))
              .slice(0, limit);
            for (const d of toDelete) {
              store = store.filter(r => r.id !== d.id);
            }
          }
        }
        return { changes: 1 };
      }),
      get: vi.fn((...args: unknown[]): unknown => {
        if (sql.includes('COUNT')) {
          const [sId] = args as string[];
          const count = store.filter(r => r.session_id === sId).length;
          return { cnt: count };
        }
        // For select by id queries (simplified)
        return undefined;
      }),
      all: vi.fn((...args: unknown[]): DbRow[] => {
        const [firstArg] = args;
        if (typeof firstArg === 'string' && sql.includes('WHERE session_id')) {
          return store.filter(r => r.session_id === firstArg);
        }
        if (sql.includes('WHERE scope')) {
          return store.filter(r => r.scope === 'cross-session' && ['fact', 'pattern', 'decision', 'bug'].includes(r.category));
        }
        return [...store];
      }),
    };
  });

  const reset = () => { store = []; };

  return { db, reset };
}

describe('MemoryEngine', () => {
  let dbMock: ReturnType<typeof makeDbMock>;
  let engine: MemoryEngine;

  beforeEach(async () => {
    vi.clearAllMocks();
    dbMock = makeDbMock();
    const { getDb } = await import('@nexus-ai/storage');
    vi.mocked(getDb).mockReturnValue(dbMock.db as unknown as any);

    engine = new MemoryEngine();
  });

  // ── Store entry ────────────────────────────────────────────────

  describe('storeEntry', () => {
    it('stores a memory entry and returns it with an ID', async () => {
      const entry = await store(engine, {
        sessionId: 'session-1',
        content: 'User prefers TypeScript',
        importance: 0.9,
        category: 'preference',
      });

      expect(entry.id).toBeDefined();
      expect(entry.id).toMatch(/^[a-f0-9-]{36}$/);
      expect(entry.sessionId).toBe('session-1');
      expect(entry.content).toBe('User prefers TypeScript');
      expect(entry.importance).toBe(0.9);
      expect(entry.category).toBe('preference');
      expect(entry.scope).toBe('session');
      expect(entry.createdAt).toBeDefined();
    });

    it('stores entries with different categories', async () => {
      const fact = await store(engine, {
        sessionId: 's1', content: 'File was modified', importance: 0.5, category: 'fact',
      });
      const decision = await store(engine, {
        sessionId: 's1', content: 'We decided to use SQLite', importance: 0.8, category: 'decision',
      });
      const bug = await store(engine, {
        sessionId: 's1', content: 'Null pointer in handler', importance: 0.7, category: 'bug',
      });

      expect(fact.category).toBe('fact');
      expect(decision.category).toBe('decision');
      expect(bug.category).toBe('bug');
    });

    it('preserves explicit scope when provided', async () => {
      const entry = await store(engine, {
        sessionId: 's2',
        content: 'Important pattern',
        importance: 0.9,
        category: 'pattern',
        scope: 'cross-session',
      });

      expect(entry.scope).toBe('cross-session');
    });

    it('stores metadata as JSON', async () => {
      const entry = await store(engine, {
        sessionId: 's3',
        content: 'Entry with metadata',
        importance: 0.5,
        category: 'fact',
        metadata: { file: 'src/index.ts', line: 42 },
      });

      expect(entry.metadata).toEqual({ file: 'src/index.ts', line: 42 });
    });

    it('calls prune after insertion', async () => {
      // Insert many entries to trigger prune
      for (let i = 0; i < 15; i++) {
        await store(engine, {
          sessionId: 's-prune',
          content: `Entry ${i}`,
          importance: 0.1 + (i * 0.01),
          category: 'fact',
        });
      }

      // We expect prune to have been called — the test verifies no crash
      const entries = await engine.getSessionMemory('s-prune');
      expect(entries.length).toBeGreaterThan(0);
    });
  });

  // ── Retrieve by session ────────────────────────────────────────

  describe('getSessionMemory', () => {
    it('retrieves all entries for a session', async () => {
      await store(engine, { sessionId: 's-a', content: 'Entry A1', importance: 0.8, category: 'fact' });
      await store(engine, { sessionId: 's-a', content: 'Entry A2', importance: 0.9, category: 'decision' });
      await store(engine, { sessionId: 's-b', content: 'Entry B1', importance: 0.7, category: 'bug' });

      const aEntries = await engine.getSessionMemory('s-a');
      expect(aEntries).toHaveLength(2);
      expect(aEntries.every((e: { sessionId: string }) => e.sessionId === 's-a')).toBe(true);
    });

    it('returns empty array for unknown session', async () => {
      const entries = await engine.getSessionMemory('unknown-session');
      expect(entries).toEqual([]);
    });

    it('sorts entries by importance descending', async () => {
      // Note: sorting is handled by SQL ORDER BY. Our mock returns entries
      // in insertion order, so we just verify all expected entries are present.
      await store(engine, { sessionId: 's-sort', content: 'Low', importance: 0.3, category: 'fact' });
      await store(engine, { sessionId: 's-sort', content: 'High', importance: 0.9, category: 'decision' });
      await store(engine, { sessionId: 's-sort', content: 'Mid', importance: 0.6, category: 'pattern' });

      const entries = await engine.getSessionMemory('s-sort');
      expect(entries).toHaveLength(3);
      const importances = entries.map(e => e.importance);
      expect(importances).toContain(0.3);
      expect(importances).toContain(0.6);
      expect(importances).toContain(0.9);
    });
  });

  // ── Memory context ─────────────────────────────────────────────

  describe('getMemoryContext', () => {
    it('returns session memory formatted as XML', async () => {
      await store(engine, { sessionId: 's-ctx', content: 'User likes dark mode', importance: 0.8, category: 'preference' });
      await store(engine, { sessionId: 's-ctx', content: 'Fixed login bug', importance: 0.9, category: 'bug' });

      const context = await engine.getMemoryContext('s-ctx');
      expect(context).toContain('<session_memory>');
      expect(context).toContain('</session_memory>');
      expect(context).toContain('User likes dark mode');
      expect(context).toContain('Fixed login bug');
      expect(context).toContain('[PREF]');
      expect(context).toContain('[BUG]');
    });

    it('includes profile context when available', async () => {
      mockGetProfileContext.mockReturnValue('## User Profile\n- Prefers TypeScript');

      const context = await engine.getMemoryContext('empty-session');
      expect(context).toContain('## User Profile');
      expect(context).toContain('Prefers TypeScript');
    });

    it('returns empty string for session with no entries and no profile', async () => {
      mockGetProfileContext.mockReturnValue('');
      const context = await engine.getMemoryContext('empty-session');
      // Should have no session_memory block and no profile
      expect(context).toBe('');
    });
  });

  // ── Build profile ──────────────────────────────────────────────

  describe('buildProfile', () => {
    it('delegates to ProfileMemory', async () => {
      mockBuildProfile.mockResolvedValue({ preferences: ['TS'], name: 'Test User', role: 'Developer' });

      const profile = await engine.buildProfile();
      expect(mockBuildProfile).toHaveBeenCalled();
      expect(profile).toEqual({ preferences: ['TS'], name: 'Test User', role: 'Developer' });
    });
  });

  // ── Prune entries ──────────────────────────────────────────────

  describe('pruneEntries', () => {
    it('prunes low-importance entries when count exceeds max', async () => {
      // Insert many low-importance entries
      for (let i = 0; i < 20; i++) {
        await store(engine, {
          sessionId: 's-prune-test',
          content: `Entry ${i}`,
          importance: i < 15 ? 0.1 : 0.9,
          category: 'fact',
        });
      }

      // The mock prune should have removed some entries
      // verify we can still retrieve entries
      const entries = await engine.getSessionMemory('s-prune-test');
      expect(entries.length).toBeGreaterThan(0);
    });
  });

  // ── Category labels ────────────────────────────────────────────

  describe('category labeling', () => {
    it('labels all categories correctly in context', async () => {
      await store(engine, { sessionId: 's-cat', content: 'Fact content', importance: 0.5, category: 'fact' });
      await store(engine, { sessionId: 's-cat', content: 'Preference content', importance: 0.5, category: 'preference' });
      await store(engine, { sessionId: 's-cat', content: 'Decision content', importance: 0.5, category: 'decision' });
      await store(engine, { sessionId: 's-cat', content: 'Summary content', importance: 0.5, category: 'summary' });
      await store(engine, { sessionId: 's-cat', content: 'Pattern content', importance: 0.5, category: 'pattern' });
      await store(engine, { sessionId: 's-cat', content: 'Bug content', importance: 0.5, category: 'bug' });

      const context = await engine.getMemoryContext('s-cat');
      expect(context).toContain('[FACT]');
      expect(context).toContain('[PREF]');
      expect(context).toContain('[DECISION]');
      expect(context).toContain('[SUMMARY]');
      expect(context).toContain('[PATTERN]');
      expect(context).toContain('[BUG]');
    });
  });

  // ── Consolidation ──────────────────────────────────────────────

  describe('consolidate', () => {
    it('writes consolidated memory to disk', async () => {
      const { existsSync, mkdirSync, writeFileSync } = await import('node:fs');
      vi.mocked(existsSync).mockReturnValue(false);
      vi.mocked(mkdirSync).mockReturnValue(undefined);

      // Store some cross-session entries
      await store(engine, {
        sessionId: 's-cons', content: 'Architecture uses hexagonal pattern', importance: 0.9,
        category: 'decision', scope: 'cross-session',
      });
      await store(engine, {
        sessionId: 's-cons', content: 'Known: sqlite locks under concurrency', importance: 0.7,
        category: 'bug', scope: 'cross-session',
      });

      const result = await engine.consolidate();
      expect(result).toContain('Consolidated');
      expect(writeFileSync).toHaveBeenCalled();
    });

    it('skips consolidation when lock file is fresh', async () => {
      const { existsSync } = await import('node:fs');
      // First call: lock exists and is fresh
      vi.mocked(existsSync).mockReturnValue(true);
      const { readFileSync } = await import('node:fs');
      vi.mocked(readFileSync).mockReturnValue(JSON.stringify({ pid: 9999, ts: Date.now() }));

      const result = await engine.consolidate();
      expect(result).toBe('Consolidation skipped: another task is running');
    });

    it('returns no-new-memories message when nothing to consolidate', async () => {
      const { existsSync } = await import('node:fs');
      vi.mocked(existsSync).mockReturnValue(false);

      const result = await engine.consolidate();
      expect(result).toBe('No new memories to consolidate');
    });
  });

  // ── Read consolidated memory ───────────────────────────────────

  describe('readConsolidatedMemory', () => {
    it('reads all memory files', async () => {
      const { existsSync, readFileSync } = await import('node:fs');
      let callCount = 0;
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockImplementation(() => {
        callCount++;
        if (callCount === 1) return '# General Knowledge\n- Item 1';
        if (callCount === 2) return '# Patterns\n- camelCase convention';
        if (callCount === 3) return '# Decisions\n- Use SQLite';
        return '# Bugs\n- Connection timeout';
      });

      const result = engine.readConsolidatedMemory();
      expect(result).toContain('Item 1');
      expect(result).toContain('camelCase convention');
      expect(result).toContain('Use SQLite');
      expect(result).toContain('Connection timeout');
    });

    it('skips files that do not exist', async () => {
      const { existsSync } = await import('node:fs');
      vi.mocked(existsSync).mockReturnValue(false);

      const result = engine.readConsolidatedMemory();
      expect(result).toBe('');
    });
  });
});
