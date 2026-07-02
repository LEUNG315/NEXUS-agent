export interface KnowledgeDocument {
  id: string;
  title: string;
  fileName: string;
  fileType: 'txt' | 'md' | 'pdf' | 'docx';
  chunkCount: number;
  importedAt: string;
}

export interface KnowledgeChunk {
  id: string;
  documentId: string;
  content: string;
  index: number;
  embedding?: EmbeddingVector;
}

export interface KnowledgeCitation {
  documentId: string;
  documentTitle: string;
  chunkId: string;
  content: string;
  relevanceScore: number;
}

export interface EmbeddingVector {
  model: string;
  dimensions: number;
  values: Float32Array | number[];
}

export interface KnowledgeSearchResult {
  chunks: KnowledgeChunk[];
  citations: KnowledgeCitation[];
}
