import { getDb } from '@nexus-ai/storage';
import type { MemoryEntry, MemoryCategory } from '@nexus-ai/shared';
import type { Embedder } from '../knowledge/Embedder.js';

const DEFAULT_TOP_K = 5;

interface EmbeddingRow {
  id: string;
  entry_id: string;
  embedding: Buffer;
  created_at: string;
}

/**
 * Cross-session memory search using embedding-based cosine similarity.
 * Stores embeddings as BLOBs in a memory_embeddings table and performs
 * brute-force cosine similarity search over all stored embeddings.
 */
export class CrossSessionMemory {
  constructor(private embedder: Embedder) {
    this.ensureTable();
  }

  /**
   * Search across ALL session memories for entries relevant to the query.
   * Embeds the query, then performs brute-force cosine similarity against
   * all stored embeddings.
   */
  async searchRelevant(
    query: string,
    topK: number = DEFAULT_TOP_K,
  ): Promise<MemoryEntry[]> {
    const db = getDb();

    const rows = db
      .prepare('SELECT id, entry_id, embedding FROM memory_embeddings')
      .all() as EmbeddingRow[];

    if (rows.length === 0) return [];

    // Embed the query
    const queryEmbedding = await this.embedder.embedSingle(query);

    // Compute cosine similarity for each stored embedding
    const scored: Array<{ entryId: string; score: number }> = [];
    for (const row of rows) {
      const stored = this.blobToFloat32Array(row.embedding);
      const score = this.cosineSimilarity(queryEmbedding, stored);
      scored.push({ entryId: row.entry_id, score });
    }

    // Sort by score descending, take top K
    scored.sort((a, b) => b.score - a.score);
    const topIds = scored.slice(0, topK).map((s) => s.entryId);

    if (topIds.length === 0) return [];

    // Fetch full memory entries for the top IDs
    const placeholders = topIds.map(() => '?').join(',');
    const entryRows = db
      .prepare(
        `SELECT * FROM memory_entries WHERE id IN (${placeholders})`,
      )
      .all(...topIds) as Array<Record<string, unknown>>;

    // Return in similarity order
    const entryMap = new Map<string, MemoryEntry>();
    for (const row of entryRows) {
      const entry = this.mapRow(row);
      entryMap.set(entry.id, entry);
    }

    return topIds
      .map((id) => entryMap.get(id))
      .filter((e): e is MemoryEntry => e !== undefined);
  }

  /** Embed and store a memory entry for cross-session retrieval. */
  async indexEntry(entry: MemoryEntry): Promise<void> {
    const db = getDb();

    // Skip if already indexed
    const existing = db
      .prepare('SELECT id FROM memory_embeddings WHERE entry_id = ?')
      .get(entry.id);
    if (existing) return;

    const embedding = await this.embedder.embedSingle(entry.content);
    const blob = this.float32ArrayToBlob(embedding);

    db.prepare(
      'INSERT INTO memory_embeddings (id, entry_id, embedding, created_at) VALUES (?, ?, ?, ?)',
    ).run(crypto.randomUUID(), entry.id, blob, new Date().toISOString());
  }

  /** Get a formatted context string for system prompt injection from relevant cross-session memories. */
  async getCrossSessionContext(query: string): Promise<string> {
    const entries = await this.searchRelevant(query);
    if (entries.length === 0) return '';

    const lines: string[] = ['<cross_session_memory>'];
    for (const entry of entries) {
      const label = this.categoryLabel(entry.category);
      lines.push(`[${label}] ${entry.content}`);
    }
    lines.push('</cross_session_memory>');

    return lines.join('\n');
  }

  /** Compute cosine similarity between two Float32Array vectors. */
  private cosineSimilarity(a: Float32Array, b: Float32Array): number {
    if (a.length !== b.length) {
      throw new Error(
        `Vector dimension mismatch: ${a.length} vs ${b.length}`,
      );
    }

    let dotProduct = 0;
    let normA = 0;
    let normB = 0;

    for (let i = 0; i < a.length; i++) {
      dotProduct += a[i] * b[i];
      normA += a[i] * a[i];
      normB += b[i] * b[i];
    }

    const denominator = Math.sqrt(normA) * Math.sqrt(normB);
    if (denominator === 0) return 0;

    return dotProduct / denominator;
  }

  /** Convert a stored BLOB/Buffer back into a Float32Array. */
  private blobToFloat32Array(blob: Buffer): Float32Array {
    const floatCount = blob.length / 4;
    const result = new Float32Array(floatCount);
    for (let i = 0; i < floatCount; i++) {
      result[i] = blob.readFloatLE(i * 4);
    }
    return result;
  }

  /** Convert a Float32Array into a Buffer for BLOB storage. */
  private float32ArrayToBlob(arr: Float32Array): Buffer {
    const buf = Buffer.alloc(arr.length * 4);
    for (let i = 0; i < arr.length; i++) {
      buf.writeFloatLE(arr[i], i * 4);
    }
    return buf;
  }

  private ensureTable(): void {
    const db = getDb();
    db.exec(`
      CREATE TABLE IF NOT EXISTS memory_embeddings (
        id TEXT PRIMARY KEY,
        entry_id TEXT NOT NULL,
        embedding BLOB NOT NULL,
        created_at TEXT NOT NULL
      )
    `);
    db.exec(
      `CREATE INDEX IF NOT EXISTS idx_memory_embeddings_entry ON memory_embeddings(entry_id)`,
    );
  }

  private mapRow(r: Record<string, unknown>): MemoryEntry {
    return {
      id: r.id as string,
      sessionId: r.session_id as string,
      content: r.content as string,
      importance: r.importance as number,
      category: r.category as MemoryCategory,
      scope: (r.scope as MemoryEntry['scope']) ?? 'session',
      createdAt: r.created_at as string,
      metadata: r.metadata ? JSON.parse(r.metadata as string) : undefined,
    };
  }

  private categoryLabel(category: MemoryCategory): string {
    switch (category) {
      case 'fact': return 'FACT';
      case 'preference': return 'PREF';
      case 'decision': return 'DECISION';
      case 'summary': return 'SUMMARY';
      case 'pattern': return 'PATTERN';
      case 'bug': return 'BUG';
      case 'insight': return 'INSIGHT';
      case 'error': return 'ERROR';
      default: return 'MEM';
    }
  }
}
