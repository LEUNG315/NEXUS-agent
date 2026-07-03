// @ts-nocheck
// KnowledgeDistiller tests — Phase 19
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { KnowledgeDistiller, resetKnowledgeDistiller } from './KnowledgeDistiller.js';
import { existsSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

const TEST_DIR = resolve(process.cwd(), '.nexus', 'knowledge-test-' + randomUUID().slice(0, 8));

function createDistiller(): KnowledgeDistiller {
  resetKnowledgeDistiller();
  return new KnowledgeDistiller(TEST_DIR);
}

afterEach(() => {
  resetKnowledgeDistiller();
  try { rmSync(TEST_DIR, { recursive: true, force: true }); } catch { /* ok */ }
});

describe('KnowledgeDistiller', () => {
  describe('extract', () => {
    it('extracts subject knowledge from explanations', () => {
      const d = createDistiller();
      const text = 'The key concept behind lazy evaluation is that expressions are not evaluated until their results are actually needed. This can save significant computation.';
      const entries = d.extract(text);
      expect(entries.length).toBeGreaterThan(0);
      expect(entries.some(e => e.category === 'subject')).toBe(true);
    });

    it('extracts workflow patterns', () => {
      const d = createDistiller();
      const text = 'Always run the test suite before pushing to the main branch. Make sure to check for any flaky tests first and tag them with @flaky.';
      const entries = d.extract(text);
      const workflows = entries.filter(e => e.category === 'workflow');
      expect(workflows.length).toBeGreaterThan(0);
    });

    it('extracts tool usage experience', () => {
      const d = createDistiller();
      const text = 'Using ripgrep is much faster than grep for searching large codebases. I recommend using jq for JSON processing instead of grep.';
      const entries = d.extract(text);
      const tools = entries.filter(e => e.category === 'tool');
      expect(tools.length).toBeGreaterThan(0);
    });

    it('deduplicates entries by content hash', () => {
      const d = createDistiller();
      const text = 'The key concept is reactive programming. The key concept is reactive programming.';
      const entries = d.extract(text);
      // Same content should be hashed to same ID
      const uniqueIds = new Set(entries.map(e => e.id));
      expect(uniqueIds.size).toBe(entries.length);
    });

    it('returns empty for short content', () => {
      const d = createDistiller();
      const entries = d.extract('ok.');
      expect(entries).toHaveLength(0);
    });

    it('assigns confidence scores', () => {
      const d = createDistiller();
      const text = 'The core principle is that state should be immutable. I recommend using immer for immutable updates.';
      const entries = d.extract(text);
      for (const e of entries) {
        expect(e.confidence).toBeGreaterThan(0);
        expect(e.confidence).toBeLessThanOrEqual(1);
      }
    });
  });

  describe('store and list', () => {
    it('stores entries to filesystem', () => {
      const d = createDistiller();
      const entries = d.extract('The key concept is dependency inversion. Always prefer interface contracts over concrete implementations.');
      const stored = d.store(entries);
      expect(stored).toBeGreaterThan(0);

      const listed = d.list();
      expect(listed.length).toBeGreaterThan(0);
    });

    it('does not store duplicates', () => {
      const d = createDistiller();
      const entries = d.extract('The key concept is polymorphism.');
      d.store(entries);
      const stored2 = d.store(entries);
      expect(stored2).toBe(0);
    });

    it('lists by category', () => {
      const d = createDistiller();
      // Manually create entries of each type
      d.store([
        { id: 'subject-1', category: 'subject', title: 'Test Subject', content: 'test', source: 'test', confidence: 0.8, extractedAt: new Date().toISOString() },
        { id: 'workflow-1', category: 'workflow', title: 'Test Workflow', content: 'test', source: 'test', confidence: 0.7, extractedAt: new Date().toISOString() },
        { id: 'tool-1', category: 'tool', title: 'Test Tool', content: 'test', source: 'test', confidence: 0.6, extractedAt: new Date().toISOString() },
      ]);

      expect(d.list('subject')).toHaveLength(1);
      expect(d.list('workflow')).toHaveLength(1);
      expect(d.list('tool')).toHaveLength(1);
    });
  });

  describe('distill', () => {
    it('extracts and stores in one shot', () => {
      const d = createDistiller();
      const stored = d.distill('The core principle is encapsulation. Always keep implementation details private and expose clean interfaces.');
      expect(stored).toBeGreaterThan(0);
    });

    it('returns 0 for no new knowledge', () => {
      const d = createDistiller();
      d.distill('The key concept is cohesion.');
      const stored2 = d.distill('The key concept is cohesion.');
      expect(stored2).toBe(0);
    });
  });

  describe('search', () => {
    it('searches across titles and content', () => {
      const d = createDistiller();
      d.distill('The key concept is memoization. Using caching can dramatically improve recursive function performance.');
      const results = d.search('memoization');
      expect(results.length).toBeGreaterThan(0);
    });

    it('returns empty for no match', () => {
      const d = createDistiller();
      d.distill('The key concept is purity.');
      expect(d.search('zzz_nonexistent_zzz')).toHaveLength(0);
    });
  });

  describe('stats', () => {
    it('tracks counts by category', () => {
      const d = createDistiller();
      d.distill('The key concept is abstraction.');
      d.distill('Always validate input at the boundary.');
      d.distill('Using lodash is faster than custom implementations.');

      const stats = d.getStats();
      expect(stats.total).toBeGreaterThan(0);
      expect(typeof stats.subject).toBe('number');
      expect(typeof stats.workflow).toBe('number');
      expect(typeof stats.tool).toBe('number');
    });
  });

  describe('index', () => {
    it('generates index with section headers', () => {
      const d = createDistiller();
      // Use content that triggers subject, workflow, and tool patterns
      d.distill('The key concept is inversion of control — it makes testing much easier. Always run the linter before committing any changes to the repository — this catches style issues early. Using ripgrep is much faster than grep for searching large monorepos with hundreds of thousands of files.');
      d.distill('Remember to verify the lock file after any dependency upgrade to catch version conflicts. A better approach to state management is to use immutable data structures throughout the application.');

      const index = d.getIndex();
      expect(index).toContain('Knowledge Index');
      // At minimum we should have the section headers even if some are empty
      expect(index).toContain('Subject Knowledge');
    });
  });
});
