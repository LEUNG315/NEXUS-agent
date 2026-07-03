// KnowledgeBus — unified knowledge schema and bus
// All knowledge (L1-L4 memory tiers) flows through this single entry point.
// Replaces scattered GlobalMemory / OrganizedMemoryStore / KnowledgeDistiller access.

export type KnowledgeTier = 'L1' | 'L2' | 'L3' | 'L4';
export type KnowledgeType = 'memory' | 'experience' | 'lesson' | 'formula' | 'code_graph' | 'policy';

export interface KnowledgeEntry {
  id: string;
  tier: KnowledgeTier;
  type: KnowledgeType;
  /** Structured filter fields for precise retrieval */
  conditions: Record<string, unknown>;
  /** Action sequence that led to this knowledge */
  actions: string[];
  /** Outcome classification */
  outcome: 'success' | 'failure' | 'partial';
  /** Human-readable summary */
  content: string;
  /** Traceability: where this came from */
  sourceRef: string;
  /** Dense vector embedding (null if not yet embedded) */
  embedding: number[] | null;
  /** Metadata */
  createdAt: number;
  lastHitAt: number;
  hitCount: number;
  /** null = permanent, number = expire after ms */
  ttl: number | null;
  tags: string[];
}

export interface KnowledgeQuery {
  tier?: KnowledgeTier | KnowledgeTier[];
  type?: KnowledgeType | KnowledgeType[];
  conditions?: Record<string, unknown>;
  tags?: string[];
  contentContains?: string;
  timeRange?: { after?: number; before?: number };
  limit?: number;
}

export interface KnowledgeStats {
  totalEntries: number;
  byTier: Record<KnowledgeTier, number>;
  byType: Record<KnowledgeType, number>;
  totalHits: number;
  avgHitRate: number;
  storageBytes: number;
}
