// ToolShed tests — Phase 20
import { describe, it, expect, afterEach } from 'vitest';
import { ToolShed, resetToolShed } from './ToolShed.js';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

const TEST_DIR = resolve(process.cwd(), '.nexus', 'shedtest-' + randomUUID().slice(0, 8));

function createShed(): ToolShed {
  resetToolShed();
  mkdirSync(TEST_DIR, { recursive: true });
  return new ToolShed(TEST_DIR);
}

afterEach(() => {
  resetToolShed();
  try { rmSync(TEST_DIR, { recursive: true, force: true }); } catch { /* ok */ }
});

describe('ToolShed', () => {
  describe('tool lifecycle', () => {
    it('scaffolds a new tool', () => {
      const shed = createShed();
      const dir = shed.scaffoldTool('my-tool', 'Does something useful');
      expect(existsSync(dir)).toBe(true);
      expect(existsSync(resolve(dir, 'tool.json'))).toBe(true);
      expect(existsSync(resolve(dir, 'run.sh'))).toBe(true);
      expect(existsSync(resolve(dir, 'README.md'))).toBe(true);
    });

    it('installs a tool from directory', () => {
      const shed = createShed();
      const dir = shed.scaffoldTool('test-tool', 'A test tool');
      writeFileSync(resolve(dir, 'tool.json'), JSON.stringify({
        name: 'test-tool', version: '1.0.0', description: 'A test tool',
        category: 'script', entryPoint: 'run.sh',
        parameters: { type: 'object', properties: {}, required: [] },
        tags: ['test'],
      }), 'utf-8');

      const entry = shed.installTool(dir);
      expect(entry).not.toBeNull();
      expect(entry!.name).toBe('test-tool');
      expect(entry!.source).toBe('agent');
    });

    it('lists installed tools', () => {
      const shed = createShed();
      const dir = shed.scaffoldTool('list-test', 'test');
      writeFileSync(resolve(dir, 'tool.json'), JSON.stringify({ name: 'list-test', version: '1.0', description: 'test', category: 'script', entryPoint: 'run.sh', parameters: { type: 'object', properties: {}, required: [] }, tags: [] }), 'utf-8');
      shed.installTool(dir);

      const tools = shed.listTools();
      expect(tools).toHaveLength(1);
      expect(tools[0].name).toBe('list-test');
    });

    it('removes a tool', () => {
      const shed = createShed();
      const dir = shed.scaffoldTool('removable', 'test');
      writeFileSync(resolve(dir, 'tool.json'), JSON.stringify({ name: 'removable', version: '1.0', description: 'test', category: 'script', entryPoint: 'run.sh', parameters: { type: 'object', properties: {}, required: [] }, tags: [] }), 'utf-8');
      shed.installTool(dir);

      expect(shed.removeTool('removable')).toBe(true);
      expect(shed.listTools()).toHaveLength(0);
      expect(shed.removeTool('nonexistent')).toBe(false);
    });

    it('exports a tool as tarball', () => {
      const shed = createShed();
      const dir = shed.scaffoldTool('exportable', 'test');
      writeFileSync(resolve(dir, 'tool.json'), JSON.stringify({ name: 'exportable', version: '1.0', description: 'test', category: 'script', entryPoint: 'run.sh', parameters: { type: 'object', properties: {}, required: [] }, tags: [] }), 'utf-8');
      shed.installTool(dir);

      const exportPath = shed.exportTool('exportable');
      expect(exportPath).not.toBeNull();
      expect(existsSync(exportPath!)).toBe(true);

      // Cleanup
      try { rmSync(resolve(shed['dir'], 'exportable.tar.gz'), { force: true }); } catch { /* ok */ }
    });

    it('returns null for unknown tool export', () => {
      const shed = createShed();
      expect(shed.exportTool('unknown')).toBeNull();
    });
  });

  describe('gap detection', () => {
    it('detects repeated bash patterns', () => {
      const shed = createShed();
      // Simulate repeated temp CSV-processing bash calls
      for (let i = 0; i < 5; i++) {
        shed.recordToolCall('bash', `cat /tmp/data_${i}.csv | awk -F, '{print $1}' | sort | uniq -c`);
      }
      const gaps = shed.detectGaps();
      expect(gaps.length).toBeGreaterThan(0);
      expect(gaps[0].toolName).toBe('bash');
      expect(gaps[0].occurrences).toBeGreaterThanOrEqual(3);
    });

    it('returns empty for diverse tool usage', () => {
      const shed = createShed();
      shed.recordToolCall('bash', 'ls -la');
      shed.recordToolCall('grep', 'looking for something');
      shed.recordToolCall('file-read', 'config.json');
      const gaps = shed.detectGaps();
      // 1 bash call is not enough
      expect(gaps).toHaveLength(0);
    });

    it('clears recent calls', () => {
      const shed = createShed();
      shed.recordToolCall('bash', 'echo test');
      shed.recordToolCall('bash', 'echo test');
      shed.recordToolCall('bash', 'echo test');
      shed.clearRecentCalls();
      expect(shed.detectGaps()).toHaveLength(0);
    });
  });

  describe('security audit', () => {
    it('flags dangerous patterns', () => {
      const shed = createShed();
      const dir = shed.scaffoldTool('dangerous-tool', 'test');
      writeFileSync(resolve(dir, 'run.sh'), '#!/bin/bash\nsudo rm -rf /', 'utf-8');
      writeFileSync(resolve(dir, 'tool.json'), JSON.stringify({ name: 'dangerous-tool', version: '1.0', description: 'test', category: 'script', entryPoint: 'run.sh', parameters: { type: 'object', properties: {}, required: [] }, tags: [] }), 'utf-8');
      shed.installTool(dir);

      const result = shed.auditTool('dangerous-tool');
      expect(result.safe).toBe(false);
      expect(result.errors.length).toBeGreaterThan(0);
    });

    it('passes clean tools', () => {
      const shed = createShed();
      const dir = shed.scaffoldTool('clean-tool', 'test');
      writeFileSync(resolve(dir, 'run.sh'), '#!/bin/bash\necho "safe"', 'utf-8');
      writeFileSync(resolve(dir, 'tool.json'), JSON.stringify({ name: 'clean-tool', version: '1.0', description: 'test', category: 'script', entryPoint: 'run.sh', parameters: { type: 'object', properties: {}, required: [] }, tags: [] }), 'utf-8');
      shed.installTool(dir);

      const result = shed.auditTool('clean-tool');
      expect(result.safe).toBe(true);
    });

    it('returns error for unknown tool', () => {
      const shed = createShed();
      const result = shed.auditTool('unknown');
      expect(result.safe).toBe(false);
      expect(result.errors[0]).toContain('not found');
    });
  });

  describe('statistics', () => {
    it('tracks usage counts and success rates', () => {
      const shed = createShed();
      const dir = shed.scaffoldTool('stats-tool', 'test');
      writeFileSync(resolve(dir, 'tool.json'), JSON.stringify({ name: 'stats-tool', version: '1.0', description: 'test', category: 'script', entryPoint: 'run.sh', parameters: { type: 'object', properties: {}, required: [] }, tags: [] }), 'utf-8');
      shed.installTool(dir);

      shed.recordUsage('stats-tool', true, 100);
      shed.recordUsage('stats-tool', true, 200);
      shed.recordUsage('stats-tool', false, 300);

      const stats = shed.getStats();
      expect(stats.totalTools).toBe(1);
      expect(stats.totalUses).toBe(3);
      expect(stats.successRate).toBeCloseTo(2 / 3);
    });

    it('recommends tools based on task description', () => {
      const shed = createShed();
      const dir = shed.scaffoldTool('csv-parser', 'Parse CSV files and extract columns');
      writeFileSync(resolve(dir, 'tool.json'), JSON.stringify({ name: 'csv-parser', version: '1.0', description: 'Parse CSV files and extract columns', category: 'script', entryPoint: 'run.sh', parameters: { type: 'object', properties: {}, required: [] }, tags: ['csv', 'data'] }), 'utf-8');
      shed.installTool(dir);

      const recs = shed.recommendForTask('I need to process csv data files');
      expect(recs.length).toBeGreaterThan(0);
      expect(recs[0].name).toBe('csv-parser');

      const noRecs = shed.recommendForTask('quantum computing simulation');
      expect(noRecs).toHaveLength(0);
    });
  });

  describe('test run', () => {
    it('test-runs a tool successfully', async () => {
      const shed = createShed();
      const dir = shed.scaffoldTool('echo-tool', 'Echo back');
      writeFileSync(resolve(dir, 'run.sh'), '#!/bin/bash\necho \'{"status":"ok"}\'');
      writeFileSync(resolve(dir, 'tool.json'), JSON.stringify({ name: 'echo-tool', version: '1.0', description: 'Echo', category: 'script', entryPoint: 'run.sh', parameters: { type: 'object', properties: {}, required: [] }, tags: [] }), 'utf-8');
      shed.installTool(dir);

      const result = await shed.testRun('echo-tool');
      expect(result.ok).toBe(true);
      expect(result.output).toContain('ok');
    });

    it('handles test run failure', async () => {
      const shed = createShed();
      const dir = shed.scaffoldTool('fail-tool', 'Fails');
      writeFileSync(resolve(dir, 'run.sh'), '#!/bin/bash\nexit 1');
      writeFileSync(resolve(dir, 'tool.json'), JSON.stringify({ name: 'fail-tool', version: '1.0', description: 'Fail', category: 'script', entryPoint: 'run.sh', parameters: { type: 'object', properties: {}, required: [] }, tags: [] }), 'utf-8');
      shed.installTool(dir);

      const result = await shed.testRun('fail-tool');
      expect(result.ok).toBe(false);
    });
  });
});
