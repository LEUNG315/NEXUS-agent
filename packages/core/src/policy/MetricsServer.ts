// PrometheusMetricsServer — embedded HTTP server exposing /metrics and /health
// Phase 14.1: Lightweight HTTP server with Prometheus exposition format,
// JSON metrics summary, and a /health liveness endpoint.
// Used by the CLI (optional) and the desktop app (always on).

import { createServer, type Server, type IncomingMessage, type ServerResponse } from 'node:http';
import { getMetricsCollector } from '../policy/MetricsCollector.js';

export interface MetricsServerConfig {
  port?: number;
  host?: string;
}

export class PrometheusMetricsServer {
  private server: Server | null = null;
  private port: number;
  private host: string;

  constructor(config?: MetricsServerConfig) {
    this.port = config?.port ?? 29613;
    this.host = config?.host ?? '127.0.0.1';
  }

  /** Start the metrics HTTP server. */
  start(): Promise<{ port: number; url: string }> {
    return new Promise((resolve, reject) => {
      this.server = createServer((req: IncomingMessage, res: ServerResponse) => {
        this.handleRequest(req, res);
      });

      this.server.on('error', reject);

      this.server.listen(this.port, this.host, () => {
        resolve({ port: this.port, url: `http://${this.host}:${this.port}/metrics` });
      });
    });
  }

  /** Stop the metrics server. */
  async stop(): Promise<void> {
    return new Promise((resolve) => {
      if (!this.server) { resolve(); return; }
      this.server.close(() => resolve());
      this.server = null;
    });
  }

  /** Get the port the server is listening on. */
  get portActual(): number | null {
    if (!this.server) return null;
    const addr = this.server.address();
    if (addr && typeof addr === 'object') return addr.port;
    return null;
  }

  // ── Request routing ───────────────────────────────────────

  private handleRequest(req: IncomingMessage, res: ServerResponse): void {
    const url = req.url ?? '/';

    if (url === '/metrics' || url === '/metrics/') {
      this.servePrometheus(res);
    } else if (url === '/metrics/json' || url === '/metrics/json/') {
      this.serveJsonMetrics(res);
    } else if (url === '/health' || url === '/healthz' || url === '/health/') {
      this.serveHealth(res);
    } else if (url === '/readyz') {
      this.serveReadiness(res);
    } else if (url === '/') {
      this.serveIndex(res);
    } else {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not Found');
    }
  }

  // ── Response handlers ─────────────────────────────────────

  private servePrometheus(res: ServerResponse): void {
    const body = getMetricsCollector().getPrometheusMetrics() + '\n';
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(body);
  }

  private serveJsonMetrics(res: ServerResponse): void {
    const m = getMetricsCollector().getMetrics();
    const body = JSON.stringify(m, null, 2) + '\n';
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(body);
  }

  private serveHealth(res: ServerResponse): void {
    const body = JSON.stringify({
      status: 'ok',
      uptime: process.uptime(),
      pid: process.pid,
      timestamp: new Date().toISOString(),
    }) + '\n';
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(body);
  }

  private serveReadiness(res: ServerResponse): void {
    const checks: Record<string, { ok: boolean; detail?: string }> = {};

    // Check Docker availability
    try {
      const { execSync } = require('node:child_process');
      execSync('docker info --format "{{.ServerVersion}}" 2>/dev/null', { timeout: 5000 });
      checks.docker = { ok: true };
    } catch {
      checks.docker = { ok: false, detail: 'Docker not available or not running' };
    }

    // Check disk space on working directory
    try {
      const { execSync } = require('node:child_process');
      const out = execSync('df -k . 2>/dev/null | tail -1', { encoding: 'utf-8', timeout: 3000 }).trim();
      const parts = out.split(/\s+/);
      const availKb = parseInt(parts[3], 10);
      checks.disk = availKb > 102400 // >100MB free
        ? { ok: true, detail: `${Math.round(availKb / 1024)}MB available` }
        : { ok: false, detail: `Low disk: ${Math.round(availKb / 1024)}MB available` };
    } catch {
      checks.disk = { ok: true, detail: 'Could not check' };
    }

    // Check git repo
    try {
      const { execSync } = require('node:child_process');
      execSync('git rev-parse --git-dir 2>/dev/null', { encoding: 'utf-8', timeout: 3000 });
      checks.git = { ok: true };
    } catch {
      checks.git = { ok: false, detail: 'Not a git repository' };
    }

    const allOk = Object.values(checks).every(c => c.ok);

    const body = JSON.stringify({
      status: allOk ? 'ready' : 'not_ready',
      timestamp: new Date().toISOString(),
      uptime: process.uptime(),
      checks,
    }) + '\n';

    res.writeHead(allOk ? 200 : 503, { 'Content-Type': 'application/json' });
    res.end(body);
  }

  private serveIndex(res: ServerResponse): void {
    const body = `<html><body style="font-family:monospace;background:#1a1a2e;color:#e0e0e0;padding:24px">
<h1>Nexus Metrics Server</h1>
<p>Endpoints:</p>
<ul>
  <li><a href="/metrics">/metrics</a> — Prometheus exposition format</li>
  <li><a href="/metrics/json">/metrics/json</a> — JSON format</li>
  <li><a href="/health">/health</a> — Liveness check</li>
  <li><a href="/readyz">/readyz</a> — Readiness check (dependencies)</li>
</ul>
<p>Uptime: ${Math.round(process.uptime())}s | PID: ${process.pid}</p>
</body></html>`;
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(body);
  }
}
