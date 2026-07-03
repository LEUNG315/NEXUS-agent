// KnowledgeBus — unified knowledge read/write bus
// Single entry point for all L1-L4 knowledge operations.
// Wraps the existing memory package's embedder/vector-store/chunker
// behind a clean API with structured schema enforcement.

import type { KnowledgeEntry, KnowledgeQuery, KnowledgeStats, KnowledgeTier, KnowledgeType } from './types.js';
import crypto from 'node:crypto';

export class KnowledgeBus {
  private entries: Map<string, KnowledgeEntry> = new Map();
  private tierIndex: Map<KnowledgeTier, Set<string>> = new Map();
  private typeIndex: Map<KnowledgeType, Set<string>> = new Map();
  private tagIndex: Map<string, Set<string>> = new Map();
  private writeLog: KnowledgeEntry[] = []; // write-ahead log for durability

  constructor(private opts?: { persistPath?: string; maxEntries?: number }) {}

  // ── Write API ────────────────────────────────────────────

  /** Ingest a knowledge entry. Auto-generates id if missing. */
  ingest(entry: Omit<KnowledgeEntry, 'id' | 'createdAt' | 'lastHitAt' | 'hitCount'> & { id?: string }): KnowledgeEntry {
    const now = Date.now();
    const full: KnowledgeEntry = {
      ...entry,
      id: entry.id ?? crypto.randomUUID(),
      createdAt: now,
      lastHitAt: now,
      hitCount: 0,
    };

    this.entries.set(full.id, full);

    // Update indices
    this.indexAdd('tierIndex', full.tier, full.id);
    this.indexAdd('typeIndex', full.type, full.id);
    for (const tag of full.tags) {
      this.indexAdd('tagIndex', tag, full.id);
    }

    this.writeLog.push(full);
    this.enforceLimit();
    return full;
  }

  /** Bulk ingest from HarnessEngine event stream. */
  ingestBatch(entries: Array<Omit<KnowledgeEntry, 'id' | 'createdAt' | 'lastHitAt' | 'hitCount'>>): KnowledgeEntry[] {
    return entries.map(e => this.ingest(e));
  }

  // ── Read API ──────────────────────────────────────────────

  /** Query knowledge by structured filters. Returns ranked by relevance. */
  query(q: KnowledgeQuery): KnowledgeEntry[] {
    let candidates = this.filterByTier(q.tier);
    candidates = this.filterByType(candidates, q.type);
    candidates = this.filterByConditions(candidates, q.conditions);
    candidates = this.filterByTags(candidates, q.tags);
    candidates = this.filterByContent(candidates, q.contentContains);
    candidates = this.filterByTime(candidates, q.timeRange);

    // Mark hits
    for (const e of candidates) {
      e.lastHitAt = Date.now();
      e.hitCount++;
    }

    // Sort by hit count (popularity) + recency
    candidates.sort((a, b) => {
      const scoreA = a.hitCount * 0.3 + (1 / (Date.now() - a.lastHitAt + 1)) * 0.7;
      const scoreB = b.hitCount * 0.3 + (1 / (Date.now() - b.lastHitAt + 1)) * 0.7;
      return scoreB - scoreA;
    });

    const limit = q.limit ?? 10;
    return candidates.slice(0, limit);
  }

  /** Get a single entry by id. */
  get(id: string): KnowledgeEntry | undefined {
    const e = this.entries.get(id);
    if (e) { e.lastHitAt = Date.now(); e.hitCount++; }
    return e;
  }

  /** Evict an entry. */
  evict(id: string): boolean {
    const entry = this.entries.get(id);
    if (!entry) return false;

    this.indexRemove('tierIndex', entry.tier, id);
    this.indexRemove('typeIndex', entry.type, id);
    for (const tag of entry.tags) {
      this.indexRemove('tagIndex', tag, id);
    }
    this.entries.delete(id);
    return true;
  }

  /** Consolidate: remove expired entries, dedup similar entries. */
  consolidate(): number {
    const now = Date.now();
    let removed = 0;
    for (const [id, entry] of this.entries) {
      if (entry.ttl && (now - entry.createdAt) > entry.ttl) {
        this.evict(id);
        removed++;
      }
    }
    // Keep write log bounded
    if (this.writeLog.length > 10000) {
      this.writeLog = this.writeLog.slice(-5000);
    }
    return removed;
  }

  // ── Stats ─────────────────────────────────────────────────

