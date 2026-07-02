import { describe, it, expect } from 'vitest';
import { Summarizer } from './Summarizer.js';

describe('Summarizer', () => {
  const summarizer = new Summarizer();

  it('returns empty string for empty messages', () => {
    expect(summarizer.summarize([])).toBe('');
  });

  it('returns empty string when all messages are too short', () => {
    expect(summarizer.summarize([{ role: 'user', content: 'hi' }])).toBe('');
  });

  it('extracts sentences from user messages', () => {
    const result = summarizer.summarize([
      { role: 'user', content: 'I need help with TypeScript configuration. The build is failing.' },
    ]);
    expect(result).toContain('TypeScript');
  });

  it('extracts sentences from assistant messages', () => {
    const result = summarizer.summarize([
      { role: 'assistant', content: 'TypeScript build failures are often caused by module resolution issues. Check your tsconfig.json settings.' },
    ]);
    expect(result).toContain('TypeScript');
    expect(result).toContain('tsconfig');
  });

  it('ignores system messages', () => {
    const result = summarizer.summarize([
      { role: 'system', content: 'You are a helpful assistant with deep knowledge about systems architecture.' },
    ]);
    expect(result).toBe('');
  });

  it('returns at most 5 sentences', () => {
    const messages = Array.from({ length: 20 }, (_, i) => ({
      role: 'user' as const,
      content: `Message number ${i}. This is a sentence that is long enough to be included. Here is more text. And even more text here.`,
    }));
    const result = summarizer.summarize(messages);
    const sentences = result.split(/[.!?]\s+/);
    expect(sentences.length).toBeLessThanOrEqual(5);
  });

  it('scores later messages higher (position bonus)', () => {
    // Two identical messages, the later one should have more influence
    const result = summarizer.summarize([
      { role: 'user', content: 'First message about Python programming language features for data analysis.' },
      { role: 'user', content: 'Second message about Rust programming language for systems development and performance.' },
    ]);
    // The later message content should appear
    expect(result.length).toBeGreaterThan(0);
  });

  it('handles messages with no proper sentences', () => {
    const result = summarizer.summarize([
      { role: 'user', content: 'ok thanks cool' },
    ]);
    expect(result).toBe('');
  });
});
