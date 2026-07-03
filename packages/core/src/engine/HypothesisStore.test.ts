// @ts-nocheck
import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { HypothesisStore } from './HypothesisStore.js';
import { existsSync, readdirSync, unlinkSync } from 'node:fs';
import { resolve } from 'node:path';

const TEST_DIR = resolve(process.cwd(), '.nexus', 'state', 'hypotheses');

function cleanup() {
  try {
    if (existsSync(TEST_DIR)) {
      for (const f of readdirSync(TEST_DIR)) {
        if (f.endsWith('.json')) unlinkSync(resolve(TEST_DIR, f));
      }
    }
  } catch {}
}

describe('HypothesisStore', () => {
  let store: HypothesisStore;

  beforeEach(() => {
    cleanup();
    store = new HypothesisStore();
  });

  afterAll(cleanup);

  describe('add + get', () => {
    it('creates a hypothesis with proposed status', () => {
      const h = store.add('H1', 'The bug is caused by a race condition in the connection pool');
      expect(h.id).toBeTruthy();
      expect(h.status).toBe('proposed');
      expect(h.label).toBe('H1');
      expect(h.confidence).toBe(0);
      expect(h.evidence).toHaveLength(0);
      expect(h.experimentIds).toHaveLength(0);
    });

    it('retrieves a hypothesis by ID', () => {
      const h = store.add('H2', 'Increasing the batch size improves convergence');
      const retrieved = store.get(h.id);
      expect(retrieved).not.toBeNull();
      expect(retrieved!.statement).toContain('batch size');
    });

    it('returns null for non-existent hypothesis', () => {
      expect(store.get('nonexistent')).toBeNull();
    });
  });

  describe('list', () => {
    it('returns all hypotheses sorted by updatedAt desc', () => {
      store.add('H1', 'Statement 1');
      store.add('H2', 'Statement 2');
      const all = store.list();
      expect(all).toHaveLength(2);
    });

    it('filters by status', () => {
      store.add('H1', 'S1');
      const h2 = store.add('H2', 'S2');
      store.close(h2.id, 'supported', 'Evidence confirmed');

      const proposed = store.list('proposed');
      const supported = store.list('supported');
      expect(proposed).toHaveLength(1);
      expect(supported).toHaveLength(1);
    });
  });

  describe('linkExperiment', () => {
    it('links an experiment and moves from proposed to testing', () => {
      const h = store.add('H1', 'Statement');
      expect(h.status).toBe('proposed');

      store.linkExperiment(h.id, 'exp-123');
      const updated = store.get(h.id);
      expect(updated!.experimentIds).toContain('exp-123');
      expect(updated!.status).toBe('testing');
    });

    it('does not duplicate experiment IDs', () => {
      const h = store.add('H1', 'Statement');
      store.linkExperiment(h.id, 'exp-123');
      store.linkExperiment(h.id, 'exp-123');
      const updated = store.get(h.id);
      expect(updated!.experimentIds.filter(id => id === 'exp-123')).toHaveLength(1);
    });
  });

  describe('addEvidence', () => {
    it('adds evidence and recomputes confidence', () => {
      const h = store.add('H1', 'The fix works');
      store.addEvidence(h.id, '+support', 'All 10 test cases pass', 'exp-1', 0.8);
      store.addEvidence(h.id, '+support', 'Performance improved by 15%', 'exp-2', 0.7);

      const updated = store.get(h.id);
      expect(updated!.evidence).toHaveLength(2);
      expect(updated!.confidence).toBeGreaterThan(0);
    });

    it('deduplicates identical evidence entries', () => {
      const h = store.add('H1', 'Statement');
      store.addEvidence(h.id, '+support', 'Test passes', 'exp-1', 0.8);
      store.addEvidence(h.id, '+support', 'Test passes', 'exp-1', 0.8);

      const updated = store.get(h.id);
      expect(updated!.evidence).toHaveLength(1); // deduplicated
    });

    it('refuting evidence decreases confidence', () => {
      const h = store.add('H1', 'Statement');
      store.addEvidence(h.id, '+support', 'Works on dataset A', 'exp-1', 1.0);
      const confAfterSupport = store.get(h.id)!.confidence;

      store.addEvidence(h.id, '-refute', 'Fails on dataset B', 'exp-2', 1.0);
      const confAfterRefute = store.get(h.id)!.confidence;
      expect(confAfterRefute).toBeLessThan(confAfterSupport);
    });
  });

  describe('close', () => {
    it('marks hypothesis as supported with resolution', () => {
      const h = store.add('H1', 'Statement');
      const closed = store.close(h.id, 'supported', 'Confirmed by 5 independent experiments');
      expect(closed!.status).toBe('supported');
      expect(closed!.resolvedAt).toBeTruthy();
      expect(closed!.resolution).toContain('Confirmed');
    });

    it('marks as refuted', () => {
      const h = store.add('H1', 'Statement');
      const closed = store.close(h.id, 'refuted');
      expect(closed!.status).toBe('refuted');
    });
  });

  describe('computeConfidence', () => {
    it('returns 0 for no evidence', () => {
      const h = store.add('H1', 'Statement');
      expect(h.confidence).toBe(0);
    });

    it('approaches 1.0 with strong supporting evidence', () => {
      const h = store.add('H1', 'Statement');
      store.addEvidence(h.id, '+support', 'Evidence 1', 'exp-1', 1.0);
      store.addEvidence(h.id, '+support', 'Evidence 2', 'exp-2', 1.0);
      store.addEvidence(h.id, '+support', 'Evidence 3', 'exp-3', 1.0);
      const updated = store.get(h.id);
      expect(updated!.confidence).toBeCloseTo(1.0, 0);
    });

    it('neutral evidence dilutes confidence (adds to denominator without changing numerator)', () => {
      const h = store.add('H1', 'Statement');
      store.addEvidence(h.id, '+support', 'Support 1', 'exp-1', 1.0);
      const confBefore = store.get(h.id)!.confidence;
      store.addEvidence(h.id, '~neutral', 'Inconclusive result', 'exp-2', 0.5);
      const confAfter = store.get(h.id)!.confidence;
      // Neutral evidence adds to count without changing total → confidence decreases
      expect(confAfter).toBeLessThan(confBefore);
    });
  });

  describe('dependencies', () => {
    it('getReadyToTest returns hypotheses with resolved dependencies', () => {
      const dep = store.add('H-dep', 'Dependency hypothesis');
      store.close(dep.id, 'supported');

      // This one depends on a resolved hypothesis → ready
      store.add('H-main', 'Main hypothesis', [dep.id]);

      // This one depends on an unresolved hypothesis → not ready
      store.add('H-blocked', 'Blocked hypothesis', ['nonexistent-dep']);

      const ready = store.getReadyToTest();
      expect(ready).toHaveLength(1);
      expect(ready[0].label).toBe('H-main');
    });
  });

  describe('getHypothesisTree', () => {
    it('builds tree from dependency relationships', () => {
      const root = store.add('H-root', 'Root hypothesis');
      store.add('H-child1', 'Child 1', [root.id]);
      store.add('H-child2', 'Child 2', [root.id]);

      const tree = store.getHypothesisTree();
      expect(tree).toHaveLength(1);
      expect(tree[0].children).toHaveLength(2);
    });

    it('returns empty for no hypotheses', () => {
      expect(store.getHypothesisTree()).toHaveLength(0);
    });
  });

  describe('getStats', () => {
    it('returns aggregate statistics', () => {
      store.add('H1', 'S1');
      const h2 = store.add('H2', 'S2');
      store.close(h2.id, 'supported');
      const h3 = store.add('H3', 'S3');
      store.close(h3.id, 'refuted');

      const stats = store.getStats();
      expect(stats.total).toBe(3);
      expect(stats.proposed).toBe(1);
      expect(stats.supported).toBe(1);
      expect(stats.refuted).toBe(1);
    });
  });
});
