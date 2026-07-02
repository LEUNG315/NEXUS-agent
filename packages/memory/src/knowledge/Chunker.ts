import { DEFAULTS } from '@nexus-ai/shared';

/**
 * Splits text into overlapping chunks suitable for embedding.
 * Prefers paragraph boundaries, then sentence boundaries, then word boundaries.
 */
export class Chunker {
  chunkText(
    text: string,
    chunkSize: number = DEFAULTS.CHUNK_SIZE,
    overlap: number = DEFAULTS.CHUNK_OVERLAP,
  ): string[] {
    if (!text.trim()) return [];

    const paragraphs = text.split(/\n\s*\n/);
    const chunks: string[] = [];

    for (const para of paragraphs) {
      const trimmed = para.replace(/\s+/g, ' ').trim();
      if (!trimmed) continue;

      if (trimmed.length <= chunkSize) {
        chunks.push(trimmed);
      } else {
        // Paragraph too long — split by sentences
        const subChunks = this.splitLongText(trimmed, chunkSize, overlap);
        chunks.push(...subChunks);
      }
    }

    // Merge small adjacent chunks when possible, with overlap
    return this.mergeChunks(chunks, chunkSize, overlap);
  }

  private splitLongText(
    text: string,
    chunkSize: number,
    overlap: number,
  ): string[] {
    const sentences = text.split(/(?<=[.!?])\s+/);
    const chunks: string[] = [];
    let current = '';

    for (const sent of sentences) {
      if (current.length + sent.length > chunkSize && current.length > 0) {
        chunks.push(current.trim());
        // Start new chunk with overlap: keep last portion of previous chunk
        const overlapText = current.slice(-overlap);
        current = overlapText + ' ' + sent;
      } else {
        current += (current ? ' ' : '') + sent;
      }
    }

    if (current.trim()) {
      chunks.push(current.trim());
    }

    return chunks;
  }

  private mergeChunks(
    chunks: string[],
    chunkSize: number,
    overlap: number,
  ): string[] {
    if (chunks.length <= 1) return chunks;

    const merged: string[] = [];
    let i = 0;

    while (i < chunks.length) {
      let current = chunks[i];
      let j = i + 1;

      while (j < chunks.length && current.length + chunks[j].length + 1 <= chunkSize) {
        current += ' ' + chunks[j];
        j++;
      }

      merged.push(current);
      i = j;
    }

    return merged;
  }
}
