import { describe, it, expect, afterAll } from 'vitest';
import { readFileSync, writeFileSync, unlinkSync, existsSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { execSync } from 'node:child_process';

const TMP_DIR = resolve(process.cwd(), '.nexus', 'tmp');
const TEST_AUDIT = resolve(TMP_DIR, 'test-audit.jsonl');

function writeTestAudit(entries: object[]): void {
  if (!existsSync(TMP_DIR)) mkdirSync(TMP_DIR, { recursive: true });
  const content = entries.map(e => JSON.stringify(e)).join('\n') + '\n';
  writeFileSync(TEST_AUDIT, content, 'utf-8');
}

function cleanup(): void {
  try { if (existsSync(TEST_AUDIT)) unlinkSync(TEST_AUDIT); } catch {}
}

describe('audit-export', () => {
  // Cleanup after all tests
  afterAll(cleanup);

  describe('empty input', () => {
    it('produces empty summary for no entries', () => {
      writeTestAudit([]);
      const result = execSync(
        `npx tsx ${resolve(process.cwd(), 'apps/cli/src/audit-export.ts')} --input ${TEST_AUDIT} --format summary`,
        { encoding: 'utf-8' }
      );
      expect(result).toContain('Total entries');
      expect(result).toContain('0'); // somewhere
      cleanup();
    });
  });

  describe('summary format', () => {
    it('counts by event type correctly', () => {
      writeTestAudit([
        { timestamp: '2026-07-01T10:00:00Z', type: 'tool-call', toolName: 'bash', sessionId: 's1' },
        { timestamp: '2026-07-01T10:01:00Z', type: 'tool-call', toolName: 'read', sessionId: 's1' },
        { timestamp: '2026-07-01T10:02:00Z', type: 'tool-result', toolName: 'bash', sessionId: 's1' },
        { timestamp: '2026-07-01T10:03:00Z', type: 'error', toolName: 'write', error: 'permission denied', sessionId: 's1' },
      ]);
      const result = execSync(
        `npx tsx ${resolve(process.cwd(), 'apps/cli/src/audit-export.ts')} --input ${TEST_AUDIT} --format summary`,
        { encoding: 'utf-8' }
      );
      expect(result).toContain('tool-call: 2');
      expect(result).toContain('tool-result: 1');
      expect(result).toContain('error: 1');
      expect(result).toContain('Errors (1)');
      // Should include session stats
      expect(result).toContain('By Session');
      cleanup();
    });

    it('shows tool statistics with latency', () => {
      writeTestAudit([
        { timestamp: '2026-07-01T10:00:00Z', type: 'tool-call', toolName: 'bash', latencyMs: 150, sessionId: 's1' },
        { timestamp: '2026-07-01T10:01:00Z', type: 'tool-call', toolName: 'bash', latencyMs: 250, sessionId: 's1' },
        { timestamp: '2026-07-01T10:02:00Z', type: 'tool-call', toolName: 'read', latencyMs: 5, sessionId: 's1' },
      ]);
      const result = execSync(
        `npx tsx ${resolve(process.cwd(), 'apps/cli/src/audit-export.ts')} --input ${TEST_AUDIT} --format summary`,
        { encoding: 'utf-8' }
      );
      expect(result).toContain('Tool Statistics');
      expect(result).toContain('bash');
      expect(result).toContain('read');
      expect(result).toContain('200'); // average of 150+250
      cleanup();
    });

    it('handles --since date filter', () => {
      writeTestAudit([
        { timestamp: '2026-06-01T10:00:00Z', type: 'tool-call', toolName: 'old', sessionId: 's1' },
        { timestamp: '2026-07-15T10:00:00Z', type: 'tool-call', toolName: 'new', sessionId: 's1' },
      ]);
      const result = execSync(
        `npx tsx ${resolve(process.cwd(), 'apps/cli/src/audit-export.ts')} --input ${TEST_AUDIT} --format summary --since 2026-07-01`,
        { encoding: 'utf-8' }
      );
      expect(result).toContain('new');
      expect(result).not.toContain('old');
      cleanup();
    });
  });

  describe('json format', () => {
    it('produces structured JSON with schema version', () => {
      writeTestAudit([
        { timestamp: '2026-07-01T10:00:00Z', type: 'tool-call', toolName: 'read', sessionId: 's1' },
      ]);
      const result = execSync(
        `npx tsx ${resolve(process.cwd(), 'apps/cli/src/audit-export.ts')} --input ${TEST_AUDIT} --format json`,
        { encoding: 'utf-8' }
      );
      const parsed = JSON.parse(result);
      expect(parsed.schemaVersion).toBe('1.0');
      expect(parsed.totalEntries).toBe(1);
      expect(parsed.entries).toHaveLength(1);
      expect(parsed.entries[0].toolName).toBe('read');
      cleanup();
    });
  });

  describe('csv format', () => {
    it('produces CSV with headers', () => {
      writeTestAudit([
        { timestamp: '2026-07-01T10:00:00Z', type: 'tool-call', toolName: 'bash', sessionId: 's1' },
      ]);
      const result = execSync(
        `npx tsx ${resolve(process.cwd(), 'apps/cli/src/audit-export.ts')} --input ${TEST_AUDIT} --format csv`,
        { encoding: 'utf-8' }
      );
      expect(result).toContain('timestamp,type');
      expect(result).toContain('tool-call');
      expect(result).toContain('bash');
      cleanup();
    });
  });

  describe('--session filter', () => {
    it('filters entries by session ID', () => {
      writeTestAudit([
        { timestamp: '2026-07-01T10:00:00Z', type: 'tool-call', toolName: 'read', sessionId: 'abc-123' },
        { timestamp: '2026-07-01T10:01:00Z', type: 'tool-call', toolName: 'write', sessionId: 'xyz-456' },
      ]);
      const result = execSync(
        `npx tsx ${resolve(process.cwd(), 'apps/cli/src/audit-export.ts')} --input ${TEST_AUDIT} --format summary --session abc-123`,
        { encoding: 'utf-8' }
      );
      expect(result).toContain('read');
      expect(result).not.toContain('write');
      expect(result).toContain('abc-123');
      cleanup();
    });
  });
});
