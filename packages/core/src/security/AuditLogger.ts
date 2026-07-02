// AuditLogger — telemetry/audit JSONL to .nexus/logs/audit.jsonl
// Patterned after claw-code crates/telemetry/
import { appendFileSync, readFileSync, mkdirSync, existsSync, readdirSync, unlinkSync, statSync } from 'node:fs';
import { resolve } from 'node:path';

const LOGS_DIR = resolve(process.cwd(), '.nexus', 'logs');
const AUDIT_FILE = resolve(LOGS_DIR, 'audit.jsonl');
const MAX_AGE_DAYS = 30;

function ensureDir(): void {
  if (!existsSync(LOGS_DIR)) mkdirSync(LOGS_DIR, { recursive: true });
}

function rotateIfNeeded(): void {
  try {
    if (!existsSync(AUDIT_FILE)) return;
    const stat = statSync(AUDIT_FILE);
    if (stat.size > 10 * 1024 * 1024) { // 10MB rotation
      const rotated = resolve(LOGS_DIR, `audit-${Date.now()}.jsonl`);
      const { renameSync } = require('node:fs');
      renameSync(AUDIT_FILE, rotated);
    }
  } catch { /* best-effort */ }
}

function cleanupOld(): void {
  try {
    const now = Date.now();
    const maxAge = MAX_AGE_DAYS * 24 * 60 * 60 * 1000;
    for (const file of readdirSync(LOGS_DIR)) {
      if (!file.startsWith('audit')) continue;
      const stat = statSync(resolve(LOGS_DIR, file));
      if (now - stat.mtimeMs > maxAge) {
        unlinkSync(resolve(LOGS_DIR, file));
      }
    }
  } catch { /* best-effort */ }
}

export interface AuditEntry {
  ts: string;
  event: 'tool-call' | 'api-call' | 'session' | 'agent' | 'permission' | 'error' | 'compaction' | 'checkpoint';
  traceId?: string;
  toolName?: string;
  toolArgs?: string;     // redacted
  toolResult?: string;   // truncated
  decision?: string;     // allow/deny/ask-user
  provider?: string;
  model?: string;
  tokens?: number;
  latencyMs?: number;
  sessionId?: string;
  error?: string;
  /** Compaction-specific: token counts before/after, level used. */
  preTokens?: number;
  postTokens?: number;
  level?: string;
  /** Checkpoint-specific: file path, action (save/undo). */
  file?: string;
  action?: string;
}

export interface AuditSpan {
  spanId: string;
  traceId: string;
  parentSpanId?: string;
  name: string;
  kind: 'interaction' | 'llm_request' | 'tool' | 'blocked_on_user' | 'execution' | 'hook';
  startTime: string;
  endTime?: string;
  durationMs?: number;
  attributes: Record<string, string | number | boolean>;
  status: 'ok' | 'error';
}

export class AuditLogger {
  private activeSpans = new Map<string, AuditSpan>();

  log(entry: AuditEntry): void {
    ensureDir();
    rotateIfNeeded();
    try {
      appendFileSync(AUDIT_FILE, JSON.stringify(entry) + '\n', 'utf-8');
    } catch { /* best-effort */ }
    // Cleanup old logs every ~100 writes
    if (Math.random() < 0.01) cleanupOld();
  }

  logToolCall(toolName: string, args: Record<string, unknown>, result: string, decision: string, sessionId?: string, traceId?: string, latencyMs?: number): void {
    this.log({
      ts: new Date().toISOString(), event: 'tool-call', toolName,
      toolArgs: JSON.stringify(args).slice(0, 500),
      toolResult: result.slice(0, 500),
      decision, sessionId, traceId, latencyMs,
    });
  }

  logApiCall(provider: string, model: string, tokens: number, latencyMs: number, sessionId?: string, traceId?: string): void {
    this.log({
      ts: new Date().toISOString(), event: 'api-call', provider, model, tokens, latencyMs, sessionId, traceId,
    });
  }

  logPermission(toolName: string, decision: string, sessionId?: string, traceId?: string): void {
    this.log({
      ts: new Date().toISOString(), event: 'permission', toolName, decision, sessionId, traceId,
    });
  }

