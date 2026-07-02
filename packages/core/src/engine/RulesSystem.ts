// RulesSystem — CC-style rules loading
// ~/.nexus/rules/*.md — user-level rules, loaded every session
// .nexus/rules/*.md — project-level rules, higher priority
// Supports `paths` frontmatter for file-scoped activation.
import { existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { resolve, basename } from 'node:path';

export interface Rule {
  name: string;
  path: string;
  content: string;
  scope: 'user' | 'project';
  /** File path patterns — only active when touching matching files. */
  filePatterns?: string[];
  /** Glob patterns for auto-activation. */
  globPatterns?: string[];
}

function getRulesDir(scope: 'user' | 'project'): string {
  if (scope === 'user') {
    return resolve(process.env.HOME ?? process.env.USERPROFILE ?? '/home', '.nexus', 'rules');
  }
  return resolve(process.cwd(), '.nexus', 'rules');
}

/** Parse `paths` and `globs` frontmatter from a rule file. */
function parseRuleFrontmatter(content: string): { body: string; paths?: string[]; globs?: string[] } {
  if (!content.startsWith('---')) return { body: content };

  const endIdx = content.indexOf('---', 3);
  if (endIdx === -1) return { body: content };

  const fmRaw = content.slice(3, endIdx);
  const body = content.slice(endIdx + 3).trim();

  const paths: string[] = [];
  const globs: string[] = [];

  for (const line of fmRaw.split('\n')) {
    const trimmed = line.trim();
    if (trimmed.startsWith('paths:')) {
      const val = trimmed.slice(6).trim();
      // Support: paths: file.ts, dir/*.ts
      paths.push(...val.split(/,\s*/).map(s => s.trim()).filter(Boolean));
    } else if (trimmed.startsWith('globs:')) {
      const val = trimmed.slice(6).trim();
      globs.push(...val.split(/,\s*/).map(s => s.trim()).filter(Boolean));
    }
  }

  return { body, paths: paths.length > 0 ? paths : undefined, globs: globs.length > 0 ? globs : undefined };
}

export class RulesSystem {
  private cache: Map<string, Rule[]> = new Map();
  private cacheTime = 0;
  private cacheTTL = 30_000; // 30 seconds

  /** Load all rules from both user and project scopes. */
  loadAll(): Rule[] {
    const now = Date.now();
    const cacheKey = 'all';
    if (this.cache.has(cacheKey) && now - this.cacheTime < this.cacheTTL) {
      return this.cache.get(cacheKey)!;
    }

    const rules: Rule[] = [];

    // User-level rules first (lower priority)
    for (const rule of this.loadDir('user')) {
      rules.push(rule);
    }

    // Project-level rules second (higher priority, override)
    for (const rule of this.loadDir('project')) {
      // Check if a user rule with same name exists — project overrides
      const existingIdx = rules.findIndex(r => r.name === rule.name && r.scope === 'user');
      if (existingIdx >= 0) {
        rules[existingIdx] = rule; // project overrides user
      } else {
        rules.push(rule);
      }
    }

    this.cache.set(cacheKey, rules);
    this.cacheTime = now;
    return rules;
  }

  /** Get rules that are always active (no path/glob constraints). */
  getAlwaysActive(): Rule[] {
    return this.loadAll().filter(r => !r.filePatterns && !r.globPatterns);
  }

  /** Get rules matching given file paths. */
  getMatchingRules(filePaths: string[]): Rule[] {
    const all = this.loadAll();
    return all.filter(r => {
      if (!r.filePatterns && !r.globPatterns) return false; // always-active handled separately
      if (r.filePatterns) {
        for (const fp of filePaths) {
          for (const pattern of r.filePatterns) {
            if (fp.includes(pattern) || fp.endsWith(pattern)) return true;
          }
        }
      }
      if (r.globPatterns) {
        for (const fp of filePaths) {
          for (const pattern of r.globPatterns) {
            if (simpleGlobMatch(pattern, fp)) return true;
          }
        }
      }
      return false;
    });
  }

  /** Get system prompt injection for all always-active rules. */
  getContextForPrompt(): string {
    const rules = this.getAlwaysActive();
    if (rules.length === 0) return '';

    const parts: string[] = ['<rules>'];
    for (const rule of rules) {
      const scopeLabel = rule.scope === 'user' ? 'user' : 'project';
      parts.push(`<rule scope="${scopeLabel}" name="${rule.name}">`);
      parts.push(rule.content.slice(0, 1000));
      parts.push('</rule>');
    }
    parts.push('</rules>');

    return parts.join('\n');
  }

  /** List all available rules. */
  listRules(): Array<{ name: string; scope: string; hasPaths: boolean }> {
    return this.loadAll().map(r => ({
      name: r.name,
      scope: r.scope,
      hasPaths: !!(r.filePatterns?.length || r.globPatterns?.length),
    }));
  }

  /** Invalidate cache. */
  invalidate(): void {
    this.cache.clear();
    this.cacheTime = 0;
  }

  // ── Private ───────────────────────────────────

  private loadDir(scope: 'user' | 'project'): Rule[] {
    const dir = getRulesDir(scope);
    if (!existsSync(dir)) return [];

    const rules: Rule[] = [];
    try {
      for (const entry of readdirSync(dir)) {
        if (!entry.endsWith('.md')) continue;
        const path = resolve(dir, entry);
        try {
          const raw = readFileSync(path, 'utf-8');
          const { body, paths, globs } = parseRuleFrontmatter(raw);
          rules.push({
            name: basename(entry, '.md'),
            path,
            content: body,
            scope,
            filePatterns: paths,
            globPatterns: globs,
          });
        } catch { /* skip unreadable */ }
      }
    } catch { /* skip */ }

    return rules;
  }
}

/** Simple glob matching: supports * and **. */
function simpleGlobMatch(pattern: string, str: string): boolean {
  const regexStr = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '<<<GLOBSTAR>>>')
    .replace(/\*/g, '[^/]*')
    .replace(/<<<GLOBSTAR>>>/g, '.*');
  try {
    return new RegExp('^' + regexStr + '$').test(str);
  } catch {
    return false;
  }
}

// Singleton
let _rules: RulesSystem | null = null;
export function getRulesSystem(): RulesSystem {
  if (!_rules) _rules = new RulesSystem();
  return _rules;
}
export function resetRulesSystem(): void { _rules = null; }
