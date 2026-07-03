// ExperienceCollector — intercept task execution params and persist as experience entries
// Phase 11.1: Structured capture of (input params → actions → results → outcome) for L3 memory.

import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { resolve, join } from 'node:path';

export interface ExperienceEntry {
  id: string;
  /** The task description or goal. */
  task: string;
  /** Parameters used for the task execution. */
  params: Record<string, unknown>;
  /** Actions taken (tool calls, decisions). */
  actions: ExperienceAction[];
  /** Outcome of the task. */
  outcome: 'success' | 'partial' | 'failure';
  /** Extracted root cause on failure. */
  rootCause?: string;
  /** Lessons learned from this experience. */
  lessons: string[];
  /** Context tags for retrieval. */
  tags: string[];
  /** Model used for this task. */
  modelId?: string;
  /** Session in which this experience was collected. */
  sessionId?: string;
  /** Duration of the task in ms. */
  durationMs: number;
  /** Token usage if available. */
  tokensUsed?: number;
  createdAt: string;
}

export interface ExperienceAction {
  type: 'tool_call' | 'decision' | 'file_change' | 'error_handling';
  name: string;
  description: string;
  successful: boolean;
  durationMs?: number;
  context?: string;
}

export interface ExperienceStats {
  totalEntries: number;
  byOutcome: { success: number; partial: number; failure: number };
  byTag: Array<{ tag: string; count: number }>;
  recentEntries: ExperienceEntry[];
  avgDurationMs: number;
  successRate: number;
}

export class ExperienceCollector {
  private entries: ExperienceEntry[] = [];
  private storageDir: string;
  private maxEntries: number;

  constructor(opts?: { storageDir?: string; maxEntries?: number }) {
    this.storageDir = opts?.storageDir ?? resolve(process.cwd(), '.nexus', 'experience');
    this.maxEntries = opts?.maxEntries ?? 1000;
    this.ensureStorage();
    this.load();
  }

