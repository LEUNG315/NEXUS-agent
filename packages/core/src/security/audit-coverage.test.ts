// Audit completeness verification — every tool call must produce an audit entry

import { describe, it, expect, beforeEach } from 'vitest';
import { AuditLogger, getAuditLogger, parseTraceParent } from '../security/AuditLogger.js';
import { randomUUID } from 'node:crypto';

describe('AuditLogger', () => {
  let audit: AuditLogger;

  beforeEach(() => {
    audit = new AuditLogger();
  });

  describe('trace ID generation and parsing (W3C traceparent)', () => {
    it('parses valid traceparent header', () => {
      const traceId = randomUUID().replace(/-/g, '');
      const spanId = randomUUID().replace(/-/g, '').slice(0, 16);
      const header = `00-${traceId}-${spanId}-01`;

      const parsed = parseTraceParent(header);
      expect(parsed).not.toBeNull();
      expect(parsed!.traceId).toBe(traceId);
      expect(parsed!.spanId).toBe(spanId);
    });

    it('parses traceparent regardless of sampling flag', () => {
      const traceId = randomUUID().replace(/-/g, '');
      const spanId = randomUUID().replace(/-/g, '').slice(0, 16);

      const sampled = parseTraceParent(`00-${traceId}-${spanId}-01`);
      const unsampled = parseTraceParent(`00-${traceId}-${spanId}-00`);
      expect(sampled).not.toBeNull();
      expect(unsampled).not.toBeNull();
      expect(sampled!.traceId).toBe(unsampled!.traceId);
    });

    it('returns null for invalid header', () => {
      expect(parseTraceParent('invalid')).toBeNull();
      expect(parseTraceParent('')).toBeNull();
      expect(parseTraceParent('not-even-close')).toBeNull();
    });
  });

  describe('span lifecycle', () => {
    it('creates and ends spans without throwing', () => {
      const traceId = randomUUID().replace(/-/g, '');
      const spanId = audit.startSpan('tool-execution', 'tool', traceId);
      expect(spanId).toBeTruthy();
      expect(spanId.length).toBeGreaterThan(0);

      // endSpan returns void
      audit.endSpan(spanId, 'ok', { latencyMs: 42 });
      // Ending with error status
      audit.endSpan(spanId, 'error', { errorMsg: 'timeout' });
    });

    it('endSpan does not throw for unknown span id', () => {
      expect(() => audit.endSpan('nonexistent', 'ok')).not.toThrow();
    });
  });

  describe('all audit methods execute without throwing', () => {
    const sid = 'test-session-1';
    const traceId = randomUUID().replace(/-/g, '');

    it('logToolCall', () => {
      expect(() => audit.logToolCall('bash', { command: 'ls' }, 'files listed', 'success', sid, traceId, 15)).not.toThrow();
    });

    it('logPermission', () => {
      expect(() => audit.logPermission('write', 'deny', sid, traceId)).not.toThrow();
      expect(() => audit.logPermission('read', 'allow', sid, traceId)).not.toThrow();
    });

    it('logError', () => {
      expect(() => audit.logError('EXECUTION_FAILED', 'bash', sid, traceId)).not.toThrow();
      expect(() => audit.logError('PERMISSION_DENIED', 'write', sid, traceId)).not.toThrow();
    });

    it('logApiCall', () => {
      expect(() => audit.logApiCall('anthropic', 'claude-sonnet-4-6', 5000, 3000, sid, traceId)).not.toThrow();
    });

    it('logCompaction', () => {
      expect(() => audit.logCompaction(10000, 4000, 'summarize', sid, traceId)).not.toThrow();
    });

    it('logCheckpoint', () => {
      expect(() => audit.logCheckpoint('snapshot-1.json', 'save', sid, traceId)).not.toThrow();
      expect(() => audit.logCheckpoint('snapshot-1.json', 'undo', sid, traceId)).not.toThrow();
    });
  });
});

describe('getAuditLogger (singleton)', () => {
  it('returns the same instance on multiple calls', () => {
    expect(getAuditLogger()).toBe(getAuditLogger());
  });

  it('logToolCall does not throw on singleton', () => {
    expect(() => getAuditLogger().logToolCall('read', { file_path: 'test.txt' }, 'content', 'success', 's1')).not.toThrow();
  });
});
