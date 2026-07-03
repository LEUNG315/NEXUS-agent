// ProjectMemory — L2 project-scoped knowledge. Stores DAG state, test snapshots,
// file architecture topology, and build logs. Persisted across sessions.

import { getKnowledgeBus } from '../KnowledgeBus.js';
import type { KnowledgeEntry } from '../types.js';

export class ProjectMemory {
  private projectId: string;

  constructor(projectPath: string) {
    this.projectId = projectPath;
  }

  /** Store a project-level fact. */
  store(content: string, metadata?: Record<string, unknown>): KnowledgeEntry {
    return getKnowledgeBus().ingest({
      tier: 'L2',
      type: 'memory',
      conditions: { project: this.projectId, ...metadata },
      actions: [],
      outcome: 'success',
      content,
      sourceRef: this.projectId,
      embedding: null,
      tags: ['project', this.projectId],
      ttl: null, // permanent until project changes
    });
  }

  /** Query project knowledge. */
  query(filter: { tags?: string[]; contentContains?: string; limit?: number }): KnowledgeEntry[] {
    return getKnowledgeBus().query({
      tier: 'L2',
      tags: ['project', this.projectId, ...(filter.tags ?? [])],
      contentContains: filter.contentContains,
      limit: filter.limit ?? 10,
    });
  }

  /** Store file architecture snapshot (from ASTParser output). */
  storeArchitecture(graph: { file: string; functions: Array<{ name: string }>; imports: string[]; exports: string[] }): void {
    getKnowledgeBus().ingest({
      tier: 'L2',
      type: 'code_graph',
      conditions: { file: graph.file, project: this.projectId },
      actions: [],
      outcome: 'success',
      content: `${graph.file}: ${graph.functions.length} functions, ${graph.imports.length} imports, ${graph.exports.length} exports`,
      sourceRef: this.projectId,
      embedding: null,
      tags: ['architecture', graph.file, this.projectId],
      ttl: null,
    });
  }

  /** Get the latest architecture snapshot. */
  getArchitecture(): KnowledgeEntry[] {
    return getKnowledgeBus().query({
      tier: 'L2',
      type: 'code_graph',
      tags: ['architecture', this.projectId],
      limit: 50,
    });
  }
}
