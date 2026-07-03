// @ts-nocheck
import { describe, it, expect } from 'vitest';
import { MemoryExtractor } from './MemoryExtractor.js';
import type { ExtractionResult } from './MemoryExtractor.js';

describe('MemoryExtractor', () => {
  const extractor = new MemoryExtractor();

  // ── Decision extraction ────────────────────────────────────────

  describe('extract — decisions', () => {
    it('extracts explicit decisions from assistant text', () => {
      const result = extractor.extract(
        'I have decided to use PostgreSQL instead of SQLite for the production database. This will ensure better concurrency support and reliability. The migration will happen in the next sprint.',
      );

      const decisions = result.entries.filter(e => e.category === 'decision');
      expect(decisions.length).toBeGreaterThan(0);
      expect(decisions[0].content).toContain('decided to use PostgreSQL');
      expect(decisions[0].category).toBe('decision');
      expect(decisions[0].importance).toBe(0.8);
      expect(decisions[0].scope).toBe('cross-session');
    });

    it('extracts decisions with "the fix is" pattern', () => {
      const result = extractor.extract(
        'After investigating the issue, the fix is to add proper error handling in the middleware layer. We should also add logging for debugging purposes.',
      );

      const decisions = result.entries.filter(e => e.category === 'decision');
      expect(decisions.length).toBeGreaterThan(0);
    });

    it('extracts decisions with "we should" pattern', () => {
      const result = extractor.extract(
        'We should refactor the authentication module to use JWT tokens instead of session cookies. This aligns with our API-first architecture.',
      );

      const decisions = result.entries.filter(e => e.category === 'decision');
      expect(decisions.length).toBeGreaterThan(0);
    });

    it('extracts decisions with "recommend" pattern', () => {
      const result = extractor.extract(
        'Based on the analysis, I recommend using Redis for caching rather than in-memory storage.',
      );

      const decisions = result.entries.filter(e => e.category === 'decision');
      expect(decisions.length).toBeGreaterThan(0);
    });

    it('detects "I will" as a decision keyword', () => {
      const result = extractor.extract(
        'I will refactor the user service to follow the repository pattern for better testability.',
      );

      const decisions = result.entries.filter(e => e.category === 'decision');
      expect(decisions.length).toBeGreaterThan(0);
    });

    it('does not classify short sentences as decisions', () => {
      const result = extractor.extract('OK. Got it. Will do.');

      const decisions = result.entries.filter(e => e.category === 'decision');
      // Sentences under 15 chars are skipped
      expect(decisions.length).toBe(0);
    });
  });

  // ── User preference extraction ─────────────────────────────────

  describe('extract — preferences', () => {
    it('extracts user preferences from assistant text', () => {
      const result = extractor.extract(
        'I prefer using functional components over class components in React. I always use arrow functions for consistency. My workflow involves test-driven development.',
      );

      const preferences = result.entries.filter(e => e.category === 'preference');
      expect(preferences.length).toBeGreaterThan(0);
      expect(preferences[0].importance).toBe(0.9);
      expect(preferences[0].scope).toBe('cross-session');
    });

    it('extracts "I like" preference pattern', () => {
      const result = extractor.extract(
        'I like using Zod for runtime type validation. It integrates well with TypeScript.',
      );

      const preferences = result.entries.filter(e => e.category === 'preference');
      expect(preferences.length).toBeGreaterThan(0);
    });

    it('extracts "I never" preference pattern', () => {
      const result = extractor.extract(
        'I never use any type in TypeScript. I prefer explicit typing even if it is more verbose.',
      );

      const preferences = result.entries.filter(e => e.category === 'preference');
      expect(preferences.length).toBeGreaterThan(0);
    });

    it('extracts "I tend to" preference pattern', () => {
      const result = extractor.extract(
        'I tend to favor composition over inheritance in my design patterns.',
      );

      const preferences = result.entries.filter(e => e.category === 'preference');
      expect(preferences.length).toBeGreaterThan(0);
    });
  });

  // ── File change extraction ─────────────────────────────────────

  describe('extract — file changes', () => {
    it('extracts modified files from tool results', () => {
      const result = extractor.extract(
        'I made some changes to the codebase.',
        [
          {
            toolName: 'Write',
            output: 'Wrote file /src/components/Button.tsx successfully',
          },
          {
            toolName: 'Edit',
            output: 'Edited /src/utils/helpers.ts at line 42',
          },
        ],
      );

      const facts = result.entries.filter(e => e.category === 'fact');
      const fileEntry = facts.find(e => e.content.startsWith('Modified:'));
      expect(fileEntry).toBeDefined();
      expect(fileEntry!.content).toContain('Button.tsx');
      expect(fileEntry!.content).toContain('helpers.ts');
      expect(fileEntry!.importance).toBe(0.6);
      expect(fileEntry!.scope).toBe('session');
    });

    it('deduplicates duplicate file paths', () => {
      const result = extractor.extract(
        'Updated the component.',
        [
          {
            toolName: 'Edit',
            output: 'Edited /src/app.ts line 10\nAlso changed /src/app.ts line 25',
          },
        ],
      );

      const facts = result.entries.filter(e => e.category === 'fact');
      const fileEntry = facts.find(e => e.content.startsWith('Modified:'));
      expect(fileEntry).toBeDefined();
      // /src/app.ts should only appear once
      const appTsCount = (fileEntry!.content.match(/app\.ts/g) || []).length;
      expect(appTsCount).toBe(1);
    });

    it('extracts tool action summaries', () => {
      const result = extractor.extract(
        'I ran the tests and made changes.',
        [
          { toolName: 'Bash', output: 'Tests passed: 42/42' },
          { toolName: 'Write', output: 'Created src/new-file.ts' },
        ],
      );

      const facts = result.entries.filter(e => e.category === 'fact');
      const actionEntry = facts.find(e => e.content.includes('Ran:') || e.content.includes('Wrote'));
      expect(actionEntry).toBeDefined();
    });

    it('skips tool results with errors', () => {
      const result = extractor.extract(
        'Some tools failed.',
        [
          {
            toolName: 'Write',
            output: 'Wrote /src/bad.ts',
            error: 'Permission denied',
          },
          {
            toolName: 'Edit',
            output: 'Edited /src/good.ts',
          },
        ],
      );

      const facts = result.entries.filter(e => e.category === 'fact');
      const fileEntry = facts.find(e => e.content.startsWith('Modified:'));
      if (fileEntry) {
        // Should not include the errored file
        expect(fileEntry.content).not.toContain('bad.ts');
      }
    });
  });

  // ── Bug pattern extraction ─────────────────────────────────────

  describe('extract — bugs', () => {
    it('extracts bug patterns from text', () => {
      const result = extractor.extract(
        'I found a race condition in the database connection pool. The issue causes occasional deadlocks under high load. We need to add proper mutex locking.',
      );

      const bugs = result.entries.filter(e => e.category === 'bug');
      expect(bugs.length).toBeGreaterThan(0);
      expect(bugs[0].content).toContain('Bug context');
      expect(bugs[0].importance).toBe(0.7);
      expect(bugs[0].scope).toBe('cross-session');
    });

    it('extracts TypeError mentions', () => {
      const result = extractor.extract(
        'The application is throwing a TypeError when accessing undefined properties on the response object.',
      );

      const bugs = result.entries.filter(e => e.category === 'bug');
      expect(bugs.length).toBeGreaterThan(0);
    });

    it('extracts ReferenceError mentions', () => {
      const result = extractor.extract(
        'We have a ReferenceError in the login flow. The variable is not defined in that scope.',
      );

      const bugs = result.entries.filter(e => e.category === 'bug');
      expect(bugs.length).toBeGreaterThan(0);
    });

    it('extracts "not working" bug reports', () => {
      const result = extractor.extract(
        'The file upload feature is not working after the latest refactoring. It fails with a 500 error.',
      );

      const bugs = result.entries.filter(e => e.category === 'bug');
      expect(bugs.length).toBeGreaterThan(0);
    });
  });

  // ── extractFromUser ────────────────────────────────────────────

  describe('extractFromUser', () => {
    it('extracts preferences from user messages', () => {
      const result = extractor.extractFromUser(
        'I prefer using pnpm over npm. I always write tests before implementation.',
      );

      const preferences = result.entries.filter(e => e.category === 'preference');
      expect(preferences.length).toBeGreaterThanOrEqual(1);
      expect(preferences[0].importance).toBe(0.9);
    });

    it('skips short sentences', () => {
      const result = extractor.extractFromUser('OK. Got it.');

      expect(result.entries.length).toBe(0);
    });

    it('returns empty for messages without preferences', () => {
      const result = extractor.extractFromUser(
        'Can you implement a login page with email and password fields?',
      );

      expect(result.entries.filter(e => e.category === 'preference').length).toBe(0);
    });

    it('extracts "I use" preference from user', () => {
      const result = extractor.extractFromUser(
        'I use VSCode with the Vim extension for my daily coding.',
      );

      const preferences = result.entries.filter(e => e.category === 'preference');
      expect(preferences.length).toBeGreaterThan(0);
      expect(preferences[0].content).toContain('VSCode');
    });
  });

  // ── Importance scoring ─────────────────────────────────────────

  describe('importance scoring', () => {
    it('assigns importance 0.9 to preferences', () => {
      const result = extractor.extract(
        'I prefer using TypeScript for all new projects. It catches bugs early.',
      );

      const preference = result.entries.find(e => e.category === 'preference');
      expect(preference).toBeDefined();
      expect(preference!.importance).toBe(0.9);
    });

    it('assigns importance 0.8 to decisions', () => {
      const result = extractor.extract(
        'I have decided to use microservices architecture for the new platform.',
      );

      const decision = result.entries.find(e => e.category === 'decision');
      expect(decision).toBeDefined();
      expect(decision!.importance).toBe(0.8);
    });

    it('assigns importance 0.7 to bugs', () => {
      const result = extractor.extract(
        'There is a null pointer bug in the authentication service that needs fixing.',
      );

      const bug = result.entries.find(e => e.category === 'bug');
      expect(bug).toBeDefined();
      expect(bug!.importance).toBe(0.7);
    });

    it('assigns importance 0.6 to file changes', () => {
      const result = extractor.extract(
        'Updated files.',
        [{ toolName: 'Write', output: 'Wrote /src/hello.ts' }],
      );

      const fileEntry = result.entries.find(e => e.content.startsWith('Modified:'));
      expect(fileEntry).toBeDefined();
      expect(fileEntry!.importance).toBe(0.6);
    });
  });

  // ── Edge cases ─────────────────────────────────────────────────

  describe('edge cases', () => {
    it('handles empty assistant content', () => {
      const result = extractor.extract('');
      expect(result.entries.length).toBe(0);
    });

    it('handles empty tool results array', () => {
      const result = extractor.extract('Some text.', []);
      expect(result.entries.length).toBe(0); // no decisions/preferences/bugs in short text
    });

    it('handles undefined tool results', () => {
      const result = extractor.extract('The fix is to add a null check before accessing the property.');
      expect(result.entries.length).toBeGreaterThan(0);
    });

    it('truncates long content to 300 characters', () => {
      const longDecision = 'I have decided to ' + 'use '.repeat(200) + 'TypeScript everywhere.';
      const result = extractor.extract(longDecision);

      const decisions = result.entries.filter(e => e.category === 'decision');
      expect(decisions.length).toBeGreaterThan(0);
      for (const d of decisions) {
        expect(d.content.length).toBeLessThanOrEqual(300);
      }
    });

    it('extracts multiple categories from the same text', () => {
      const result = extractor.extract(
        'I prefer using arrow functions. I have decided to migrate to React 19. There is a bug in the pagination component that causes incorrect page counts. This change modifies /src/App.tsx and /src/index.tsx.',
        [{ toolName: 'Edit', output: 'Changed /src/App.tsx and /src/index.tsx' }],
      );

      const categories = new Set(result.entries.map(e => e.category));
      expect(categories.has('preference')).toBe(true);
      expect(categories.has('decision')).toBe(true);
      expect(categories.has('bug')).toBe(true);
      expect(categories.has('fact')).toBe(true);
    });
  });
});