  logError(error: string, toolName?: string, sessionId?: string, traceId?: string): void {
    this.log({
      ts: new Date().toISOString(), event: 'error', error, toolName, sessionId, traceId,
    });
  }

  logCompaction(preTokens: number, postTokens: number, level: string, sessionId?: string, traceId?: string): void {
    this.log({
      ts: new Date().toISOString(), event: 'compaction', preTokens, postTokens, level, sessionId, traceId,
    });
  }

  logCheckpoint(file: string, action: 'save' | 'undo', sessionId?: string, traceId?: string): void {
    this.log({
      ts: new Date().toISOString(), event: 'checkpoint', file, action, sessionId, traceId,
    });
  }

  // ── Span methods ──────────────────────────────────────────

  /** Start a new span. Returns the spanId (16-char hex, no hyphens for W3C traceparent). */
  startSpan(
    name: string,
    kind: AuditSpan['kind'],
    traceId: string,
    parentSpanId?: string,
    attributes?: Record<string, string | number | boolean>,
  ): string {
    const spanId = crypto.randomUUID().replace(/-/g, '').slice(0, 16);
    const span: AuditSpan = {
      spanId,
      traceId,
      parentSpanId,
      name,
      kind,
      startTime: new Date().toISOString(),
      attributes: attributes ?? {},
      status: 'ok',
    };
    this.activeSpans.set(spanId, span);
    return spanId;
  }

  /** End a span and write it to the audit log. */
  endSpan(spanId: string, status: AuditSpan['status'] = 'ok', attributes?: Record<string, string | number | boolean>): void {
    const span = this.activeSpans.get(spanId);
    if (!span) return;
    this.activeSpans.delete(spanId);

    const endTime = new Date().toISOString();
    span.endTime = endTime;
    span.status = status;
    span.durationMs = new Date(endTime).getTime() - new Date(span.startTime).getTime();
    if (attributes) {
      Object.assign(span.attributes, attributes);
    }

    // Write span as JSONL with event='span'
    ensureDir();
    rotateIfNeeded();
    try {
      appendFileSync(AUDIT_FILE, JSON.stringify({ event: 'span', ...span }) + '\n', 'utf-8');
    } catch { /* best-effort */ }
    if (Math.random() < 0.01) cleanupOld();
  }

  /** Read all audit entries and spans for a given traceId. */
  getTrace(traceId: string): Array<AuditEntry | AuditSpan> {
    try {
      if (!existsSync(AUDIT_FILE)) return [];
      const content = readFileSync(AUDIT_FILE, 'utf-8');
      const lines = content.trim().split('\n').filter(Boolean);
      const results: Array<AuditEntry | AuditSpan> = [];
      for (const line of lines) {
        try {
          const parsed = JSON.parse(line);
          if (parsed.traceId === traceId) {
            results.push(parsed);
          }
        } catch { /* skip malformed lines */ }
      }
      return results;
    } catch {
      return [];
    }
  }

  /** Return the W3C traceparent header for a span: 00-{traceId}-{spanId}-01 */
  getTraceParent(spanId: string): string | null {
    const span = this.activeSpans.get(spanId);
    if (!span) return null;
    return `00-${span.traceId}-${spanId}-01`;
  }
}

/** Parse a W3C traceparent header. Returns { traceId, spanId } or null. */
export function parseTraceParent(header: string): { traceId: string; spanId: string } | null {
  // Format: 00-{traceId}-{spanId}-{traceFlags}
  const parts = header.split('-');
  if (parts.length !== 4) return null;
  const [version, traceId, spanId] = parts;
  if (version !== '00') return null;
  if (traceId.length !== 32 || spanId.length !== 16) return null;
  // Validate hex characters
  const hexRe = /^[0-9a-f]+$/i;
  if (!hexRe.test(traceId) || !hexRe.test(spanId)) return null;
  return { traceId, spanId };
}

// Module singleton
let instance: AuditLogger | null = null;
export function getAuditLogger(): AuditLogger {
  if (!instance) instance = new AuditLogger();
  return instance;
}
