// KnowledgeIndexer — automatically ingest knowledge from HarnessEngine events.
// Listens to tool execution results, file changes, and bash outputs,
// structuring them into KnowledgeEntry format for the KnowledgeBus.

import { getKnowledgeBus } from './KnowledgeBus.js';
import type { KnowledgeEntry, KnowledgeTier } from './types.js';

export interface IndexerEvent {
  type: 'tool-result' | 'file-edit' | 'bash-output' | 'session-start' | 'session-end';
  toolName?: string;
  toolArgs?: Record<string, unknown>;
  success: boolean;
  output?: string;
  filePath?: string;
  sessionId?: string;
}

/** Auto-index a HarnessEngine event into the KnowledgeBus. */
export function indexEvent(event: IndexerEvent): KnowledgeEntry | null {
  const bus = getKnowledgeBus();

  switch (event.type) {
    case 'tool-result': {
      if (!event.toolName) return null;
      return bus.ingest({
        tier: 'L1',
        type: 'memory',
        conditions: { toolName: event.toolName, success: event.success },
        actions: [event.toolName],
        outcome: event.success ? 'success' : 'failure',
        content: `${event.toolName} ${event.success ? 'succeeded' : 'failed'}: ${(event.output ?? '').slice(0, 200)}`,
        sourceRef: event.sessionId ?? 'unknown',
        embedding: null,
        tags: ['tool', event.toolName, event.success ? 'success' : 'failure'],
        ttl: null, // L1: session-scoped, consolidated later
      });
    }
    case 'file-edit': {
      if (!event.filePath) return null;
      return bus.ingest({
        tier: 'L2',
        type: 'code_graph',
        conditions: { filePath: event.filePath, toolName: event.toolName ?? 'unknown' },
        actions: [event.toolName ?? 'edit'],
        outcome: event.success ? 'success' : 'failure',
        content: `File modified: ${event.filePath} via ${event.toolName ?? 'edit'}`,
        sourceRef: event.sessionId ?? 'unknown',
        embedding: null,
        tags: ['file-edit', event.filePath],
        ttl: null, // L2: project-scoped
      });
    }
    case 'bash-output': {
      return bus.ingest({
        tier: 'L1',
        type: 'memory',
        conditions: { command: event.toolArgs?.command ?? '' },
        actions: ['bash'],
        outcome: event.success ? 'success' : 'failure',
        content: `bash: ${String(event.toolArgs?.command ?? '').slice(0, 100)} → ${(event.output ?? '').slice(0, 200)}`,
        sourceRef: event.sessionId ?? 'unknown',
        embedding: null,
        tags: ['bash', event.success ? 'success' : 'failure'],
        ttl: null,
      });
    }
    default:
      return null;
  }
}

/** Index a session-level lesson (L3 experience). */
export function indexLesson(params: {
  conditions: Record<string, unknown>;
  actions: string[];
  outcome: 'success' | 'failure' | 'partial';
  lesson: string;
  sessionId: string;
}): KnowledgeEntry {
  return getKnowledgeBus().ingest({
    tier: 'L3',
    type: 'lesson',
    conditions: params.conditions,
    actions: params.actions,
    outcome: params.outcome,
    content: params.lesson,
    sourceRef: params.sessionId,
    embedding: null,
    tags: ['lesson', params.outcome],
    ttl: 90 * 24 * 60 * 60 * 1000, // 90 days
  });
}

/** Index a reusable policy derived from lessons (L4). */
export function indexPolicy(params: {
  content: string;
  domain: string;
  sessionId: string;
}): KnowledgeEntry {
  return getKnowledgeBus().ingest({
    tier: 'L4',
    type: 'policy',
    conditions: { domain: params.domain },
    actions: [],
    outcome: 'success',
    content: params.content,
    sourceRef: params.sessionId,
    embedding: null,
    tags: ['policy', params.domain],
    ttl: null, // permanent until explicitly evicted
  });
}
