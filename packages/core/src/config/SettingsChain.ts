// SettingsChain — 4-layer settings priority chain
// Patterned after open-claude-code config/settings
import { existsSync, readFileSync, watchFile } from 'node:fs';
import { resolve } from 'node:path';

export type SettingValue = string | number | boolean | object | null;
export type Settings = Record<string, SettingValue>;

interface Layer {
  name: string;
  path?: string;
  data: Settings;
}

export class SettingsChain {
  private layers: Layer[] = [];
  private merged: Settings = {};
  private watchers: Array<ReturnType<typeof watchFile>> = [];

  /** Load settings from all layers and merge by priority (highest first). */
  load(): Settings {
    this.layers = [];
    const cwd = process.cwd();
    const home = process.env.HOME ?? process.env.USERPROFILE ?? '/tmp';

    // Layer 1: environment variables (highest priority)
    const envLayer: Layer = { name: 'env', data: {} };
    for (const [key, val] of Object.entries(process.env)) {
      if (key.startsWith('NEXUS_') && val !== undefined) {
        const settingKey = key.slice(6).toLowerCase().replace(/_([a-z])/g, (_, c) => c.toUpperCase());
        envLayer.data[settingKey] = this.parseValue(val);
      }
    }
    this.layers.push(envLayer);

    // Layer 2: .nexus/settings.local.json (gitignored)
    const localPath = resolve(cwd, '.nexus', 'settings.local.json');
    this.layers.push({ name: 'local', path: localPath, data: this.readJsonFile(localPath) });

    // Layer 3: .nexus/settings.json (project shared)
    const projectPath = resolve(cwd, '.nexus', 'settings.json');
    this.layers.push({ name: 'project', path: projectPath, data: this.readJsonFile(projectPath) });

    // Layer 4: ~/.nexus/settings.json (user global)
    const userPath = resolve(home, '.nexus', 'settings.json');
    this.layers.push({ name: 'user', path: userPath, data: this.readJsonFile(userPath) });

    // Merge: higher priority layers override lower
    this.merged = {};
    for (let i = this.layers.length - 1; i >= 0; i--) {
      Object.assign(this.merged, this.layers[i].data);
    }

    return this.merged;
  }

  /** Get a single setting value, with optional default. */
  get<T extends SettingValue>(key: string, defaultValue?: T): T | undefined {
    return (this.merged[key] as T) ?? defaultValue;
  }

  /** Get all current merged settings. */
  getAll(): Settings {
    return { ...this.merged };
  }

  /** Get the source layer for a given key. */
  getSource(key: string): string | undefined {
    for (const layer of this.layers) {
      if (key in layer.data) return layer.name;
    }
    return undefined;
  }

  /** Get all layers for display. */
  getLayers(): Array<{ name: string; path?: string; keys: number }> {
    return this.layers.map(l => ({
      name: l.name, path: l.path, keys: Object.keys(l.data).length,
    }));
  }

  /** Watch settings files for changes. Calls callback on change. */
  watch(onChange: () => void): void {
    this.unwatch();
    for (const layer of this.layers) {
      if (layer.path && existsSync(layer.path)) {
        try {
          const watcher = watchFile(layer.path, { interval: 5000 }, () => {
            this.load();
            onChange();
          });
          this.watchers.push(watcher);
        } catch { /* watching not supported in all environments */ }
      }
    }
  }

  /** Stop watching. */
  unwatch(): void {
    for (const w of this.watchers) {
      try { w.unref(); } catch { /* ok */ }
    }
    this.watchers = [];
  }

  private readJsonFile(path: string): Settings {
    try {
      if (existsSync(path)) {
        return JSON.parse(readFileSync(path, 'utf-8'));
      }
    } catch { /* corrupt file, ignore */ }
    return {};
  }

  private parseValue(val: string): SettingValue {
    if (val === 'true') return true;
    if (val === 'false') return false;
    if (/^\d+$/.test(val)) return parseInt(val, 10);
    if (/^\d+\.\d+$/.test(val)) return parseFloat(val);
    try { return JSON.parse(val); } catch { return val; }
  }
}
