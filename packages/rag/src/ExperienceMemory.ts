// ExperienceMemory — L3 cross-project experience. Stores condition→action→result→lesson
// quads extracted by RetrospectiveAgent. Auto-decays after 90 days of inactivity.

import { getKnowledgeBus } from '../KnowledgeBus.js';
import type { KnowledgeEntry } from '../types.js';

export class ExperienceMemory {
  /** Record a lesson learned. */
  recordLesson(opts: {
    conditions: Record<string, unknown>;
    actions: string[];
    outcome: 'success' | 'failure' | 'partial';
    lesson: string;
    sessionId: string;
  }): KnowledgeEntry {
    return getKnowledgeBus().ingest({
      tier: 'L3',
      type: 'lesson',
      conditions: opts.conditions,
      actions: opts.actions,
      outcome: opts.outcome,
      content: opts.lesson,
      sourceRef: opts.sessionId,
      embedding: null,
      tags: ['lesson', opts.outcome, ...Object.keys(opts.conditions)],
      ttl: 90 * 24 * 60 * 60 * 1000,
    });
  }

  /** Find lessons relevant to current conditions. */
  findRelevant(conditions: Record<string, unknown>, limit = 5): KnowledgeEntry[] {
    return getKnowledgeBus().query({
      tier: 'L3',
      type: 'lesson',
      conditions,
      limit,
    });
  }

  /** Get all lessons for a specific domain, sorted by hit count. */
  getByDomain(domain: string, limit = 10): KnowledgeEntry[] {
    return getKnowledgeBus().query({
      tier: 'L3',
      tags: ['lesson', domain],
      limit,
    });
  }
}
