// GlobalMemory — cross-project impression memory
// Stores user patterns extracted across projects in ~/.nexus/global-memory/
// Lower weight injection into new project system prompts.
import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { createHash } from 'node:crypto';

export interface GlobalImpression {
  id: string;
  category: 'preference' | 'skill' | 'workflow' | 'domain';
  content: string;
  confidence: number;    // 0-1, increases with confirmations across projects
  sources: string[];     // project paths where this was observed
  firstSeen: string;
  lastSeen: string;
  confirmations: number; // how many projects confirmed this pattern
}

interface GlobalImpressionFile {
  impressions: GlobalImpression[];
  lastConsolidated: string;
}

const GLOBAL_MEMORY_DIR = resolve(
  process.env.HOME ?? process.env.USERPROFILE ?? '/home',
  '.nexus', 'global-memory'
);
const IMPRESSIONS_FILE = 'impressions.json';

export class GlobalMemory {
  private dir: string;
  private cache: GlobalImpressionFile | null = null;

  constructor(dir?: string) {
    this.dir = dir ?? GLOBAL_MEMORY_DIR;
    mkdirSync(this.dir, { recursive: true });
  }

  /** Add or reinforce an impression from a project's memory. */
  addImpression(impression: Omit<GlobalImpression, 'id' | 'firstSeen' | 'lastSeen' | 'confirmations' | 'sources'> & { source: string }): GlobalImpression {
    const data = this.load();

    // Check for existing similar impression
    const existing = this.findSimilar(data.impressions, impression.content);
    if (existing) {
      existing.lastSeen = new Date().toISOString();
      existing.confidence = Math.min(1, existing.confidence + 0.1);
      existing.confirmations++;
      if (!existing.sources.includes(impression.source)) {
        existing.sources.push(impression.source);
      }
      this.save(data);
      return existing;
    }

    const id = `imp-${createHash('sha256').update(impression.content).digest('hex').slice(0, 8)}`;
    const entry: GlobalImpression = {
      id,
      category: impression.category,
      content: impression.content,
      confidence: impression.confidence ?? 0.5,
      sources: [impression.source],
      firstSeen: new Date().toISOString(),
      lastSeen: new Date().toISOString(),
      confirmations: 1,
    };

    data.impressions.push(entry);
    // Keep at most 200 impressions
    if (data.impressions.length > 200) {
      data.impressions = data.impressions
        .sort((a, b) => b.confidence - a.confidence)
        .slice(0, 200);
    }
    this.save(data);
    return entry;
  }

  /** Extract cross-project patterns from a project's OrganizedMemoryStore data. */
  extractFromProject(
    projectPath: string,
    userPreferences: string[],
    workflows: string[],
    domainKnowledge: string[],
  ): number {
    let added = 0;

    for (const pref of userPreferences) {
      this.addImpression({ category: 'preference', content: pref, confidence: 0.6, source: projectPath });
      added++;
    }
    for (const wf of workflows) {
      this.addImpression({ category: 'workflow', content: wf, confidence: 0.5, source: projectPath });
      added++;
    }
    for (const dk of domainKnowledge) {
      this.addImpression({ category: 'domain', content: dk, confidence: 0.5, source: projectPath });
      added++;
    }

    return added;
  }

  /** Get impressions for injection into a new project's system prompt (low weight). */
  getContextForPrompt(maxItems = 5): string {
    const data = this.load();
    if (data.impressions.length === 0) return '';

    // Take the highest-confidence, most-confirmed impressions
    const top = data.impressions
      .filter(i => i.confidence >= 0.5)
      .sort((a, b) => b.confidence - a.confidence)
      .slice(0, maxItems);

    if (top.length === 0) return '';

    const lines: string[] = ['<global_impressions confidence="low" note="from other projects — adaptable, not binding">'];
    for (const imp of top) {
      const cat = imp.category;
      lines.push(`[${cat} | ${Math.round(imp.confidence * 100)}% | ${imp.confirmations} projects] ${imp.content}`);
    }
    lines.push('</global_impressions>');

    return lines.join('\n');
  }

  /** List all impressions. */
  list(category?: GlobalImpression['category']): GlobalImpression[] {
    const data = this.load();
    if (!category) return data.impressions;
    return data.impressions.filter(i => i.category === category);
  }

  /** Remove low-confidence or stale impressions. */
  prune(minConfidence = 0.3): number {
    const data = this.load();
    const before = data.impressions.length;
    data.impressions = data.impressions.filter(i => i.confidence >= minConfidence);
    this.save(data);
    return before - data.impressions.length;
  }

  getStats(): { total: number; byCategory: Record<string, number> } {
    const data = this.load();
    const byCategory: Record<string, number> = {};
    for (const imp of data.impressions) {
      byCategory[imp.category] = (byCategory[imp.category] ?? 0) + 1;
    }
    return { total: data.impressions.length, byCategory };
  }

  // ── Private ───────────────────────────────────

  private load(): GlobalImpressionFile {
    if (this.cache) return this.cache;
    const path = join(this.dir, IMPRESSIONS_FILE);
    if (!existsSync(path)) {
      this.cache = { impressions: [], lastConsolidated: new Date().toISOString() };
      return this.cache;
    }
    try {
      const parsed = JSON.parse(readFileSync(path, 'utf-8')) as GlobalImpressionFile;
      this.cache = parsed;
    } catch {
      this.cache = { impressions: [], lastConsolidated: new Date().toISOString() };
    }
    return this.cache;
  }

  private save(data: GlobalImpressionFile): void {
    this.cache = data;
    writeFileSync(join(this.dir, IMPRESSIONS_FILE), JSON.stringify(data, null, 2), 'utf-8');
  }

  private findSimilar(impressions: GlobalImpression[], content: string): GlobalImpression | undefined {
    const words = new Set(content.toLowerCase().split(/\s+/).filter(w => w.length > 4));
    if (words.size < 2) return undefined;

    // Jaccard similarity > 0.5 → same impression
    for (const imp of impressions) {
      const impWords = new Set(imp.content.toLowerCase().split(/\s+/).filter(w => w.length > 4));
      const intersection = [...words].filter(w => impWords.has(w)).length;
      const union = new Set([...words, ...impWords]).size;
      if (union > 0 && intersection / union > 0.5) return imp;
    }

    return undefined;
  }
}

// Singleton
let _global: GlobalMemory | null = null;
export function getGlobalMemory(): GlobalMemory {
  if (!_global) _global = new GlobalMemory();
  return _global;
}
export function resetGlobalMemory(): void { _global = null; }
