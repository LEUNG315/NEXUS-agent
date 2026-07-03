// WorkingMemory — L1 session-scoped hot cache atop KnowledgeBus.
// Auto-maintains the current session's key decisions, todo items, file changes.
// TTL = current session; data is lost on process exit by design.

import { getKnowledgeBus } from '../KnowledgeBus.js';
import type { KnowledgeEntry } from '../types.js';

export class WorkingMemory {
  private sessionId: string;
  private pendingActions: KnowledgeEntry[] = [];

  constructor(sessionId: string) {
    this.sessionId = sessionId;
  }

  /** Record a decision or action taken this session. */
  record(entry: { content: string; conditions?: Record<string, unknown>; tags?: string[] }): void {
    const e = getKnowledgeBus().ingest({
      tier: 'L1',
      type: 'memory',
      conditions: entry.conditions ?? {},
      actions: [],
      outcome: 'success',
      content: entry.content,
      sourceRef: this.sessionId,
      embedding: null,
      tags: [...(entry.tags ?? []), 'session:' + this.sessionId.slice(0, 8)],
      ttl: 24 * 60 * 60 * 1000, // 24h
    });
    this.pendingActions.push(e);
  }

  /** Get all L1 entries from this session, most recent first. */
  recent(limit = 10): KnowledgeEntry[] {
    return getKnowledgeBus().query({
      tier: 'L1',
      tags: ['session:' + this.sessionId.slice(0, 8)],
      limit,
    });
  }

  /** Summarize this session's activity for the next session's context injection. */
  summarize(): string {
    const entries = this.recent(20);
    if (entries.length === 0) return '';
    return entries.map(e => `- ${e.content}`).join('\n');
  }

  /** Clean up expired L1 entries. */
  cleanup(): number {
    return getKnowledgeBus().consolidate();
  }
}
