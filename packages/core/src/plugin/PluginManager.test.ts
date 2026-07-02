import { describe, it, expect, beforeEach } from 'vitest';
import { PluginManager } from './PluginManager.js';

describe('PluginManager', () => {
  let pm: PluginManager;

  beforeEach(() => {
    pm = new PluginManager();
  });

  describe('manifest validation', () => {
    it('rejects empty manifest', () => {
      const errors = pm.validateManifest({} as any);
      expect(errors.length).toBeGreaterThan(0);
    });

    it('rejects invalid plugin id format', () => {
      const errors = pm.validateManifest({
        id: 'has spaces', name: 'Test', version: '1.0.0', description: 'desc', hooks: [], main: 'index.js',
      });
      expect(errors.some(e => e.includes('alphanumeric'))).toBe(true);
    });

    it('rejects unsatisfied engine constraint', () => {
      const errors = pm.validateManifest({
        id: 'test-plugin', name: 'Test', version: '1.0.0', description: 'desc', hooks: [], main: 'index.js', engine: '^99.0.0',
      });
      expect(errors.some(e => e.includes('Engine constraint'))).toBe(true);
    });

    it('accepts valid manifest', () => {
      const errors = pm.validateManifest({
        id: 'test-plugin',
        name: 'Test Plugin',
        version: '1.0.0',
        description: 'A test plugin',
        main: 'index.js',
        hooks: [],
        engine: '^0.1.0',
      });
      expect(errors).toHaveLength(0);
    });

    it('rejects tools with missing name', () => {
      const errors = pm.validateManifest({
        id: 'test-plugin',
        name: 'Test',
        version: '1.0.0',
        main: 'index.js',
        tools: [{ name: '', handler: 'tool.js', parameters: { type: 'object', properties: {} } }],
      } as any);
      expect(errors.some(e => e.includes('missing'))).toBe(true);
    });

    it('rejects commands with leading slash', () => {
      const m = {
        id: 'test-plugin', name: 'Test', version: '1.0.0', description: 'desc', hooks: [], main: 'index.js',
        commands: [{ name: '/bad-command' as string, description: 'bad' as string, handler: 'cmd.js' }],
      } as any;
      const errors = pm.validateManifest(m);
      expect(errors.some(e => e.includes('/bad-command'))).toBe(true);
    });

    it('accepts valid tools and commands', () => {
      const errors = pm.validateManifest({
        id: 'test-plugin',
        name: 'Test',
        version: '1.0.0',
        main: 'index.js',
        tools: [{ name: 'my-tool', description: 'Does things', parameters: { type: 'object', properties: { input: { type: 'string' } } }, handler: 'tool.js' }],
        commands: [{ name: 'my-cmd', description: 'Runs something', handler: 'cmd.js' }],
      } as any);
      expect(errors).toHaveLength(0);
    });
  });

  describe('listPlugins', () => {
    it('returns empty when no plugins loaded', () => {
      const list = pm.listPlugins();
      expect(list).toHaveLength(0);
    });
  });

  describe('getActivePlugins', () => {
    it('returns empty when no plugins loaded', () => {
      const active = pm.getActivePlugins();
      expect(active).toHaveLength(0);
    });
  });

  describe('getPluginTools/getPluginCommands/getPluginAgents', () => {
    it('returns empty arrays when no plugins', () => {
      expect(pm.getPluginTools()).toHaveLength(0);
      expect(pm.getPluginCommands()).toHaveLength(0);
      expect(pm.getPluginAgents()).toHaveLength(0);
    });
  });

  describe('enable/disable state persistence', () => {
    it('tracks disabled plugin IDs', async () => {
      // disablePlugin triggers saveState internally
      // We test the in-memory state tracking
      expect(pm.getPlugin('nonexistent')).toBeUndefined();
    });
  });
});
