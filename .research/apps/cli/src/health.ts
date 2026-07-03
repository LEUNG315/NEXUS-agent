// health.ts — Lightweight HTTP health check server for Nexus AI
// Uses only node:http, node:fs, node:os, node:path — no external frameworks.

import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { existsSync, statfsSync } from 'node:fs';
import { resolve } from 'node:path';
import { getMetricsCollector } from '@nexus-ai/core';

// ── Readiness state ──────────────────────────────────────────────

let _ready = false;

/** Mark the server as ready (at least one provider connected). */
export function markReady(): void {
  _ready = true;
}

/** Mark the server as not ready (no providers connected). */
export function markNotReady(): void {
  _ready = false;
}

// ── Helpers ──────────────────────────────────────────────────────

const VAULT_PATH = resolve(process.cwd(), '.nexus', 'vault.json');
const MIN_DISK_BYTES = 100 * 1024 * 1024; // 100 MB

interface HealthCheck {
  name: string;
  passed: boolean;
  detail?: string;
}

function runHealthChecks(): HealthCheck[] {
  const checks: HealthCheck[] = [];

  // Check 1: vault file exists
  const vaultExists = existsSync(VAULT_PATH);
  checks.push({
    name: 'vault',
    passed: vaultExists,
    detail: vaultExists ? 'vault.json present' : `vault.json not found at ${VAULT_PATH}`,
  });

  // Check 2: disk space > 100 MB
  let diskOk = false;
  let diskDetail = '';
  try {
    const stat = statfsSync(process.cwd());
    const freeBytes = stat.bsize * stat.bfree;
    diskOk = freeBytes > MIN_DISK_BYTES;
    const freeMB = Math.round(freeBytes / (1024 * 1024));
    diskDetail = diskOk
      ? `${freeMB} MB free`
      : `only ${freeMB} MB free (threshold: 100 MB)`;
  } catch {
    diskDetail = 'unable to read disk stats';
  }
  checks.push({ name: 'disk_space', passed: diskOk, detail: diskDetail });

  return checks;
}

// ── Server ───────────────────────────────────────────────────────

/**
 * Start a lightweight HTTP health check server.
 *
 * Endpoints:
 *   GET /healthz  — liveness (vault file + disk space)
 *   GET /readyz   — readiness (provider connectivity)
 *   GET /metrics  — Prometheus metrics exposition
 *
 * @param port  Port to listen on. Defaults to NEXUS_HEALTH_PORT env or 9090.
 * @returns     The http.Server instance.
 */
export function startHealthServer(port?: number): Server {
  const resolvedPort =
    port ??
    (process.env.NEXUS_HEALTH_PORT ? parseInt(process.env.NEXUS_HEALTH_PORT, 10) : 9090);

  const server = createServer((req, res) => {
    const { method, url } = req;

    // ── GET /healthz ──
    if (method === 'GET' && url === '/healthz') {
      const checks = runHealthChecks();
      const allPassed = checks.every(c => c.passed);

      const body = allPassed
        ? JSON.stringify({ status: 'ok' })
        : JSON.stringify({
            status: 'degraded',
            checks: Object.fromEntries(
              checks.map(c => [c.name, { passed: c.passed, detail: c.detail }]),
            ),
          });

      res.writeHead(allPassed ? 200 : 503, {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body),
      });
      res.end(body);
      console.log(`[health] GET /healthz → ${allPassed ? 200 : 503}`);
      return;
    }

    // ── GET /readyz ──
    if (method === 'GET' && url === '/readyz') {
      if (_ready) {
        const body = JSON.stringify({ status: 'ready' });
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
        });
        res.end(body);
        console.log('[health] GET /readyz → 200');
      } else {
        const body = JSON.stringify({
          status: 'not_ready',
          reason: 'no provider connections registered',
        });
        res.writeHead(503, {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
        });
        res.end(body);
        console.log('[health] GET /readyz → 503');
      }
      return;
    }

    // ── GET /metrics ──
    if (method === 'GET' && url === '/metrics') {
      const text = getMetricsCollector().getPrometheusMetrics();
      res.writeHead(200, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Content-Length': Buffer.byteLength(text),
      });
      res.end(text);
      console.log('[health] GET /metrics → 200');
      return;
    }

    // ── 404 ──
    const notFound = JSON.stringify({ error: 'not found' });
    res.writeHead(404, {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(notFound),
    });
    res.end(notFound);
    console.log(`[health] ${method} ${url} → 404`);
  });

  server.listen(resolvedPort, () => {
    console.log(`[health] Health server listening on port ${resolvedPort}`);
  });

  return server;
}

/**
 * Gracefully stop the health server.
 * Calls server.close() which stops accepting new connections
 * while allowing existing ones to drain (no forceful close).
 */
export function stopHealthServer(server: Server): void {
  server.close(() => {
    console.log('[health] Health server stopped');
  });
}
