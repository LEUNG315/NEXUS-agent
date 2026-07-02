#!/usr/bin/env node
// Nexus AI — Audit log export utility
// Usage: nexus-audit-export [--format json|csv|summary] [--since 2026-07-01] [--session <id>] [--output report.json]
// Reads .nexus/logs/audit.jsonl and produces structured reports.

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';

interface AuditEntry {
  timestamp: string;
  traceId?: string;
  type: string;
  level?: string;
  toolName?: string;
  action?: string;
  latencyMs?: number;
  error?: string;
  sessionId?: string;
  providerId?: string;
}

const DEFAULT_AUDIT_PATH = resolve(process.cwd(), '.nexus', 'logs', 'audit.jsonl');

function parseArgs2() {
  const { values } = parseArgs({
    options: {
      format: { type: 'string', default: 'summary' },
      since: { type: 'string', default: '' },
      session: { type: 'string', default: '' },
      output: { type: 'string', default: '' },
      input: { type: 'string', default: DEFAULT_AUDIT_PATH },
    },
    strict: false,
  });
  return values;
}

function loadAuditLog(path: string): AuditEntry[] {
  if (!existsSync(path)) return [];
  const content = readFileSync(path, 'utf-8');
  return content.split('\n').filter(Boolean).map(line => {
    try { return JSON.parse(line) as AuditEntry; } catch { return null; }
  }).filter(Boolean) as AuditEntry[];
}

function filterByDate(entries: AuditEntry[], since: string): AuditEntry[] {
  if (!since) return entries;
  const cutoff = new Date(since).getTime();
  return entries.filter(e => new Date(e.timestamp).getTime() >= cutoff);
}

function filterBySession(entries: AuditEntry[], sessionId: string): AuditEntry[] {
  if (!sessionId) return entries;
  return entries.filter(e => e.sessionId === sessionId || (e.sessionId && e.sessionId.startsWith(sessionId)));
}

function formatJSON(entries: AuditEntry[]): string {
  // Structured export with schema version for tool consumption
  return JSON.stringify({
    schemaVersion: '1.0',
    exportedAt: new Date().toISOString(),
    totalEntries: entries.length,
    entries,
  }, null, 2);
}

function formatCSV(entries: AuditEntry[]): string {
  if (entries.length === 0) return '';
  const headers = ['timestamp', 'type', 'level', 'toolName', 'action', 'latencyMs', 'error', 'sessionId', 'traceId'];
  const lines = [headers.join(',')];
  for (const entry of entries) {
    lines.push(headers.map(h => {
      const val = (entry as unknown as Record<string, unknown>)[h];
      if (val === undefined || val === null) return '';
      const s = String(val);
      return s.includes(',') ? `"${s.replace(/"/g, '""')}"` : s;
    }).join(','));
  }
  return lines.join('\n');
}

function formatSummary(entries: AuditEntry[]): string {
  const total = entries.length;
  const byType: Record<string, number> = {};
  const byLevel: Record<string, number> = {};
  const errors: AuditEntry[] = [];
  const toolStats: Record<string, { calls: number; errors: number; totalLatency: number }> = {};
  const sessionStats: Record<string, { entries: number; errors: number; firstTs: string; lastTs: string }> = {};
  let totalLatency = 0;
  let latencyCount = 0;

  for (const e of entries) {
    byType[e.type] = (byType[e.type] ?? 0) + 1;
    if (e.level) byLevel[e.level] = (byLevel[e.level] ?? 0) + 1;
    if (e.type === 'error' || e.level === 'error') errors.push(e);
    if (e.toolName) {
      if (!toolStats[e.toolName]) toolStats[e.toolName] = { calls: 0, errors: 0, totalLatency: 0 };
      toolStats[e.toolName].calls++;
      if (e.error) toolStats[e.toolName].errors++;
      if (e.latencyMs) { toolStats[e.toolName].totalLatency += e.latencyMs; totalLatency += e.latencyMs; latencyCount++; }
    }
    if (e.sessionId) {
      if (!sessionStats[e.sessionId]) sessionStats[e.sessionId] = { entries: 0, errors: 0, firstTs: e.timestamp, lastTs: e.timestamp };
      sessionStats[e.sessionId].entries++;
      if (e.type === 'error' || e.level === 'error') sessionStats[e.sessionId].errors++;
      if (e.timestamp < sessionStats[e.sessionId].firstTs) sessionStats[e.sessionId].firstTs = e.timestamp;
      if (e.timestamp > sessionStats[e.sessionId].lastTs) sessionStats[e.sessionId].lastTs = e.timestamp;
    }
  }

  const uniqueSessions = Object.keys(sessionStats).length;
  const uniqueTraces = new Set(entries.map(e => e.traceId).filter(Boolean)).size;

  const lines: string[] = [
    '# Nexus Audit Report',
    '',
    `**Generated**: ${new Date().toISOString()}`,
    `**Total entries**: ${total}`,
    `**Unique sessions**: ${uniqueSessions}`,
    `**Unique traces**: ${uniqueTraces}`,
    '',
    '## By Event Type',
    ...Object.entries(byType).sort((a, b) => b[1] - a[1]).map(([k, v]) => `- ${k}: ${v}`),
    '',
    '## By Level',
    ...Object.entries(byLevel).sort((a, b) => b[1] - a[1]).map(([k, v]) => `- ${k}: ${v}`),
    '',
    `## Errors (${errors.length})`,
    ...errors.slice(0, 20).map(e => `- [${e.timestamp}] ${e.type}${e.toolName ? ' (' + e.toolName + ')' : ''}: ${e.error ?? 'no message'}`),
    errors.length > 20 ? `- ... and ${errors.length - 20} more` : '',
    '',
    '## By Session',
    '| Session ID | Entries | Errors | First | Last |',
    '|------------|---------|--------|-------|------|',
    ...Object.entries(sessionStats).sort((a, b) => b[1].entries - a[1].entries).slice(0, 20).map(([sid, s]) =>
      `| ${sid.slice(0, 8)} | ${s.entries} | ${s.errors} | ${s.firstTs.slice(0, 19)} | ${s.lastTs.slice(0, 19)} |`
    ),
    '',
    '## Tool Statistics',
    '| Tool | Calls | Errors | Avg Latency (ms) |',
    '|------|-------|--------|------------------|',
    ...Object.entries(toolStats).sort((a, b) => b[1].calls - a[1].calls).map(([name, s]) =>
      `| ${name} | ${s.calls} | ${s.errors} | ${s.calls > 0 ? Math.round(s.totalLatency / s.calls) : 0} |`
    ),
    '',
    `**Average overall latency**: ${latencyCount > 0 ? Math.round(totalLatency / latencyCount) : 0}ms`,
  ];

  return lines.join('\n');
}

function main(): void {
  const opts = parseArgs2();
  const entries = loadAuditLog(opts.input as string);
  let filtered = filterByDate(entries, opts.since as string);
  filtered = filterBySession(filtered, opts.session as string);

  let output: string;
  switch (opts.format) {
    case 'json': output = formatJSON(filtered); break;
    case 'csv': output = formatCSV(filtered); break;
    case 'summary': default: output = formatSummary(filtered); break;
  }

  if (opts.output) {
    writeFileSync(opts.output as string, output, 'utf-8');
    console.log(`Written to ${opts.output} (${filtered.length} entries)`);
  } else {
    console.log(output);
  }
}

main();
