import { getDb } from '@nexus-ai/storage';
import { DEFAULTS } from '@nexus-ai/shared';
import type { KnowledgeCitation } from '@nexus-ai/shared';
import type { Embedder } from './Embedder.js';
import type { VectorStore } from './VectorStore.js';

/**
 * Retrieves relevant knowledge chunks for a query by embedding the query
 * and searching the vector store, then formatting results as citations.
 */
export class Retriever {
  async retrieve(
    query: string,
    embedder: Embedder,
    vectorStore: VectorStore,
    topK: number = DEFAULTS.TOP_K_RETRIEVAL,
  ): Promise<KnowledgeCitation[]> {
    if (!query.trim()) return [];

    // Embed the query
    const queryEmbedding = await embedder.embedSingle(query);

    // Search the vector store
    const results = vectorStore.search(queryEmbedding, topK);
    if (results.length === 0) return [];

    // Fetch chunk content and document info
    const db = getDb();

    const citations: KnowledgeCitation[] = [];
    for (const result of results) {
      const row = db
        .prepare(
          `SELECT kc.id, kc.content, kc.document_id, kd.title
           FROM knowledge_chunks kc
           JOIN knowledge_docs kd ON kc.document_id = kd.id
           WHERE kc.id = ?`,
        )
        .get(result.chunkId) as
        | { id: string; content: string; document_id: string; title: string }
        | undefined;

      if (row) {
        citations.push({
          documentId: row.document_id,
          documentTitle: row.title,
          chunkId: row.id,
          content: row.content,
          relevanceScore: Math.round(result.score * 10000) / 10000,
        });
      }
    }

    return citations;
  }
}