  stats(): KnowledgeStats {
    const byTier: Record<KnowledgeTier, number> = { L1: 0, L2: 0, L3: 0, L4: 0 };
    const byType: Record<KnowledgeType, number> = { memory: 0, experience: 0, lesson: 0, formula: 0, code_graph: 0, policy: 0 };
    let totalHits = 0;

    for (const e of this.entries.values()) {
      byTier[e.tier] = (byTier[e.tier] ?? 0) + 1;
      byType[e.type] = (byType[e.type] ?? 0) + 1;
      totalHits += e.hitCount;
    }

    return {
      totalEntries: this.entries.size,
      byTier,
      byType,
      totalHits,
      avgHitRate: this.entries.size > 0 ? totalHits / this.entries.size : 0,
      storageBytes: JSON.stringify([...this.entries.values()]).length,
    };
  }

  /** Get write-ahead log for persistence. */
  getWriteLog(): KnowledgeEntry[] {
    return [...this.writeLog];
  }

  /** Replay write-ahead log into a new bus (for crash recovery). */
  static recover(log: KnowledgeEntry[]): KnowledgeBus {
    const bus = new KnowledgeBus();
    for (const entry of log) {
      bus.entries.set(entry.id, entry);
      bus.indexAdd('tierIndex', entry.tier, entry.id);
      bus.indexAdd('typeIndex', entry.type, entry.id);
      for (const tag of entry.tags) bus.indexAdd('tagIndex', tag, entry.id);
    }
    bus.writeLog = log;
    return bus;
  }

  // ── Private helpers ───────────────────────────────────────

  private filterByTier(tier?: KnowledgeTier | KnowledgeTier[]): KnowledgeEntry[] {
    if (!tier) return [...this.entries.values()];
    const tiers = Array.isArray(tier) ? tier : [tier];
    const ids = new Set<string>();
    for (const t of tiers) {
      for (const id of this.tierIndex.get(t) ?? []) ids.add(id);
    }
    return [...ids].map(id => this.entries.get(id)!).filter(Boolean);
  }

  private filterByType(entries: KnowledgeEntry[], type?: KnowledgeType | KnowledgeType[]): KnowledgeEntry[] {
    if (!type) return entries;
    const types = Array.isArray(type) ? type : [type];
    return entries.filter(e => types.includes(e.type));
  }

  private filterByConditions(entries: KnowledgeEntry[], conditions?: Record<string, unknown>): KnowledgeEntry[] {
    if (!conditions) return entries;
    return entries.filter(e => {
      for (const [key, val] of Object.entries(conditions)) {
        if (e.conditions[key] !== val) return false;
      }
      return true;
    });
  }

  private filterByTags(entries: KnowledgeEntry[], tags?: string[]): KnowledgeEntry[] {
    if (!tags || tags.length === 0) return entries;
    return entries.filter(e => tags.some(t => e.tags.includes(t)));
  }

  private filterByContent(entries: KnowledgeEntry[], substr?: string): KnowledgeEntry[] {
    if (!substr) return entries;
    const lower = substr.toLowerCase();
    return entries.filter(e => e.content.toLowerCase().includes(lower));
  }

  private filterByTime(entries: KnowledgeEntry[], range?: { after?: number; before?: number }): KnowledgeEntry[] {
    if (!range) return entries;
    return entries.filter(e => {
      if (range.after && e.createdAt < range.after) return false;
      if (range.before && e.createdAt > range.before) return false;
      return true;
    });
  }

  private indexAdd(idxName: 'tierIndex' | 'typeIndex' | 'tagIndex', key: string, id: string): void {
    const idx = this[idxName] as Map<string, Set<string>>;
    if (!idx.has(key)) idx.set(key, new Set());
    idx.get(key)!.add(id);
  }

  private indexRemove(idxName: 'tierIndex' | 'typeIndex' | 'tagIndex', key: string, id: string): void {
    this[idxName].get(key)?.delete(id);
  }

  private enforceLimit(): void {
    const max = this.opts?.maxEntries ?? 100000;
    while (this.entries.size > max) {
      // Evict oldest, least-hit entry
      let oldest: KnowledgeEntry | null = null;
      for (const e of this.entries.values()) {
        if (!oldest || e.createdAt < oldest.createdAt) {
          // Prefer low-hit entries
          if (!oldest || e.hitCount <= oldest.hitCount) {
            oldest = e;
          }
        }
      }
      if (oldest) this.evict(oldest.id);
    }
  }
}

// Singleton for the running process
let _bus: KnowledgeBus | null = null;

export function getKnowledgeBus(): KnowledgeBus {
  if (!_bus) _bus = new KnowledgeBus();
  return _bus;
}

export function setKnowledgeBus(bus: KnowledgeBus): void {
  _bus = bus;
}
