import { getDb } from '@nexus-ai/storage';

/**
 * SQLite-backed vector store using the knowledge_chunks table.
 * Stores embeddings as BLOBs and performs brute-force cosine similarity search.
 */
export class VectorStore {
  insert(chunkId: string, embedding: Float32Array): void {
    const buffer = Buffer.from(embedding.buffer);
    getDb()
      .prepare(
        `UPDATE knowledge_chunks SET embedding = ? WHERE id = ?`,
      )
      .run(buffer, chunkId);
  }

  search(
    queryEmbedding: Float32Array,
    topK: number,
  ): Array<{ chunkId: string; score: number }> {
    const rows = getDb()
      .prepare('SELECT id, embedding FROM knowledge_chunks WHERE embedding IS NOT NULL')
      .all() as Array<{ id: string; embedding: Buffer }>;

    if (rows.length === 0) return [];

    const scored = rows.map((row) => {
      const storedEmbedding = this.bufferToFloat32Array(row.embedding);
      const score = this.cosineSimilarity(queryEmbedding, storedEmbedding);
      return { chunkId: row.id, score };
    });

    // Sort by score descending (higher = more similar)
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, topK);
  }

  deleteByDocumentId(documentId: string): void {
    getDb()
      .prepare('DELETE FROM knowledge_chunks WHERE document_id = ?')
      .run(documentId);
  }

  getChunkIds(): string[] {
    const rows = getDb()
      .prepare('SELECT id FROM knowledge_chunks')
      .all() as Array<{ id: string }>;
    return rows.map((r) => r.id);
  }

  private cosineSimilarity(a: Float32Array, b: Float32Array): number {
    if (a.length !== b.length) {
      throw new Error(
        `Embedding dimension mismatch: ${a.length} vs ${b.length}`,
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

    const magnitude = Math.sqrt(normA) * Math.sqrt(normB);
    if (magnitude === 0) return 0;

    return dotProduct / magnitude;
  }

  private bufferToFloat32Array(buffer: Buffer): Float32Array {
    return new Float32Array(
      buffer.buffer,
      buffer.byteOffset,
      buffer.byteLength / Float32Array.BYTES_PER_ELEMENT,
    );
  }
}
