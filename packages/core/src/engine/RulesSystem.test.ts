// RulesSystem tests — Phase 19 CC supplement
import { describe, it, expect, afterEach } from 'vitest';
import { RulesSystem, resetRulesSystem } from './RulesSystem.js';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

function createTestDir(): string {
  const id = randomUUID().slice(0, 8);
  return resolve(process.cwd(), '.nexus', `rulestest-${id}`);
}

describe('RulesSystem', () => {
  describe('load and parse', () => {
    it('loads rules from user scope', () => {
      const dir = createTestDir();
      // Rules live at $HOME/.nexus/rules/
      const rulesDir = resolve(dir, '.nexus', 'rules');
      mkdirSync(rulesDir, { recursive: true });
      writeFileSync(resolve(rulesDir, 'code-style.md'), '# Code Style\nAlways use tabs for indentation.\n', 'utf-8');

      // Override HOME for this test
      const origHome = process.env.HOME;
      process.env.HOME = dir;
      resetRulesSystem();
      const rs = new RulesSystem();

      const rules = rs.loadAll();
      expect(rules.length).toBeGreaterThanOrEqual(1);
      const codeStyle = rules.find(r => r.name === 'code-style');
      expect(codeStyle).toBeDefined();
      expect(codeStyle!.content).toContain('tabs for indentation');
      expect(codeStyle!.scope).toBe('user');

      process.env.HOME = origHome;
      resetRulesSystem();
      try { rmSync(dir, { recursive: true, force: true }); } catch { /* ok */ }
    });

    it('ignores directories with no rules', () => {
      resetRulesSystem();
      const rs = new RulesSystem();
      const rules = rs.loadAll();
      // May be empty if no rules exist — just shouldn't throw
      expect(Array.isArray(rules)).toBe(true);
    });
  });

  describe('always active vs path-scoped', () => {
    it('separates always-active rules from path-scoped ones', () => {
      const dir = createTestDir();
      const rulesDir = resolve(dir, '.nexus', 'rules');
      mkdirSync(rulesDir, { recursive: true });

      writeFileSync(resolve(rulesDir, 'always.md'), '# Always\nAlways applicable.\n', 'utf-8');
      writeFileSync(resolve(rulesDir, 'scoped.md'), '---\npaths: src/components/\n---\n# Scoped\nOnly for components.\n', 'utf-8');

      const origHome = process.env.HOME;
      process.env.HOME = dir;
      resetRulesSystem();
      const rs = new RulesSystem();

      const alwaysActive = rs.getAlwaysActive();
      expect(alwaysActive.some(r => r.name === 'always')).toBe(true);
      expect(alwaysActive.some(r => r.name === 'scoped')).toBe(false);

      const matching = rs.getMatchingRules(['src/components/Button.tsx']);
      expect(matching.some(r => r.name === 'scoped')).toBe(true);

      process.env.HOME = origHome;
      resetRulesSystem();
      try { rmSync(dir, { recursive: true, force: true }); } catch { /* ok */ }
    });
  });

  describe('context for prompt', () => {
    it('generates prompt injection for always-active rules', () => {
      const dir = createTestDir();
      const rulesDir = resolve(dir, '.nexus', 'rules');
      mkdirSync(rulesDir, { recursive: true });
      writeFileSync(resolve(rulesDir, 'prompt-test.md'), '# Test Rule\nThis is a test rule for prompt injection.\n', 'utf-8');

      const origHome = process.env.HOME;
      process.env.HOME = dir;
      resetRulesSystem();
      const rs = new RulesSystem();

      const ctx = rs.getContextForPrompt();
      expect(ctx).toContain('<rules>');
      expect(ctx).toContain('prompt-test');
      expect(ctx).toContain('test rule');

      process.env.HOME = origHome;
      resetRulesSystem();
      try { rmSync(dir, { recursive: true, force: true }); } catch { /* ok */ }
    });

    it('returns empty string when no rules', () => {
      resetRulesSystem();
      const rs = new RulesSystem();
      expect(rs.getContextForPrompt()).toBe('');
    });
  });

  describe('list', () => {
    it('lists all rules with metadata', () => {
      const dir = createTestDir();
      const rulesDir = resolve(dir, '.nexus', 'rules');
      mkdirSync(rulesDir, { recursive: true });
      writeFileSync(resolve(rulesDir, 'listed.md'), '# Listed\nA listed rule.\n', 'utf-8');

      const origHome = process.env.HOME;
      process.env.HOME = dir;
      resetRulesSystem();
      const rs = new RulesSystem();

      const list = rs.listRules();
      expect(list.length).toBeGreaterThanOrEqual(1);
      expect(list[0]).toHaveProperty('name');
      expect(list[0]).toHaveProperty('scope');
      expect(list[0]).toHaveProperty('hasPaths');

      process.env.HOME = origHome;
      resetRulesSystem();
      try { rmSync(dir, { recursive: true, force: true }); } catch { /* ok */ }
    });
  });

  describe('paths frontmatter parsing', () => {
    it('parses paths and globs from frontmatter', () => {
      const dir = createTestDir();
      const rulesDir = resolve(dir, '.nexus', 'rules');
      mkdirSync(rulesDir, { recursive: true });
      writeFileSync(resolve(rulesDir, 'frontmatter-test.md'), '---\npaths: src/api/, src/types.ts\nglobs: *.test.ts, *.spec.ts\n---\n# With Frontmatter\nThis rule has paths and globs.\n', 'utf-8');

      const origHome = process.env.HOME;
      process.env.HOME = dir;
      resetRulesSystem();
      const rs = new RulesSystem();

      const rules = rs.loadAll();
      const rule = rules.find(r => r.name === 'frontmatter-test');
      expect(rule).toBeDefined();
      expect(rule!.filePatterns).toContain('src/api/');
      expect(rule!.filePatterns).toContain('src/types.ts');
      expect(rule!.globPatterns).toContain('*.test.ts');

      // Should match files
      expect(rs.getMatchingRules(['src/api/routes.ts']).length).toBeGreaterThanOrEqual(1);

      process.env.HOME = origHome;
      resetRulesSystem();
      try { rmSync(dir, { recursive: true, force: true }); } catch { /* ok */ }
    });
  });
});
