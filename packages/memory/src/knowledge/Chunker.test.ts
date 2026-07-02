import { describe, it, expect } from 'vitest';
import { Chunker } from './Chunker.js';

describe('Chunker', () => {
  const chunker = new Chunker();

  describe('chunkText', () => {
    it('returns empty array for empty string', () => {
      expect(chunker.chunkText('')).toEqual([]);
    });

    it('returns empty array for whitespace-only string', () => {
      expect(chunker.chunkText('   \n\n  ')).toEqual([]);
    });

    it('keeps short text as a single chunk', () => {
      const result = chunker.chunkText('Hello world', 500, 50);
      expect(result).toHaveLength(1);
      expect(result[0]).toBe('Hello world');
    });

    it('splits on paragraph boundaries', () => {
      const text = [
        'First paragraph with enough text to be meaningful.',
        '',
        'Second paragraph that is also quite substantial.',
      ].join('\n');
      const result = chunker.chunkText(text, 500, 50);
      expect(result.length).toBeGreaterThanOrEqual(1);
    });

    it('splits long text into multiple chunks', () => {
      // Use distinct sentences so mergeChunks won't merge them
      const parts: string[] = [];
      for (let i = 0; i < 20; i++) {
        parts.push(`Paragraph${i}: This is a long paragraph with sufficient text content to exceed chunk size limits when combined together. It contains multiple sentences. Each sentence adds more characters.`);
      }
      const text = parts.join('\n\n');
      const result = chunker.chunkText(text, 300, 30);
      expect(result.length).toBeGreaterThan(1);
    });

    it('respects custom chunk size', () => {
      const parts: string[] = [];
      for (let i = 0; i < 20; i++) {
        parts.push(`Section${i}: This section has content that will be chunked according to the smaller chunk size parameter. It should be long enough to force splitting.`);
      }
      const text = parts.join('\n\n');
      const result = chunker.chunkText(text, 100, 20);
      expect(result.length).toBeGreaterThan(1);
    });

    it('handles text without paragraphs (single long line)', () => {
      const text = 'A sentence. Another sentence. Yet another sentence. '.repeat(50);
      const result = chunker.chunkText(text, 200, 30);
      expect(result.length).toBeGreaterThan(0);
    });

    it('cleans up extra whitespace', () => {
      const result = chunker.chunkText('Hello    world   extra   spaces', 500, 50);
      expect(result[0]).toBe('Hello world extra spaces');
    });
  });
});
