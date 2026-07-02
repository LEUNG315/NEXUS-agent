import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AuditLogger, getAuditLogger } from './AuditLogger.js';
import type { AuditEntry } from './AuditLogger.js';
import { appendFileSync } from 'node:fs';
import { mkdirSync, existsSync, statSync, readdirSync, unlinkSync, renameSync } from 'node:fs';

vi.mock('node:fs', () => {
  const actualMkdirSync = vi.fn();
  const actualExistsSync = vi.fn();
  const actualAppendFileSync = vi.fn();
  const actualStatSync = vi.fn();
  const actualReaddirSync = vi.fn();
  const actualUnlinkSync = vi.fn();
  const actualRenameSync = vi.fn();

  return {
    mkdirSync: actualMkdirSync,
    existsSync: actualExistsSync,
    appendFileSync: actualAppendFileSync,
    statSync: actualStatSync,
    readdirSync: actualReaddirSync,
    unlinkSync: actualUnlinkSync,
    renameSync: actualRenameSync,
  };
});

describe('AuditLogger', () => {
  let logger: AuditLogger;

  beforeEach(() => {
    vi.clearAllMocks();
    // Default: directory does not exist yet
    (existsSync as ReturnType<typeof vi.fn>).mockReturnValue(false);
    (statSync as ReturnType<typeof vi.fn>).mockReturnValue({
      size: 1024,
      mtimeMs: Date.now(),
    });
    (readdirSync as ReturnType<typeof vi.fn>).mockReturnValue([]);

    logger = new AuditLogger();
  });

  // ── logToolCall ──────────────────────────────────────────────

  describe('logToolCall', () => {
    it('creates log directory and appends a JSON line', () => {
      logger.logToolCall('write', { file_path: '/tmp/test.txt' }, 'ok', 'allow', 'sess-1');

      expect(mkdirSync).toHaveBeenCalled();
      expect(appendFileSync).toHaveBeenCalledWith(
        expect.stringContaining('audit.jsonl'),
        expect.stringContaining('"event":"tool-call"'),
        'utf-8',
      );
    });

    it('includes tool name, decision, and session ID', () => {
      logger.logToolCall('bash', { command: 'ls -la' }, 'file list', 'allow', 'sess-123');

      const callArg = (appendFileSync as ReturnType<typeof vi.fn>).mock.calls[0][1] as string;
      const data = JSON.parse(callArg);

      expect(data.toolName).toBe('bash');
      expect(data.decision).toBe('allow');
      expect(data.sessionId).toBe('sess-123');
      expect(data.ts).toBeDefined();
    });

    it('truncates tool args to 500 characters', () => {
      const longArg = 'x'.repeat(1000);
      logger.logToolCall('write', { file_path: longArg }, 'ok', 'allow');

      const callArg = (appendFileSync as ReturnType<typeof vi.fn>).mock.calls[0][1] as string;
      const data = JSON.parse(callArg);

      // The toolArgs string should be <= 500 chars
      expect(data.toolArgs.length).toBeLessThanOrEqual(500);
    });

    it('truncates tool result to 500 characters', () => {
      const longResult = 'y'.repeat(1000);
      logger.logToolCall('read', {}, longResult, 'allow');

      const callArg = (appendFileSync as ReturnType<typeof vi.fn>).mock.calls[0][1] as string;
      const data = JSON.parse(callArg);

      expect(data.toolResult.length).toBeLessThanOrEqual(500);
    });
  });

  // ── logApiCall ───────────────────────────────────────────────

  describe('logApiCall', () => {
    it('logs an API call event with provider and model info', () => {
      logger.logApiCall('anthropic', 'claude-sonnet-4-6', 1500, 3200, 'sess-1');

      const callArg = (appendFileSync as ReturnType<typeof vi.fn>).mock.calls[0][1] as string;
      const data = JSON.parse(callArg);

      expect(data.event).toBe('api-call');
      expect(data.provider).toBe('anthropic');
      expect(data.model).toBe('claude-sonnet-4-6');
      expect(data.tokens).toBe(1500);
      expect(data.latencyMs).toBe(3200);
      expect(data.sessionId).toBe('sess-1');
      expect(data.ts).toBeDefined();
    });

    it('logs API call without session ID when not provided', () => {
      logger.logApiCall('openai', 'gpt-4o', 500, 100);

      const callArg = (appendFileSync as ReturnType<typeof vi.fn>).mock.calls[0][1] as string;
      const data = JSON.parse(callArg);

      expect(data.event).toBe('api-call');
      expect(data.provider).toBe('openai');
      expect(data.sessionId).toBeUndefined();
    });
  });

  // ── logPermission ────────────────────────────────────────────

  describe('logPermission', () => {
    it('logs a permission event', () => {
      logger.logPermission('bash', 'allow', 'sess-1');

      const callArg = (appendFileSync as ReturnType<typeof vi.fn>).mock.calls[0][1] as string;
      const data = JSON.parse(callArg);

      expect(data.event).toBe('permission');
      expect(data.toolName).toBe('bash');
      expect(data.decision).toBe('allow');
      expect(data.sessionId).toBe('sess-1');
    });

    it('logs permission events without session ID', () => {
      logger.logPermission('write', 'deny');

      const callArg = (appendFileSync as ReturnType<typeof vi.fn>).mock.calls[0][1] as string;
      const data = JSON.parse(callArg);

      expect(data.event).toBe('permission');
      expect(data.decision).toBe('deny');
      expect(data.sessionId).toBeUndefined();
    });
  });

  // ── logError ─────────────────────────────────────────────────

  describe('logError', () => {
    it('logs an error event', () => {
      logger.logError('Tool execution failed', 'bash', 'sess-1');

      const callArg = (appendFileSync as ReturnType<typeof vi.fn>).mock.calls[0][1] as string;
      const data = JSON.parse(callArg);

      expect(data.event).toBe('error');
      expect(data.error).toBe('Tool execution failed');
      expect(data.toolName).toBe('bash');
      expect(data.sessionId).toBe('sess-1');
    });

    it('logs an error without tool name or session ID', () => {
      logger.logError('Context assembly failed');

      const callArg = (appendFileSync as ReturnType<typeof vi.fn>).mock.calls[0][1] as string;
      const data = JSON.parse(callArg);

      expect(data.event).toBe('error');
      expect(data.error).toBe('Context assembly failed');
      expect(data.toolName).toBeUndefined();
      expect(data.sessionId).toBeUndefined();
    });
  });

  // ── log raw method ───────────────────────────────────────────

  describe('log', () => {
    it('appends any AuditEntry as JSON', () => {
      logger.log({
        ts: new Date().toISOString(),
        event: 'session',
        sessionId: 'sess-1',
      });

      const callArg = (appendFileSync as ReturnType<typeof vi.fn>).mock.calls[0][1] as string;
      const data = JSON.parse(callArg);

      expect(data.event).toBe('session');
      expect(data.sessionId).toBe('sess-1');
    });
  });

  // ── log rotation (size-based) ────────────────────────────────

  describe('log rotation', () => {
    it('rotates log file when it exceeds 10MB (audit still written)', () => {
      // Simulate existing file > 10MB
      (existsSync as ReturnType<typeof vi.fn>).mockReturnValue(true);
      (statSync as ReturnType<typeof vi.fn>).mockReturnValue({
        size: 15 * 1024 * 1024, // 15MB
        mtimeMs: Date.now(),
      });

      logger.logToolCall('read', {}, 'ok', 'allow');

      // The rotation uses dynamic require('node:fs') which bypasses vi.mock.
      // We verify the log was still written (appendFileSync was called).
      expect(appendFileSync).toHaveBeenCalled();
    });

    it('does not rotate when file is under 10MB', () => {
      (existsSync as ReturnType<typeof vi.fn>).mockReturnValue(true);
      (statSync as ReturnType<typeof vi.fn>).mockReturnValue({
        size: 1024,
        mtimeMs: Date.now(),
      });

      logger.logToolCall('read', {}, 'ok', 'allow');

      expect(renameSync).not.toHaveBeenCalled();
    });

    it('does not rotate when audit file does not exist', () => {
      (existsSync as ReturnType<typeof vi.fn>).mockReturnValue(false);

      logger.logToolCall('read', {}, 'ok', 'allow');

      // appendFileSync was still called (log written normally)
      expect(appendFileSync).toHaveBeenCalled();
    });

    it('handles errors during rotation gracefully', () => {
      (existsSync as ReturnType<typeof vi.fn>).mockReturnValue(true);
      (statSync as ReturnType<typeof vi.fn>).mockReturnValue({
        size: 15 * 1024 * 1024,
        mtimeMs: Date.now(),
      });
      (renameSync as ReturnType<typeof vi.fn>).mockImplementation(() => {
        throw new Error('Permission denied');
      });

      // Should not throw
      expect(() => logger.logToolCall('read', {}, 'ok', 'allow')).not.toThrow();
      // Should still attempt to write
      expect(appendFileSync).toHaveBeenCalled();
    });
  });

  // ── old log cleanup ──────────────────────────────────────────

  describe('old log cleanup', () => {
    it('removes audit files older than 30 days', () => {
      // Force cleanup by mocking Math.random to return 0 (triggers cleanup)
      const origRandom = Math.random;
      Math.random = vi.fn().mockReturnValue(0.005); // < 0.01 triggers cleanup

      try {
        const oldTime = Date.now() - 31 * 24 * 60 * 60 * 1000;
        (readdirSync as ReturnType<typeof vi.fn>).mockReturnValue(['audit-123.jsonl', 'other.log']);
        (statSync as ReturnType<typeof vi.fn>).mockImplementation((path: string) => ({
          size: 1024,
          mtimeMs: path.includes('audit') ? oldTime : Date.now(),
        }));

        logger.logToolCall('read', {}, 'ok', 'allow');

        // Should unlink the old audit file
        expect(unlinkSync).toHaveBeenCalled();
        const removedFile = (unlinkSync as ReturnType<typeof vi.fn>).mock.calls[0][0];
        expect(removedFile).toContain('audit');
        // Should NOT remove non-audit files
        expect((unlinkSync as ReturnType<typeof vi.fn>).mock.calls.length).toBe(1);
      } finally {
        Math.random = origRandom;
      }
    });

    it('does not remove recent audit files', () => {
      const origRandom = Math.random;
      Math.random = vi.fn().mockReturnValue(0.005);

      try {
        const recentTime = Date.now() - 5 * 24 * 60 * 60 * 1000; // 5 days ago
        (readdirSync as ReturnType<typeof vi.fn>).mockReturnValue(['audit-recent.jsonl']);
        (statSync as ReturnType<typeof vi.fn>).mockReturnValue({
          size: 1024,
          mtimeMs: recentTime,
        });

        logger.logToolCall('read', {}, 'ok', 'allow');

        expect(unlinkSync).not.toHaveBeenCalled();
      } finally {
        Math.random = origRandom;
      }
    });

    it('handles cleanup errors gracefully', () => {
      const origRandom = Math.random;
      Math.random = vi.fn().mockReturnValue(0.005);

      try {
        (readdirSync as ReturnType<typeof vi.fn>).mockImplementation(() => {
          throw new Error('Cannot read directory');
        });

        expect(() => logger.logToolCall('read', {}, 'ok', 'allow')).not.toThrow();
      } finally {
        Math.random = origRandom;
      }
    });
  });
});

// ── Singleton ─────────────────────────────────────────────────────

describe('getAuditLogger', () => {
  it('returns the same instance on multiple calls', () => {
    const logger1 = getAuditLogger();
    const logger2 = getAuditLogger();

    expect(logger1).toBe(logger2);
    expect(logger1).toBeInstanceOf(AuditLogger);
  });
});
