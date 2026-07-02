// GlobalMemory tests — Phase 19
import { describe, it, expect } from 'vitest';
import { GlobalMemory, resetGlobalMemory } from './GlobalMemory.js';
import { rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

function createGlobalMemory(): { gm: GlobalMemory; dir: string } {
  const id = randomUUID().slice(0, 8);
  const testDir = resolve(process.cwd(), '.nexus', `test-global-${id}`);
  resetGlobalMemory();
  const gm = new GlobalMemory(testDir);
  return { gm, dir: testDir };
}

function cleanup(dir: string): void {
  resetGlobalMemory();
  try { rmSync(dir, { recursive: true, force: true }); } catch { /* ok */ }
}

describe('GlobalMemory', () => {
  describe('add and list', () => {
    it('adds an impression and lists it', () => {
      const { gm, dir } = createGlobalMemory();
      gm.addImpression({
        category: 'preference',
        content: 'User prefers functional programming style',
        confidence: 0.7,
        source: '/home/test/project-a',
      });

      const list = gm.list();
      expect(list).toHaveLength(1);
      expect(list[0].category).toBe('preference');
      expect(list[0].confirmations).toBe(1);
      expect(list[0].sources).toContain('/home/test/project-a');
      cleanup(dir);
    });

    it('reinforces existing similar impressions', () => {
      const { gm, dir } = createGlobalMemory();
      gm.addImpression({
        category: 'preference',
        content: 'User prefers tabs over spaces',
        confidence: 0.6,
        source: '/home/test/project-a',
      });

      const reinforced = gm.addImpression({
        category: 'preference',
        content: 'User prefers tabs over spaces for indentation',
        confidence: 0.7,
        source: '/home/test/project-b',
      });

      expect(reinforced.confirmations).toBe(2);
      expect(reinforced.sources).toHaveLength(2);
      expect(reinforced.confidence).toBeGreaterThan(0.6);
      cleanup(dir);
    });

    it('filters by category', () => {
      const { gm, dir } = createGlobalMemory();
      gm.addImpression({ category: 'preference', content: 'pref 1 unique', confidence: 0.5, source: '/a' });
      gm.addImpression({ category: 'workflow', content: 'wf 1 unique', confidence: 0.5, source: '/a' });
      gm.addImpression({ category: 'domain', content: 'domain 1 unique', confidence: 0.5, source: '/a' });

      expect(gm.list('preference')).toHaveLength(1);
      expect(gm.list('workflow')).toHaveLength(1);
      expect(gm.list('domain')).toHaveLength(1);
      expect(gm.list()).toHaveLength(3);
      cleanup(dir);
    });
  });

  describe('stats', () => {
    it('returns counts by category', () => {
      const { gm, dir } = createGlobalMemory();
      gm.addImpression({ category: 'preference', content: 'p1 unique data', confidence: 0.5, source: '/a' });
      gm.addImpression({ category: 'preference', content: 'p2 unique data', confidence: 0.5, source: '/a' });
      gm.addImpression({ category: 'skill', content: 's1 unique data', confidence: 0.5, source: '/a' });

      const stats = gm.getStats();
      expect(stats.total).toBe(3);
      expect(stats.byCategory.preference).toBe(2);
      expect(stats.byCategory.skill).toBe(1);
      cleanup(dir);
    });
  });

  describe('context for prompt', () => {
    it('returns top impressions sorted by confidence', () => {
      const { gm, dir } = createGlobalMemory();
      gm.addImpression({ category: 'preference', content: 'always use strict mode in projects', confidence: 0.9, source: '/a' });
      gm.addImpression({ category: 'workflow', content: 'test first before implementing features', confidence: 0.8, source: '/a' });
      gm.addImpression({ category: 'domain', content: 'expert in compiler design principles', confidence: 0.7, source: '/a' });

      const ctx = gm.getContextForPrompt(3);
      expect(ctx).toContain('global_impressions');
      expect(ctx).toContain('strict mode');
      expect(ctx).toContain('test first');
      cleanup(dir);
    });

    it('filters low confidence impressions', () => {
      const { gm, dir } = createGlobalMemory();
      gm.addImpression({ category: 'preference', content: 'very weak signal', confidence: 0.2, source: '/a' });

      const ctx = gm.getContextForPrompt(5);
      expect(ctx).toBe('');
      cleanup(dir);
    });

    it('returns empty when no impressions', () => {
      const { gm, dir } = createGlobalMemory();
      expect(gm.getContextForPrompt()).toBe('');
      cleanup(dir);
    });
  });

  describe('prune', () => {
    it('removes low confidence impressions', () => {
      const { gm, dir } = createGlobalMemory();
      gm.addImpression({ category: 'preference', content: 'strong signal here', confidence: 0.8, source: '/a' });
      gm.addImpression({ category: 'preference', content: 'weak signal here', confidence: 0.2, source: '/a' });

      const pruned = gm.prune(0.5);
      expect(pruned).toBe(1);
      expect(gm.list()).toHaveLength(1);
      cleanup(dir);
    });
  });

  describe('extractFromProject', () => {
    it('adds impressions from project memory data', () => {
      const { gm, dir } = createGlobalMemory();
      const added = gm.extractFromProject(
        '/home/test/project-x',
        ['prefers TypeScript', 'uses pnpm'],
        ['always lint before commit'],
        ['distributed systems'],
      );

      expect(added).toBe(4);
      const all = gm.list();
      expect(all.length).toBe(4);
      cleanup(dir);
    });
  });
});
