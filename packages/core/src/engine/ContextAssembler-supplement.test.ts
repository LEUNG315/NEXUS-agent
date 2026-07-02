import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ContextAssembler } from './ContextAssembler.js';
import type { UnifiedMessage } from '@nexus-ai/shared';
import * as tokensModule from '@nexus-ai/shared';

// ── helpers ───────────────────────────────────────────────────

function makeMsg(
  content: string,
  role: 'user' | 'assistant' | 'system' | 'tool' = 'user',
  overrides: Partial<UnifiedMessage> = {},
): UnifiedMessage {
  return {
    id: crypto.randomUUID(),
    sessionId: 's1',
    role,
    content,
    createdAt: new Date().toISOString(),
    ...overrides,
  };
}

function makeToolMsg(
  toolCallId: string,
  content: string,
): UnifiedMessage {
  return {
    id: crypto.randomUUID(),
    sessionId: 's1',
    role: 'tool',
    content,
    toolResult: { toolCallId, output: content },
    createdAt: new Date().toISOString(),
  };
}

// ── tests ────────────────────────────────────────────────────

describe('ContextAssembler — supplement', () => {
  let assembler: ContextAssembler;

  beforeEach(() => {
    assembler = new ContextAssembler();
    vi.restoreAllMocks();
  });

  // ── 1. extractKeyFacts ───────────────────────────────────

  describe('extractKeyFacts', () => {
    const callExtract = (msgs: UnifiedMessage[]) =>
      (assembler as any).extractKeyFacts(msgs) as {
        decisions: string[];
        files: string[];
        actions: string[];
        userGoals: string[];
        errors: string[];
      };

    it('extracts user goals from user messages (first 300 chars, newlines collapsed)', () => {
      const msgs = [makeMsg('Build a REST API with Express and TypeScript.\nAdd WebSocket support.')];
      const facts = callExtract(msgs);
      expect(facts.userGoals.length).toBe(1);
      expect(facts.userGoals[0]).toContain('REST API');
      expect(facts.userGoals[0]).not.toContain('\n');
    });

    it('skips user messages under 10 chars as goals', () => {
      const msgs = [makeMsg('Hi'), makeMsg('Build a complete CI/CD pipeline for the monorepo.')];
      const facts = callExtract(msgs);
      expect(facts.userGoals.length).toBe(1);
      expect(facts.userGoals[0]).toContain('CI/CD');
    });

    it('extracts decisions from assistant messages matching DECISION_KEYWORDS', () => {
      const msgs = [
        makeMsg(
          'I decided to use PostgreSQL for persistence. We should implement caching with Redis. The user confirmed the UI framework. Also replaced the legacy auth module.',
          'assistant',
        ),
      ];
      const facts = callExtract(msgs);
      expect(facts.decisions.length).toBeGreaterThanOrEqual(3);
      expect(facts.decisions.some((d) => d.includes('PostgreSQL'))).toBe(true);
      expect(facts.decisions.some((d) => d.includes('Redis'))).toBe(true);
      expect(facts.decisions.some((d) => d.includes('legacy auth'))).toBe(true);
    });

    it('filters out short decision-bearing sentences (< 20 chars)', () => {
      const msgs = [
        makeMsg('I fixed it. Decided to use a completely different architecture for the service layer.', 'assistant'),
      ];
      const facts = callExtract(msgs);
      // "I fixed it." is < 20 chars after trim, should be filtered out
      expect(facts.decisions.every((d) => d.length >= 20)).toBe(true);
    });

    it('extracts file paths matching FILE_PATH_RE', () => {
      // Use extensions without alternation prefix conflicts (.py, .rs, .go, .rb, .md, .toml, .css, .html, .sql)
      const msgs = [
        makeMsg('Modified src/components/Header.rs and /etc/nginx/conf.d/default.toml Also touched lib/utils/helpers.py'),
      ];
      const facts = callExtract(msgs);
      expect(facts.files.length).toBeGreaterThanOrEqual(2);
      expect(facts.files.some((f: string) => f.includes('Header.rs'))).toBe(true);
      expect(facts.files.some((f: string) => f.includes('helpers.py'))).toBe(true);
    });

    it('deduplicates file paths', () => {
      const msgs = [
        makeMsg('Edit src/app.ts'),
        makeMsg('Also edit src/app.ts again'),
      ];
      const facts = callExtract(msgs);
      const appTsCount = facts.files.filter((f) => f.includes('app.ts')).length;
      expect(appTsCount).toBe(1);
    });

    it('extracts actions from tool messages', () => {
      const msgs = [
        makeToolMsg('file-read', 'content of file.txt'),
        makeToolMsg('grep', 'found 3 matches'),
        makeToolMsg('a-very-long-tool-call-id-that-exceeds-thirty-characters', 'result'),
      ];
      const facts = callExtract(msgs);
      expect(facts.actions.length).toBe(3);
      expect(facts.actions.some((a) => a.startsWith('file-read'))).toBe(true);
      // Long tool names should be truncated
      expect(facts.actions.some((a) => a.includes('.. → result'))).toBe(true);
    });

    it('detects error keywords in message content', () => {
      const msgs = [
        makeMsg('Error: cannot connect to database on port 5432'),
        makeMsg('Permission denied when reading /etc/secret'),
      ];
      const facts = callExtract(msgs);
      expect(facts.errors.length).toBeGreaterThanOrEqual(1);
      expect(facts.errors.some((e) => e.toLowerCase().includes('error'))).toBe(true);
    });

    it('caps errors at 10 entries', () => {
      const msgs = Array.from({ length: 20 }, (_, i) =>
        makeMsg(`Error number ${i}: failed operation with code ${i}`, 'tool'),
      );
      const facts = callExtract(msgs);
      expect(facts.errors.length).toBeLessThanOrEqual(10);
    });
  });

  // ── 2. getContextWarning ─────────────────────────────────

  describe('getContextWarning', () => {
    it('returns "ok" when token usage is below 80%', () => {
      vi.spyOn(tokensModule, 'estimateMessagesTokenCount').mockReturnValue(50000);
      const result = assembler.getContextWarning([makeMsg('hello')]);
      expect(result).toBe('ok');
    });

    it('returns "warn" when token usage >= 80% and < 90%', () => {
      // 80% of 128000 = 102400
      vi.spyOn(tokensModule, 'estimateMessagesTokenCount').mockReturnValue(105000);
      const result = assembler.getContextWarning([makeMsg('hello')]);
      expect(result).toBe('warn');
    });

    it('returns "critical" when token usage >= 90%', () => {
      // 90% of 128000 = 115200
      vi.spyOn(tokensModule, 'estimateMessagesTokenCount').mockReturnValue(120000);
      const result = assembler.getContextWarning([makeMsg('hello')]);
      expect(result).toBe('critical');
    });

    it('returns "critical" at exactly 90% boundary', () => {
      vi.spyOn(tokensModule, 'estimateMessagesTokenCount').mockReturnValue(115200);
      const result = assembler.getContextWarning([makeMsg('hello')]);
      expect(result).toBe('critical');
    });

    it('returns "warn" at exactly 80% boundary', () => {
      vi.spyOn(tokensModule, 'estimateMessagesTokenCount').mockReturnValue(102400);
      const result = assembler.getContextWarning([makeMsg('hello')]);
      expect(result).toBe('warn');
    });
  });

  // ── 3. getCompactionResult ───────────────────────────────

  describe('getCompactionResult', () => {
    it('returns correct initial structure (no compaction yet)', () => {
      const result = assembler.getCompactionResult();
      expect(result).toEqual({
        compacted: false,
        level: 'none',
        preTokens: 0,
        postTokens: 0,
        filesToRestore: [],
        compactCount: 0,
      });
    });

    it('reflects compaction after assemble triggers compaction', async () => {
      // Create enough messages to trigger compaction
      const messages = Array.from({ length: 60 }, (_, i) =>
        makeMsg(`Message number ${i} `.repeat(15000)),
      );
      const request = {
        sessionId: 's1',
        messages,
        providerId: 'p1',
        modelId: 'gpt-4o',
      };

      await assembler.assemble(request);
      const result = assembler.getCompactionResult();

      expect(result.compacted).toBe(true);
      expect(result.level).not.toBe('none');
      expect(result.preTokens).toBeGreaterThan(0);
      expect(result.postTokens).toBeGreaterThan(0);
      expect(result.compactCount).toBeGreaterThanOrEqual(1);
    });
  });

  // ── 4. isAutoCompactDisabled + circuit breaker ────────────

  describe('isAutoCompactDisabled and circuit breaker', () => {
    it('returns false initially', () => {
      expect(assembler.isAutoCompactDisabled()).toBe(false);
    });

    it('returns false after fewer than 3 failures', async () => {
      vi.spyOn(tokensModule, 'estimateMessagesTokenCount').mockReturnValue(999999);
      let callCount = 0;
      const compactSpy = vi.spyOn(assembler as any, 'microCompact');
      compactSpy.mockImplementation((msgs: any) => {
        callCount++;
        if (callCount <= 2) throw new Error('simulated failure');
        return msgs;
      });

      // 1st assemble — fails, consecutiveFailures = 1
      await assembler.assemble({ sessionId: 's1', messages: [makeMsg('hi')], providerId: 'p1', modelId: 'gpt-4o' });
      expect(assembler.isAutoCompactDisabled()).toBe(false);

      // 2nd assemble — fails, consecutiveFailures = 2
      await assembler.assemble({ sessionId: 's1', messages: [makeMsg('hi')], providerId: 'p1', modelId: 'gpt-4o' });
      expect(assembler.isAutoCompactDisabled()).toBe(false);
    });

    it('disables auto-compact after 3 consecutive failures (circuit breaker)', async () => {
      vi.spyOn(tokensModule, 'estimateMessagesTokenCount').mockReturnValue(999999);
      const compactSpy = vi.spyOn(assembler as any, 'microCompact');
      compactSpy.mockImplementation(() => {
        throw new Error('simulated persistent failure');
      });

      // 3 consecutive failures should trip the breaker
      for (let i = 0; i < 3; i++) {
        await assembler.assemble({ sessionId: 's1', messages: [makeMsg('hi')], providerId: 'p1', modelId: 'gpt-4o' });
      }
      expect(assembler.isAutoCompactDisabled()).toBe(true);
    });
  });

  // ── 5. getFilesToRestore ─────────────────────────────────

  describe('getFilesToRestore', () => {
    it('returns empty array initially', () => {
      expect(assembler.getFilesToRestore()).toEqual([]);
    });

    it('returns most recent files (up to 5, most recent first)', () => {
      assembler.recordEdit('src/a.ts');
      assembler.recordEdit('src/b.ts');
      assembler.recordEdit('src/c.ts');
      assembler.recordEdit('src/d.ts');
      assembler.recordEdit('src/e.ts');
      assembler.recordEdit('src/f.ts'); // 6th
      assembler.recordEdit('src/g.ts'); // 7th

      const files = assembler.getFilesToRestore();
      expect(files.length).toBeLessThanOrEqual(5);
      // Most recent first
      expect(files[0]).toBe('src/g.ts');
    });

    it('deduplicates — recording same file moves it to most recent', () => {
      assembler.recordEdit('src/old.ts');
      assembler.recordEdit('src/mid.ts');
      assembler.recordEdit('src/old.ts'); // re-record

      const files = assembler.getFilesToRestore();
      expect(files[0]).toBe('src/old.ts');
      expect(files.filter((f) => f === 'src/old.ts').length).toBe(1);
    });
  });

  // ── 6. recordEdit ────────────────────────────────────────

  describe('recordEdit', () => {
    it('starts with empty recentlyEdited', () => {
      const files = assembler.getFilesToRestore();
      expect(files).toEqual([]);
    });

    it('adds a single file', () => {
      assembler.recordEdit('src/main.ts');
      expect(assembler.getFilesToRestore()).toContain('src/main.ts');
    });

    it('maintains insertion order (most recent last in internal array)', () => {
      assembler.recordEdit('src/1.ts');
      assembler.recordEdit('src/2.ts');
      const files = assembler.getFilesToRestore();
      expect(files[0]).toBe('src/2.ts');
      expect(files[1]).toBe('src/1.ts');
    });

    it('truncates oldest when exceeding RECENTLY_EDITED_RESTORE * 3', () => {
      // RECENTLY_EDITED_RESTORE = 5, so cap at 5*3 = 15 → truncate to 10 when exceeding
      for (let i = 0; i < 20; i++) {
        assembler.recordEdit(`src/${i}.ts`);
      }
      const files = assembler.getFilesToRestore();
      expect(files.length).toBeLessThanOrEqual(5);
      // Most recent files are the highest numbered ones
      expect(files[0]).toBe('src/19.ts');
    });
  });

  // ── 7. shouldCompact with configurable threshold ─────────

  describe('shouldCompact', () => {
    it('returns false when token count is below effective threshold', () => {
      vi.spyOn(tokensModule, 'estimateMessagesTokenCount').mockReturnValue(1000);
      expect(assembler.shouldCompact([makeMsg('hello')])).toBe(false);
    });

    it('returns true when token count exceeds critical threshold (90%)', () => {
      // CRITICAL threshold: (128000 - 13000) * 0.90 = 103500
      // WARN threshold (idle compact): (128000 - 13000) * 0.80 = 92000
      vi.spyOn(tokensModule, 'estimateMessagesTokenCount').mockReturnValue(105000);
      expect(assembler.shouldCompact([makeMsg('x')])).toBe(true);
    });

    it('returns false at warn level (idle compaction, not immediate)', () => {
      // At warn level (80-90%), shouldCompact returns false, shouldScheduleIdleCompact returns true
      vi.spyOn(tokensModule, 'estimateMessagesTokenCount').mockReturnValue(95000);
      expect(assembler.shouldCompact([makeMsg('x')])).toBe(false);
      expect(assembler.shouldScheduleIdleCompact([makeMsg('x')])).toBe(true);
    });

    it('returns false when auto-compact is disabled by circuit breaker', async () => {
      // Trip the circuit breaker first
      vi.spyOn(tokensModule, 'estimateMessagesTokenCount').mockReturnValue(999999);
      const compactSpy = vi.spyOn(assembler as any, 'microCompact');
      compactSpy.mockImplementation(() => {
        throw new Error('fail');
      });
      for (let i = 0; i < 3; i++) {
        await assembler.assemble({ sessionId: 's1', messages: [makeMsg('hi')], providerId: 'p1', modelId: 'gpt-4o' });
      }
      expect(assembler.isAutoCompactDisabled()).toBe(true);

      // Now shouldCompact returns false even with high token count
      vi.spyOn(tokensModule, 'estimateMessagesTokenCount').mockReturnValue(999999);
      expect(assembler.shouldCompact([makeMsg('x')])).toBe(false);
    });
  });

  // ── 8. Compaction summary includes structured sections ───

  // Each message is ~80K+ chars so that even after L1 truncation
  // (keeping only 5 recent full, truncating the rest to ~150 chars),
  // the token count stays above the L2/L3 threshold.
  const LONG = 6000;

  describe('compaction summary sections', () => {
    it('includes "## Goals" in compaction summary', async () => {
      const messages = Array.from({ length: 30 }, (_, i) =>
        makeMsg(`goal msg ${i}: Build enterprise SaaS platform `.repeat(LONG)),
      );
      const request = { sessionId: 's1', messages, providerId: 'p1', modelId: 'gpt-4o' };
      const result = await assembler.assemble(request);
      const summary = result.messages.find(
        (m) => m.role === 'user' && m.content.includes('Context compacted'),
      );
      expect(summary).toBeDefined();
      expect(summary!.content).toContain('## Goals');
    });

    it('includes "## Key Decisions" when decision-bearing messages exist', async () => {
      const decisions = Array.from({ length: 10 }, () =>
        makeMsg('I decided to use microservices for scalability purposes and chose Kubernetes.', 'assistant'),
      );
      const filler = Array.from({ length: 30 }, (_, i) =>
        makeMsg(`Filler message ${i} `.repeat(LONG)),
      );
      const allMsgs = [...filler, ...decisions];
      const request = { sessionId: 's1', messages: allMsgs, providerId: 'p1', modelId: 'gpt-4o' };
      const result = await assembler.assemble(request);
      const summary = result.messages.find(
        (m) => m.role === 'user' && m.content.includes('Context compacted'),
      );
      expect(summary).toBeDefined();
      expect(summary!.content).toContain('## Key Decisions');
    });

    it('includes "## Files Referenced" when file paths are in messages', async () => {
      // Mix file paths into large messages so post-L1 token count stays high
      const withFiles = Array.from({ length: 10 }, () =>
        makeMsg('Edit src/components/Dashboard.rs and lib/utils/format.py '.repeat(LONG)),
      );
      const filler = Array.from({ length: 30 }, (_, i) =>
        makeMsg(`Filler ${i} `.repeat(LONG)),
      );
      const allMsgs = [...filler, ...withFiles];
      const request = { sessionId: 's1', messages: allMsgs, providerId: 'p1', modelId: 'gpt-4o' };
      const result = await assembler.assemble(request);
      const summary = result.messages.find(
        (m) => m.role === 'user' && m.content.includes('Context compacted'),
      );
      expect(summary).toBeDefined();
      expect(summary!.content).toContain('## Files Referenced');
    });

    it('caps summary at 3000 characters', async () => {
      const longMsgs = Array.from({ length: 30 }, () =>
        makeMsg('Very long message with lots of decisions, files like src/a.ts, actions and goals '.repeat(LONG)),
      );
      const request = { sessionId: 's1', messages: longMsgs, providerId: 'p1', modelId: 'gpt-4o' };
      const result = await assembler.assemble(request);
      const summary = result.messages.find(
        (m) => m.role === 'user' && m.content.includes('Context compacted'),
      );
      expect(summary).toBeDefined();
      expect(summary!.content.length).toBeLessThanOrEqual(3000);
    });
  });
});
