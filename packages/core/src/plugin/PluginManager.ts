// @ts-nocheck
// PluginManager — plugin discovery, loading, validation, lifecycle
// Supports: tools, commands, agents, hooks from plugin manifests
// CC parity: full middleware chain with HookManager + ToolRegistry integration

import type { PluginManifest, PluginHook, PluginToolDef, PluginCommandDef, PluginAgentDef } from '@nexus-ai/shared';
import { readdirSync, existsSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import type { HookManager } from '../hooks/HookManager.js';

interface LoadedPlugin {
  manifest: PluginManifest;
  module: Record<string, (...args: unknown[]) => unknown>;
  status: 'inactive' | 'active' | 'error' | 'disabled';
  error?: string;
  tools: PluginToolDef[];
  commands: PluginCommandDef[];
  agents: PluginAgentDef[];
}

const PLUGINS_DIR = resolve(process.cwd(), '.nexus', 'plugins');
const PLUGINS_STATE_FILE = resolve(PLUGINS_DIR, 'state.json');

const NEXUS_VERSION = '0.1.0';

function versionSatisfies(version: string, range: string): boolean {
  const v = version.split('.').map(Number);
  if (range.startsWith('^')) {
    const r = range.slice(1).split('.').map(Number);
    return v[0] === r[0] && (v[1] > r[1] || (v[1] === r[1] && v[2] >= r[2]));
  }
  if (range.startsWith('>=')) {
    const r = range.slice(2).split('.').map(Number);
    for (let i = 0; i < 3; i++) {
      if ((v[i] ?? 0) > (r[i] ?? 0)) return true;
      if ((v[i] ?? 0) < (r[i] ?? 0)) return false;
    }
    return true;
  }
  return version === range;
}

export class PluginManager {
  private plugins: Map<string, LoadedPlugin> = new Map();
  private disabledIds: Set<string> = new Set();
  // Lazy-injected by Backend after construction
  private _toolRegistry: { register: (tool: { definition: { name: string; description: string; parameters: unknown }; permission: string; handler: (args: Record<string, unknown>) => Promise<unknown> }) => void } | null = null;
  private _hookManager: HookManager | null = null;

  constructor() {
    this.loadState();
  }

  // ── Integration setters (called by Backend) ───────────────

  setToolRegistry(registry: typeof this._toolRegistry): void {
    this._toolRegistry = registry;
  }

  setHookManager(manager: HookManager): void {
    this._hookManager = manager;
  }

  // ── State persistence ─────────────────────────────────────

  private loadState(): void {
    try {
      if (existsSync(PLUGINS_STATE_FILE)) {
        const state = JSON.parse(readFileSync(PLUGINS_STATE_FILE, 'utf-8'));
        if (Array.isArray(state.disabled)) {
          for (const id of state.disabled) this.disabledIds.add(id);
        }
      }
    } catch { /* ignore */ }
  }

  private saveState(): void {
    try {
      if (!existsSync(PLUGINS_DIR)) mkdirSync(PLUGINS_DIR, { recursive: true });
      writeFileSync(PLUGINS_STATE_FILE, JSON.stringify({ disabled: [...this.disabledIds] }), 'utf-8');
    } catch { /* best-effort */ }
  }

  // ── Discovery ─────────────────────────────────────────────

  async discoverPlugins(): Promise<PluginManifest[]> {
    if (!existsSync(PLUGINS_DIR)) {
      mkdirSync(PLUGINS_DIR, { recursive: true });
      return [];
    }

    const discovered: PluginManifest[] = [];
    try {
      for (const entry of readdirSync(PLUGINS_DIR, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
        const manifestPath = join(PLUGINS_DIR, entry.name, 'plugin.json');
        if (!existsSync(manifestPath)) continue;

        try {
          const manifest = JSON.parse(readFileSync(manifestPath, 'utf-8')) as PluginManifest;
          manifest.main = join(PLUGINS_DIR, entry.name, manifest.main || 'index.js');
          if (manifest.tools) {
            for (const t of manifest.tools) {
              t.handler = join(PLUGINS_DIR, entry.name, t.handler);
            }
          }
          if (manifest.commands) {
            for (const c of manifest.commands) {
              c.handler = join(PLUGINS_DIR, entry.name, c.handler);
            }
          }
          if (manifest.agents) {
            for (const a of manifest.agents) {
              a.prompt = join(PLUGINS_DIR, entry.name, a.prompt);
            }
          }
          discovered.push(manifest);
        } catch { /* skip invalid manifests */ }
      }
    } catch { /* directory scan failed */ }
    return discovered;
  }

  // ── Validation ────────────────────────────────────────────

  validateManifest(manifest: PluginManifest): string[] {
    const errors: string[] = [];
    if (!manifest.id || typeof manifest.id !== 'string') errors.push('Missing or invalid "id"');
    if (!/^[a-z0-9][a-z0-9_.-]*$/i.test(manifest.id)) errors.push('"id" must be alphanumeric (dots/hyphens/underscores allowed)');
    if (!manifest.name) errors.push('Missing "name"');
    if (!manifest.version) errors.push('Missing "version"');
    if (!manifest.main) errors.push('Missing "main" entry point');

    if (manifest.engine) {
      if (!versionSatisfies(NEXUS_VERSION, manifest.engine)) {
        errors.push(`Engine constraint "${manifest.engine}" not satisfied by Nexus ${NEXUS_VERSION}`);
      }
    }

    if (manifest.tools) {
      for (const t of manifest.tools) {
        if (!t.name) errors.push(`Tool missing "name"`);
        if (!t.handler) errors.push(`Tool "${t.name}" missing "handler"`);
        if (t.parameters && t.parameters.type !== 'object') errors.push(`Tool "${t.name}" parameters.type must be "object"`);
      }
    }

    if (manifest.commands) {
      for (const c of manifest.commands) {
        if (!c.name) errors.push(`Command missing "name"`);
        if (c.name.startsWith('/')) errors.push(`Command "${c.name}" should not start with "/"`);
      }
    }

    if (manifest.dependencies) {
      for (const dep of manifest.dependencies) {
        if (!this.plugins.has(dep) || this.plugins.get(dep)?.status !== 'active') {
          errors.push(`Dependency "${dep}" not loaded or not active`);
        }
      }
    }

    return errors;
  }

  // ── Install / Remove ──────────────────────────────────────

  async installPlugin(source: string): Promise<PluginManifest> {
    if (!existsSync(PLUGINS_DIR)) mkdirSync(PLUGINS_DIR, { recursive: true });

    let manifest: PluginManifest;

    if (source.endsWith('.tgz') || source.endsWith('.tar.gz')) {
      const { execSync } = await import('node:child_process');
      const tmpDir = join(PLUGINS_DIR, '.tmp-install');
      execSync(`mkdir -p "${tmpDir}" && tar -xzf "${source}" -C "${tmpDir}"`);
      const mfPath = join(tmpDir, 'plugin.json');
      if (!existsSync(mfPath)) throw new Error('No plugin.json found in archive');
      manifest = JSON.parse(readFileSync(mfPath, 'utf-8')) as PluginManifest;
      const targetDir = join(PLUGINS_DIR, manifest.id);
      if (existsSync(targetDir)) execSync(`rm -rf "${targetDir}"`);
      execSync(`mv "${tmpDir}" "${targetDir}"`);
      manifest.main = join(targetDir, manifest.main || 'index.js');
    } else if (existsSync(source) && existsSync(join(source, 'plugin.json'))) {
      manifest = JSON.parse(readFileSync(join(source, 'plugin.json'), 'utf-8')) as PluginManifest;
      const targetDir = join(PLUGINS_DIR, manifest.id);
      if (existsSync(targetDir)) {
        const { execSync } = await import('node:child_process');
        execSync(`rm -rf "${targetDir}"`);
      }
      const { execSync } = await import('node:child_process');
      execSync(`cp -r "${source}" "${targetDir}"`);
      manifest.main = join(targetDir, manifest.main || 'index.js');
    } else {
      throw new Error(`Plugin source not found: ${source}. Provide a directory path containing plugin.json or a .tgz archive.`);
    }

    const errors = this.validateManifest(manifest);
    if (errors.length > 0) throw new Error(`Plugin validation failed:\n${errors.map(e => `  - ${e}`).join('\n')}`);

    return manifest;
  }

  async removePlugin(id: string): Promise<void> {
    await this.unloadPlugin(id);
    const pluginDir = join(PLUGINS_DIR, id);
    if (existsSync(pluginDir)) {
      const { execSync } = await import('node:child_process');
      execSync(`rm -rf "${pluginDir}"`);
    }
  }

  // ── Load / Unload (with ToolRegistry + HookManager wiring) ──

  async loadPlugin(manifest: PluginManifest): Promise<boolean> {
    if (this.plugins.has(manifest.id)) {
      throw new Error(`Plugin "${manifest.id}" is already loaded`);
    }
    if (this.disabledIds.has(manifest.id)) {
      this.plugins.set(manifest.id, {
        manifest, module: {}, status: 'disabled',
        tools: manifest.tools ?? [], commands: manifest.commands ?? [], agents: manifest.agents ?? [],
      });
      return false;
    }

    let loadedModule: Record<string, (...args: unknown[]) => unknown>;
    try {
      loadedModule = (await import(manifest.main)) as Record<string, (...args: unknown[]) => unknown>;
    } catch (err) {
      this.plugins.set(manifest.id, {
        manifest, module: {}, status: 'error',
        error: err instanceof Error ? err.message : String(err),
        tools: [], commands: [], agents: [],
      });
      return false;
    }

    this.plugins.set(manifest.id, {
      manifest, module: loadedModule, status: 'active',
      tools: manifest.tools ?? [],
      commands: manifest.commands ?? [],
      agents: manifest.agents ?? [],
    });

    // ── Register plugin tools into ToolRegistry ───────────
    if (this._toolRegistry && manifest.tools) {
      for (const toolDef of manifest.tools) {
        const handlerFn = loadedModule[toolDef.handler.replace(/^.*[/\\]/, '').replace(/\.js$/, '')];
        if (typeof handlerFn === 'function') {
          this._toolRegistry.register({
            definition: {
              name: toolDef.name,
              description: toolDef.description,
              parameters: toolDef.parameters,
              requiresConfirmation: toolDef.requiresConfirmation ?? false,
            },
            permission: 'allow',
            handler: async (args: Record<string, unknown>) => {
              try {
                const result = await handlerFn(args);
                return { toolCallId: '', output: JSON.stringify(result) };
              } catch (err) {
                return { toolCallId: '', output: '', error: err instanceof Error ? err.message : String(err) };
              }
            },
          });
        }
      }
    }

    // ── Register plugin middleware hooks into HookManager ──
    if (this._hookManager && manifest.middlewareEvents) {
      for (const event of manifest.middlewareEvents) {
        const hookFnName = `on${event}`;
        const hookFn = loadedModule[hookFnName];
        if (typeof hookFn === 'function') {
          this._hookManager.register({
            id: `plugin-${manifest.id}-${event}`,
            event,
            enabled: true,
            type: 'prompt',
            prompt: `[Plugin: ${manifest.name}] event ${event}`,
          });
        }
      }
    }

    // Call activate hook
    if (typeof loadedModule['activate'] === 'function') {
      try {
        await loadedModule['activate']({ pluginId: manifest.id });
      } catch (err) {
        console.error(`Plugin "${manifest.id}" activate failed:`, err);
      }
    }

    return true;
  }

  async unloadPlugin(id: string): Promise<void> {
    const plugin = this.plugins.get(id);
    if (!plugin) throw new Error(`Plugin "${id}" is not loaded`);

    if (typeof plugin.module['deactivate'] === 'function') {
      try { await plugin.module['deactivate']({ pluginId: id }); } catch { /* best-effort */ }
    }

    plugin.status = 'inactive';
    this.plugins.delete(id);
  }

  // ── Enable / Disable ─────────────────────────────────────

  async enablePlugin(id: string): Promise<void> {
    this.disabledIds.delete(id);
    this.saveState();
    const existing = this.plugins.get(id);
    if (existing && existing.status === 'disabled') {
      this.plugins.delete(id);
      await this.loadPlugin(existing.manifest);
    }
  }

  async disablePlugin(id: string): Promise<void> {
    await this.unloadPlugin(id);
    this.disabledIds.add(id);
    this.saveState();
  }

  // ── Query ─────────────────────────────────────────────────

  getActivePlugins(): LoadedPlugin[] {
    return Array.from(this.plugins.values()).filter(p => p.status === 'active');
  }

  getPluginTools(): PluginToolDef[] {
    return this.getActivePlugins().flatMap(p => p.tools);
  }

  getPluginCommands(): PluginCommandDef[] {
    return this.getActivePlugins().flatMap(p => p.commands);
  }

  getPluginAgents(): PluginAgentDef[] {
    return this.getActivePlugins().flatMap(p => p.agents);
  }

  getPlugin(id: string): LoadedPlugin | undefined {
    return this.plugins.get(id);
  }

  listPlugins(): Array<{ id: string; name: string; version: string; status: string; tools: number; commands: number; agents: number; error?: string; icon?: string }> {
    return Array.from(this.plugins.entries()).map(([id, p]) => ({
      id, name: p.manifest.name, version: p.manifest.version, status: p.status,
      tools: p.tools.length, commands: p.commands.length, agents: p.agents.length,
      error: p.error, icon: p.manifest.icon,
    }));
  }

  // ── Hook execution (per-plugin hooks) ─────────────────────

  /** Fire a legacy plugin hook event across all active plugins. */
  async executeHook(hook: PluginHook, context: Record<string, unknown>): Promise<void> {
    for (const [, plugin] of this.plugins) {
      if (plugin.status !== 'active') continue;
      if (!plugin.manifest.hooks.includes(hook)) continue;

      const hookFn = plugin.module[hook] as ((ctx: Record<string, unknown>) => Promise<void>) | undefined;
      if (typeof hookFn !== 'function') continue;

      try {
        await hookFn({ ...context, pluginId: plugin.manifest.id });
      } catch (err) {
        console.error(`Plugin "${plugin.manifest.id}" hook "${hook}" failed:`, err instanceof Error ? err.message : String(err));
      }
    }
  }

  /** Fire a middleware event through both PluginManager and HookManager. */
  async fireMiddlewareEvent(event: string, context: Record<string, unknown>): Promise<void> {
    // Execute plugin-level hooks
    await this.executeHook(event as PluginHook, context);

    // Also run through HookManager if available (for config-based hooks)
    if (this._hookManager) {
      try {
        await this._hookManager.fireEvent(event as Parameters<HookManager['fireEvent']>[0], context as Parameters<HookManager['fireEvent']>[1]);
      } catch { /* hook errors are non-fatal */ }
    }
  }

  getPromptInjections(): string[] {
    const injections: string[] = [];
    for (const [, plugin] of this.plugins) {
      if (plugin.status !== 'active') continue;
      if (typeof plugin.module['getPromptInjection'] === 'function') {
        try {
          const result = plugin.module['getPromptInjection']();
          if (typeof result === 'string' && result) injections.push(result);
        } catch { /* skip */ }
      }
    }
    return injections;
  }
}
