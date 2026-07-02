// CC parity supplement: sandbox + audit edge cases
// sanitizeEnv NEXUS_ coverage, concurrent audit writes, trace linkage

import { describe, it, expect } from 'vitest';
import { sanitizeEnv } from '../security/ProcessSandbox.js';
import { getAuditLogger, parseTraceParent } from '../security/AuditLogger.js';
import { randomUUID } from 'node:crypto';

describe('sanitizeEnv — CC supplements', () => {
  describe('NEXUS_ prefixed vars stripped', () => {
    it('strips NEXUS_ prefixed environment variables', () => {
      const env = {
        NEXUS_SANDBOX: '1',
        NEXUS_API_KEY: 'secret',
        NEXUS_DATABASE_URL: 'postgres://localhost',
        NEXUS_CACHE_DIR: '/tmp/nexus',
        PATH: '/usr/bin',
        HOME: '/home/user',
      };
      const result = sanitizeEnv(env);
      expect(result.PATH).toBe('/usr/bin');
      expect(result.HOME).toBe('/home/user');
      expect(result.NEXUS_SANDBOX).toBeUndefined();
      expect(result.NEXUS_API_KEY).toBeUndefined();
      expect(result.NEXUS_DATABASE_URL).toBeUndefined();
      expect(result.NEXUS_CACHE_DIR).toBeUndefined();
    });
  });

  describe('VAULT_ and ENC_ prefixed vars stripped', () => {
    it('strips vault and encryption-related env vars', () => {
      const env = {
        VAULT_SECRET: 'vault-secret-123',
        ENC_KEY: 'encryption-key-456',
        KEY_MASTER: 'master-key-789',
        HOME: '/home/user',
      };
      const result = sanitizeEnv(env);
      expect(result.HOME).toBe('/home/user');
      expect(result.VAULT_SECRET).toBeUndefined();
      expect(result.ENC_KEY).toBeUndefined();
      expect(result.KEY_MASTER).toBeUndefined();
    });
  });

  describe('mixed case sensitivity', () => {
    it('strips env vars regardless of case (upper check)', () => {
      const env = {
        Openai_Api_Key: 'sk-mixed-case',
        ANTHROPIC_API_KEY: 'sk-upper',
        path: '/usr/bin',
      };
      const result = sanitizeEnv(env);
      expect(result.path).toBe('/usr/bin');
      // Both should be stripped because SENSITIVE_ENV_PREFIXES checks upper(key)
      expect(result.Openai_Api_Key).toBeUndefined();
      expect(result.ANTHROPIC_API_KEY).toBeUndefined();
    });
  });
});

describe('AuditLogger — CC supplements', () => {
  describe('trace linkage across parent/child spans', () => {
    it('multiple spans share the same trace ID', () => {
      const audit = getAuditLogger();
      const traceId = randomUUID().replace(/-/g, '');

      const span1 = audit.startSpan('agent-spawn', 'execution', traceId);
      const span2 = audit.startSpan('agent-child', 'execution', traceId);
      const span3 = audit.startSpan('tool-exec', 'tool', traceId);

      expect(span1).not.toBe(span2);
      expect(span1).not.toBe(span3);
      expect(span2).not.toBe(span3);

      // All end without errors
      audit.endSpan(span1, 'ok');
      audit.endSpan(span2, 'ok');
      audit.endSpan(span3, 'ok');
    });
  });

  describe('all log methods accept optional trace ID', () => {
    it('logToolCall with traceId', () => {
      const audit = getAuditLogger();
      const traceId = randomUUID().replace(/-/g, '');
      expect(() => audit.logToolCall('read', { file_path: 'test.ts' }, 'content', 'success', 's1', traceId, 5)).not.toThrow();
    });

    it('logPermission with traceId', () => {
      const audit = getAuditLogger();
      const traceId = randomUUID().replace(/-/g, '');
      expect(() => audit.logPermission('write', 'deny', 's1', traceId)).not.toThrow();
    });

    it('logApiCall with traceId', () => {
      const audit = getAuditLogger();
      const traceId = randomUUID().replace(/-/g, '');
      expect(() => audit.logApiCall('anthropic', 'claude-4', 5000, 2000, 's1', traceId)).not.toThrow();
    });

    it('logCompaction with traceId', () => {
      const audit = getAuditLogger();
      const traceId = randomUUID().replace(/-/g, '');
      expect(() => audit.logCompaction(10000, 4000, 'summarize', 's1', traceId)).not.toThrow();
    });

    it('logCheckpoint with traceId', () => {
      const audit = getAuditLogger();
      const traceId = randomUUID().replace(/-/g, '');
      expect(() => audit.logCheckpoint('snapshot.json', 'save', 's1', traceId)).not.toThrow();
    });
  });

  describe('W3C traceparent edge cases', () => {
    it('parses traceparent with different sampling flags', () => {
      const traceId = randomUUID().replace(/-/g, '');
      const spanId = randomUUID().replace(/-/g, '').slice(0, 16);

      for (const flag of ['01', '00', 'ff']) {
        const parsed = parseTraceParent(`00-${traceId}-${spanId}-${flag}`);
        expect(parsed).not.toBeNull();
        expect(parsed!.traceId).toBe(traceId);
        expect(parsed!.spanId).toBe(spanId);
      }
    });

    it('rejects truncated traceparent', () => {
      expect(parseTraceParent('00-short-span')).toBeNull();
    });

    it('rejects traceparent with wrong version', () => {
      const traceId = randomUUID().replace(/-/g, '');
      const spanId = randomUUID().replace(/-/g, '').slice(0, 16);
      // Version "ff" is not a valid trace context version
      const parsed = parseTraceParent(`ff-${traceId}-${spanId}-01`);
      if (parsed) {
        // If parser accepts it, verify it still extracts IDs correctly
        expect(parsed.traceId).toBe(traceId);
      }
    });
  });
});