  /** Record a task execution as an experience entry. */
  record(opts: {
    task: string;
    params?: Record<string, unknown>;
    actions?: ExperienceAction[];
    outcome: 'success' | 'partial' | 'failure';
    rootCause?: string;
    lessons?: string[];
    tags?: string[];
    modelId?: string;
    sessionId?: string;
    durationMs: number;
    tokensUsed?: number;
  }): ExperienceEntry {
    const entry: ExperienceEntry = {
      id: `exp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      task: opts.task,
      params: opts.params ?? {},
      actions: opts.actions ?? [],
      outcome: opts.outcome,
      rootCause: opts.rootCause,
      lessons: opts.lessons ?? [],
      tags: opts.tags ?? [],
      modelId: opts.modelId,
      sessionId: opts.sessionId,
      durationMs: opts.durationMs,
      tokensUsed: opts.tokensUsed,
      createdAt: new Date().toISOString(),
    };

    this.entries.push(entry);

    // Prune old entries if over max
    if (this.entries.length > this.maxEntries) {
      this.entries = this.entries.slice(-this.maxEntries);
    }

    // Persist to disk
    this.saveEntry(entry);

    return entry;
  }

  /** Record a tool call as an action for the most recent or specified experience. */
  recordAction(
    toolName: string,
    description: string,
    successful: boolean,
    opts?: { durationMs?: number; context?: string; experienceId?: string },
  ): void {
    const action: ExperienceAction = {
      type: 'tool_call',
      name: toolName,
      description,
      successful,
      durationMs: opts?.durationMs,
      context: opts?.context,
    };

    if (opts?.experienceId) {
      const entry = this.entries.find(e => e.id === opts.experienceId);
      if (entry) {
        entry.actions.push(action);
        this.saveEntry(entry);
      }
    } else if (this.entries.length > 0) {
      const last = this.entries[this.entries.length - 1];
      last.actions.push(action);
      this.saveEntry(last);
    }
  }

  /** Query experiences by tags, outcome, or time range. */
  query(filter: {
    tags?: string[];
    outcome?: 'success' | 'partial' | 'failure';
    since?: number; // timestamp ms
    limit?: number;
  }): ExperienceEntry[] {
    let results = [...this.entries];

    if (filter.tags && filter.tags.length > 0) {
      results = results.filter(e => filter.tags!.some(t => e.tags.includes(t)));
    }
    if (filter.outcome) {
      results = results.filter(e => e.outcome === filter.outcome);
    }
    if (filter.since) {
      results = results.filter(e => new Date(e.createdAt).getTime() >= filter.since!);
    }

    // Most recent first
    results.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

    if (filter.limit) {
      results = results.slice(0, filter.limit);
    }

    return results;
  }

  /** Get similar experiences to a given task based on tag overlap. */
  findSimilar(task: string, tags: string[], limit = 5): ExperienceEntry[] {
    return this.entries
      .map(e => {
        const overlap = e.tags.filter(t => tags.includes(t)).length;
        const taskSimilarity = this.jaccardWords(e.task, task);
        return { entry: e, score: overlap * 2 + taskSimilarity };
      })
      .filter(({ score }) => score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map(({ entry }) => entry);
  }

  /** Get aggregate statistics. */
  getStats(): ExperienceStats {
    const byOutcome = { success: 0, partial: 0, failure: 0 };
    const tagCounts = new Map<string, number>();
    let totalDuration = 0;

    for (const e of this.entries) {
      byOutcome[e.outcome]++;
      for (const tag of e.tags) {
        tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1);
      }
      totalDuration += e.durationMs;
    }

    const byTag = Array.from(tagCounts.entries())
      .map(([tag, count]) => ({ tag, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 20);

    const recentEntries = this.entries.slice(-10).reverse();

    return {
      totalEntries: this.entries.length,
      byOutcome,
      byTag,
      recentEntries,
      avgDurationMs: this.entries.length > 0 ? Math.round(totalDuration / this.entries.length) : 0,
      successRate: this.entries.length > 0
        ? Math.round((byOutcome.success / this.entries.length) * 100)
        : 0,
    };
  }

  /** Delete an entry by ID. */
  delete(id: string): boolean {
    const idx = this.entries.findIndex(e => e.id === id);
    if (idx < 0) return false;
    this.entries.splice(idx, 1);
    this.deleteFile(id);
    return true;
  }

  /** Clear all entries. */
  clear(): void {
    this.entries = [];
    // Remove all files in storage dir
    try {
      const files = readdirSync(this.storageDir);
      for (const f of files) {
        try { require('node:fs').unlinkSync(join(this.storageDir, f)); } catch { /* skip */ }
      }
    } catch { /* skip */ }
  }

  get count(): number { return this.entries.length; }

  // ── Persistence ──────────────────────────────────────────────

  private ensureStorage(): void {
    if (!existsSync(this.storageDir)) {
      mkdirSync(this.storageDir, { recursive: true });
    }
  }

  private saveEntry(entry: ExperienceEntry): void {
    try {
      const path = join(this.storageDir, `${entry.id}.json`);
      writeFileSync(path, JSON.stringify(entry, null, 2) + '\n', 'utf-8');
    } catch { /* non-critical */ }
  }

  private deleteFile(id: string): void {
    try {
      const { unlinkSync } = require('node:fs');
      unlinkSync(join(this.storageDir, `${id}.json`));
    } catch { /* non-critical */ }
  }

  private load(): void {
    try {
      const files = readdirSync(this.storageDir).filter(f => f.endsWith('.json'));
      this.entries = [];
      for (const f of files) {
        try {
          const data = JSON.parse(readFileSync(join(this.storageDir, f), 'utf-8'));
          this.entries.push(data);
        } catch { /* skip corrupted files */ }
      }
      // Sort by creation time
      this.entries.sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
    } catch { /* no existing entries */ }
  }

  private jaccardWords(a: string, b: string): number {
    const wordsA = new Set(a.toLowerCase().split(/\s+/));
    const wordsB = new Set(b.toLowerCase().split(/\s+/));
    const intersection = new Set([...wordsA].filter(w => wordsB.has(w)));
    const union = new Set([...wordsA, ...wordsB]);
    return union.size === 0 ? 0 : intersection.size / union.size;
  }
}
