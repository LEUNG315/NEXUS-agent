import { getDb } from '@nexus-ai/storage';
import { DEFAULTS } from '@nexus-ai/shared';
import type { KnowledgeDocument, KnowledgeCitation } from '@nexus-ai/shared';
import type { DocumentImporter } from './DocumentImporter.js';
import type { Chunker } from './Chunker.js';
import type { Embedder } from './Embedder.js';
import type { VectorStore } from './VectorStore.js';
import type { Retriever } from './Retriever.js';

/**
 * High-level knowledge engine that orchestrates document import,
 * chunking, embedding, storage, and retrieval.
 */
export class KnowledgeEngine {
  constructor(
    private importer: DocumentImporter,
    private chunker: Chunker,
    private embedder: Embedder,
    private vectorStore: VectorStore,
    private retriever: Retriever,
  ) {}

  async importDocument(filePath: string): Promise<KnowledgeDocument> {
    // Parse the file
    const imported = await this.importer.importFile(filePath);

    // Chunk the content
    const chunks = this.chunker.chunkText(imported.content);
    if (chunks.length === 0) {
      throw new Error('Document produced no chunks after processing.');
    }

    // Generate document ID and timestamp
    const docId = crypto.randomUUID();
    const importedAt = new Date().toISOString();

    // Insert document record
    const db = getDb();
    db.prepare(
      `INSERT INTO knowledge_docs (id, title, file_name, file_type, chunk_count, imported_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(docId, imported.title, imported.fileName, imported.fileType, chunks.length, importedAt);

    // Generate embeddings and insert chunks
    const embeddings = await this.embedder.embed(chunks);

    const insertChunk = db.prepare(
      `INSERT INTO knowledge_chunks (id, document_id, content, chunk_index)
       VALUES (?, ?, ?, ?)`,
    );

    const tx = db.transaction(() => {
      for (let i = 0; i < chunks.length; i++) {
        const chunkId = crypto.randomUUID();
        insertChunk.run(chunkId, docId, chunks[i], i);
        // Store embedding as BLOB
        const buffer = Buffer.from(embeddings[i].buffer);
        db.prepare('UPDATE knowledge_chunks SET embedding = ? WHERE id = ?').run(
          buffer,
          chunkId,
        );
      }
    });
    tx();

    return {
      id: docId,
      title: imported.title,
      fileName: imported.fileName,
      fileType: imported.fileType,
      chunkCount: chunks.length,
      importedAt,
    };
  }

  async search(
    query: string,
    topK: number = DEFAULTS.TOP_K_RETRIEVAL,
  ): Promise<KnowledgeCitation[]> {
    return this.retriever.retrieve(query, this.embedder, this.vectorStore, topK);
  }

  async deleteDocument(id: string): Promise<void> {
    const db = getDb();
    db.transaction(() => {
      this.vectorStore.deleteByDocumentId(id);
      db.prepare('DELETE FROM knowledge_docs WHERE id = ?').run(id);
    })();
  }

  async listDocuments(): Promise<KnowledgeDocument[]> {
    const rows = getDb()
      .prepare(
        'SELECT * FROM knowledge_docs ORDER BY imported_at DESC',
      )
      .all() as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      id: r.id as string,
      title: r.title as string,
      fileName: r.file_name as string,
      fileType: r.file_type as 'txt' | 'md' | 'pdf' | 'docx',
      chunkCount: r.chunk_count as number,
      importedAt: r.imported_at as string,
    }));
  }
}
