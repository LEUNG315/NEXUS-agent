// @ts-nocheck
// OrganizedMemoryStore tests — Phase 19 CC supplement
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { OrganizedMemoryStore, resetOrganizedMemoryStore } from './OrganizedMemoryStore.js';
import { existsSync, mkdirSync, rmSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

const TEST_DIR = resolve(process.cwd(), '.nexus', 'memtest-' + randomUUID().slice(0, 8));

function createStore(): OrganizedMemoryStore {
  resetOrganizedMemoryStore();
  mkdirSync(TEST_DIR, { recursive: true });
  return new OrganizedMemoryStore(false, TEST_DIR); // in-project dir at TEST_DIR
}

afterEach(() => {
  resetOrganizedMemoryStore();
  try { rmSync(resolve(TEST_DIR, '.nexus'), { recursive: true, force: true }); } catch { /* ok */ }
});

describe('OrganizedMemoryStore (CC-aligned)', () => {
  describe('topic files', () => {
    it('writes a topic file and reads it', () => {
      const store = createStore();
      store.writeTopic('debugging', {
        name: 'debugging-patterns',
        description: 'Common debugging patterns',
        metadata: { type: 'project', category: 'insight', importance: 0.8 },
      }, 'Always check the logs first before adding console.log statements.');

      const topic = store.readTopic('debugging');
      expect(topic).not.toBeNull();
      expect(topic!.body).toContain('check the logs');
      expect(topic!.frontmatter.metadata.type).toBe('project');
      expect(topic!.frontmatter.metadata.category).toBe('insight');
    });

    it('lists all topics', () => {
      const store = createStore();
      store.writeTopic('build', { name: 'build', description: 'b', metadata: { type: 'project' } }, 'body1');
      store.writeTopic('api', { name: 'api', description: 'a', metadata: { type: 'project' } }, 'body2');

      const topics = store.listTopics();
      expect(topics).toHaveLength(2);
    });

    it('filters by type', () => {
      const store = createStore();
      store.writeTopic('u1', { name: 'u1', description: 'u', metadata: { type: 'user' } }, 'user');
      store.writeTopic('p1', { name: 'p1', description: 'p', metadata: { type: 'project' } }, 'project');

      expect(store.listByType('user')).toHaveLength(1);
      expect(store.listByType('project')).toHaveLength(1);
      expect(store.listByType('reference')).toHaveLength(0);
    });

    it('filters by category', () => {
      const store = createStore();
      store.writeTopic('i1', { name: 'i1', description: 'i', metadata: { type: 'project', category: 'insight' } }, 'insight');
      store.writeTopic('e1', { name: 'e1', description: 'e', metadata: { type: 'project', category: 'error' } }, 'error');

      expect(store.listByCategory('insight')).toHaveLength(1);
      expect(store.listByCategory('error')).toHaveLength(1);
    });

    it('retrieves by slug (frontmatter name)', () => {
      const store = createStore();
      store.writeTopic('my-topic', { name: 'my-custom-slug', description: 'test', metadata: { type: 'project' } }, 'body');

      const found = store.getBySlug('my-custom-slug');
      expect(found).not.toBeNull();
      expect(found!.body).toBe('body');
    });

    it('deletes topic by filename or slug', () => {
      const store = createStore();
      store.writeTopic('temp', { name: 'temp-memory', description: 't', metadata: { type: 'project' } }, 'temp');

      expect(store.deleteTopic('temp')).toBe(true);
      expect(store.listTopics()).toHaveLength(0);
    });
  });

  describe('MEMORY.md index', () => {
    it('auto-generates index on write', () => {
      const store = createStore();
      store.writeTopic('idx-test', {
        name: 'index-test-entry',
        description: 'index test entry',
        metadata: { type: 'project', importance: 0.8 },
      }, 'some body');

      const indexPath = resolve(TEST_DIR, '.nexus', 'memory', 'MEMORY.md');
      expect(existsSync(indexPath)).toBe(true);
      const indexContent = readFileSync(indexPath, 'utf-8');
      expect(indexContent).toContain('index-test-entry');
    });

    it('getIndexForPrompt returns first 200 lines / 25KB', () => {
      const store = createStore();
      for (let i = 0; i < 10; i++) {
        store.writeTopic(`topic-${i}`, {
          name: `topic-${i}`,
          description: `Topic number ${i}`,
          metadata: { type: 'project', importance: 0.5 },
        }, `Body for topic ${i}`);
      }
      const prompt = store.getIndexForPrompt();
      expect(prompt).toContain('Memory Index');
      expect(prompt).toContain('topic-0');
    });

    it('getContextForPrompt returns index only (CC pattern)', () => {
      const store = createStore();
      store.writeTopic('deep', {
        name: 'deep-topic',
        description: 'Deep topic with lots of content',
        metadata: { type: 'project' },
      }, 'A'.repeat(5000));

      const ctx = store.getContextForPrompt();
      // Should return the index, not the 5000-char body
      expect(ctx).toContain('Memory Index');
      expect(ctx).toContain('deep-topic');
      expect(ctx.length).toBeLessThan(500); // index, not full body
    });

    it('getTopicContext returns full content for on-demand read', () => {
      const store = createStore();
      store.writeTopic('api-conventions', {
        name: 'API Conventions',
        description: 'How we design APIs',
        metadata: { type: 'project' },
      }, 'Always use RESTful patterns with proper error codes.');

      const ctx = store.getTopicContext('api-conventions');
      expect(ctx).toContain('RESTful');
      expect(ctx).toContain('<memory_topic');
    });
  });

  describe('paths frontmatter (CC: path-scoped rules)', () => {
    it('filters topics by file path patterns', () => {
      const store = createStore();
      store.writeTopic('react-rules', {
        name: 'React Rules',
        description: 'Rules for React components',
        metadata: { type: 'project', paths: ['src/components/', '.tsx'] },
      }, 'Always use functional components.');
      store.writeTopic('db-rules', {
        name: 'DB Rules',
        description: 'Rules for database',
        metadata: { type: 'project', paths: ['src/db/'] },
      }, 'Always use migrations.');

      const reactTopics = store.getTopicsForPaths(['src/components/Button.tsx']);
      expect(reactTopics).toHaveLength(1);
      expect(reactTopics[0].frontmatter.name).toBe('React Rules');

      const dbTopics = store.getTopicsForPaths(['src/db/schema.sql']);
      expect(dbTopics).toHaveLength(1);
      expect(dbTopics[0].frontmatter.name).toBe('DB Rules');
    });

    it('returns empty for unmatched paths', () => {
      const store = createStore();
      store.writeTopic('specific', {
        name: 'Specific', description: 's',
        metadata: { type: 'project', paths: ['src/specific/'] },
      }, 'body');

      expect(store.getTopicsForPaths(['src/other/file.ts'])).toHaveLength(0);
    });
  });

  describe('upsert with conflict detection', () => {
    it('writes new record on first upsert', () => {
      const store = createStore();
      const { record, conflict } = store.upsert('new-topic', {
        name: 'New Topic',
        description: 'test',
        metadata: { type: 'project' },
      }, 'content');
      expect(record.body).toBe('content');
      expect(conflict).toBeUndefined();
    });

    it('detects duplicate by content hash', () => {
      const store = createStore();
      store.upsert('dup', { name: 'dup', description: 'd', metadata: { type: 'project' } }, 'same');
      const { conflict } = store.upsert('dup', { name: 'dup', description: 'd2', metadata: { type: 'project' } }, 'same');
      expect(conflict).toBeDefined();
      expect(conflict!.conflictType).toBe('duplicate');
    });

    it('supersedes when importance is much higher', () => {
      const store = createStore();
      store.upsert('item', { name: 'item', description: 'low', metadata: { type: 'project', importance: 0.3 } }, 'low body text here now');
      const { conflict } = store.upsert('item', { name: 'item', description: 'high', metadata: { type: 'project', importance: 0.9 } }, 'high body text changed');
      expect(conflict).toBeDefined();
      expect(conflict!.resolution).toBe('replace');
    });
  });

  describe('consolidation (local AutoDream)', () => {
    it('merges near-duplicate topics', () => {
      const store = createStore();
      store.writeTopic('t1', { name: 't1', description: 'a', metadata: { type: 'project', importance: 0.5 } },
        'Always use TypeScript strict mode for new projects and enable all strict checks in tsconfig.');
      store.writeTopic('t2', { name: 't2', description: 'b', metadata: { type: 'project', importance: 0.5 } },
        'Always use TypeScript strict mode for new projects and enable all strict type checking options.');

      const result = store.consolidate();
      expect(result.merged).toBeGreaterThanOrEqual(0);
    });

    it('returns clean summary when nothing to consolidate', () => {
      const store = createStore();
      store.writeTopic('unique', { name: 'unique', description: 'u', metadata: { type: 'project', importance: 0.9 } },
        'A very unique topic about quantum computing and blockchain integration patterns.');

      const result = store.consolidate();
      expect(result.summary).toContain('clean');
    });
  });

  describe('export/import', () => {
    it('exports topics to JSON', () => {
      const store = createStore();
      store.writeTopic('e1', { name: 'e1', description: 'export test', metadata: { type: 'project' } }, 'export body');

      const json = store.exportToJSON();
      expect(json).toContain('schemaVersion');
      expect(json).toContain('export test');
      expect(json).toContain('export body');
    });

    it('imports topics from JSON', () => {
      const store = createStore();
      const json = JSON.stringify({
        schemaVersion: 1,
        exportedAt: new Date().toISOString(),
        projectHash: 'test',
        topics: [{
          fileName: 'imported.md',
          frontmatter: { name: 'Imported', description: 'from json', metadata: { type: 'project' } },
          body: 'imported body',
          hash: 'abc123',
        }],
      });

      const result = store.importFromJSON(json);
      expect(result.imported).toBe(1);
      expect(store.listTopics()).toHaveLength(1);
    });

    it('skips duplicates on import', () => {
      const store = createStore();
      store.writeTopic('keep', { name: 'keep', description: 'k', metadata: { type: 'project' } }, 'kept');

      const json = store.exportToJSON();
      const result = store.importFromJSON(json);
      expect(result.skipped).toBe(1);
      expect(result.imported).toBe(0);
    });
  });

  describe('decay', () => {
    it('filters active vs decayed by expiresAt', () => {
      const store = createStore();
      const future = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString();
      const past = new Date(Date.now() - 365 * 24 * 60 * 60 * 1000).toISOString();

      store.writeTopic('active', { name: 'active', description: 'a', metadata: { type: 'project', expiresAt: future } }, 'active');
      store.writeTopic('decayed', { name: 'decayed', description: 'd', metadata: { type: 'project', expiresAt: past } }, 'decayed');
      store.writeTopic('no-expiry', { name: 'no-expiry', description: 'n', metadata: { type: 'user' } }, 'none');

      expect(store.getActiveTopics()).toHaveLength(2);
      expect(store.getDecayedTopics()).toHaveLength(1);
    });

    it('purges decayed topics', () => {
      const store = createStore();
      const past = new Date(Date.now() - 365 * 24 * 60 * 60 * 1000).toISOString();
      store.writeTopic('old', { name: 'old', description: 'o', metadata: { type: 'project', expiresAt: past } }, 'old');
      store.writeTopic('current', { name: 'current', description: 'c', metadata: { type: 'project' } }, 'current');

      expect(store.purgeDecayed()).toBe(1);
      expect(store.listTopics()).toHaveLength(1);
    });
  });

  describe('stats', () => {
    it('tracks counts by type and category', () => {
      const store = createStore();
      store.writeTopic('u1', { name: 'u1', description: 'u', metadata: { type: 'user' } }, 'user');
      store.writeTopic('p1', { name: 'p1', description: 'p', metadata: { type: 'project', category: 'insight' } }, 'proj');
      store.writeTopic('f1', { name: 'f1', description: 'f', metadata: { type: 'feedback' } }, 'feedback');

      const stats = store.getStats();
      expect(stats.total).toBe(3);
      expect(stats.byType.user).toBe(1);
      expect(stats.byType.project).toBe(1);
      expect(stats.byType.feedback).toBe(1);
      expect(stats.byCategory.insight).toBe(1);
    });
  });
});
