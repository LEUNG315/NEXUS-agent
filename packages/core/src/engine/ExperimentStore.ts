// ExperimentStore — SQLite-backed experiment ledger for scientific computing
// Stores: experiment metadata, git state, config snapshots, metrics, status tracking
// Supports SQL queries for cross-experiment comparison ("which param combo is most stable?")

import Database from 'better-sqlite3';
import { resolve } from 'node:path';
import { existsSync, mkdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

export interface ExperimentRecord {
  experimentId: string;
  /** Human-readable label */
  label: string;
  /** Research stage this experiment belongs to */
  stage?: string;
  /** Git commit hash at experiment time */
  gitCommit: string;
  /** Whether the working tree had uncommitted changes */
  dirtyState: boolean;
  /** JSON snapshot of config/parameters */
  configSnapshot: Record<string, unknown>;
  /** Random seed used */
  seed?: number;
  /** Full command line executed */
  command: string;
  /** Path to stdout/stderr output */
  outputPath?: string;
  /** Process exit code */
  exitCode?: number;
  /** Wall clock duration in milliseconds */
  durationMs?: number;
  /** Peak memory in MB */
  peakMemoryMb?: number;
  /** Arbitrary metrics as JSON (accuracy, loss, F1, convergence rate, etc.) */
  metrics: Record<string, number>;
  /** Status: queued, running, completed, failed, timeout */
  status: 'queued' | 'running' | 'completed' | 'failed' | 'timeout';
  /** AI-generated summary of results */
  summary?: string;
  /** Hypothesis IDs this experiment tests */
  hypothesisIds?: string[];
  /** Timestamps */
  createdAt: string;
  startedAt?: string;
  completedAt?: string;
}

export interface ExperimentQuery {
  stage?: string;
  status?: string;
  hypothesisId?: string;
  labelLike?: string;
  limit?: number;
  offset?: number;
  orderBy?: string;
}

const DB_PATH = resolve(process.cwd(), '.nexus', 'state', 'experiments.db');

function getDb(): Database.Database {
  const dir = resolve(process.cwd(), '.nexus', 'state');
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  const db = new Database(DB_PATH);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  ensureSchema(db);
  return db;
}

function ensureSchema(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS experiments (
      experiment_id TEXT PRIMARY KEY,
      label TEXT NOT NULL,
      stage TEXT,
      git_commit TEXT NOT NULL,
      dirty_state INTEGER NOT NULL DEFAULT 0,
      config_snapshot TEXT NOT NULL DEFAULT '{}',
      seed INTEGER,
      command TEXT NOT NULL,
      output_path TEXT,
      exit_code INTEGER,
      duration_ms INTEGER,
      peak_memory_mb REAL,
      metrics TEXT NOT NULL DEFAULT '{}',
      status TEXT NOT NULL DEFAULT 'queued',
      summary TEXT,
      hypothesis_ids TEXT,
      created_at TEXT NOT NULL,
      started_at TEXT,
      completed_at TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_experiments_status ON experiments(status);
    CREATE INDEX IF NOT EXISTS idx_experiments_stage ON experiments(stage);
    CREATE INDEX IF NOT EXISTS idx_experiments_created ON experiments(created_at);
  `);
}

export class ExperimentStore {
  private db: Database.Database;

  constructor(db?: Database.Database) {
    this.db = db ?? getDb();
  }

  /** Insert a new experiment record. */
  insert(record: Omit<ExperimentRecord, 'experimentId' | 'createdAt'>): ExperimentRecord {
    const experimentId = randomUUID();
    const createdAt = new Date().toISOString();

    const stmt = this.db.prepare(`
      INSERT INTO experiments (experiment_id, label, stage, git_commit, dirty_state,
        config_snapshot, seed, command, output_path, exit_code, duration_ms, peak_memory_mb,
        metrics, status, summary, hypothesis_ids, created_at, started_at, completed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    stmt.run(
      experimentId, record.label, record.stage ?? null, record.gitCommit,
      record.dirtyState ? 1 : 0, JSON.stringify(record.configSnapshot),
      record.seed ?? null, record.command, record.outputPath ?? null,
      record.exitCode ?? null, record.durationMs ?? null, record.peakMemoryMb ?? null,
      JSON.stringify(record.metrics), record.status, record.summary ?? null,
      record.hypothesisIds ? JSON.stringify(record.hypothesisIds) : null,
      createdAt, record.startedAt ?? null, record.completedAt ?? null,
    );

    return { experimentId, ...record, createdAt };
  }

  /** Update an experiment's status, metrics, and results. */
  update(experimentId: string, updates: Partial<Pick<ExperimentRecord, 'status' | 'exitCode' | 'durationMs' | 'peakMemoryMb' | 'metrics' | 'summary' | 'outputPath' | 'startedAt' | 'completedAt'>>): boolean {
    const sets: string[] = [];
    const params: unknown[] = [];

    if (updates.status !== undefined) { sets.push('status = ?'); params.push(updates.status); }
    if (updates.exitCode !== undefined) { sets.push('exit_code = ?'); params.push(updates.exitCode); }
    if (updates.durationMs !== undefined) { sets.push('duration_ms = ?'); params.push(updates.durationMs); }
    if (updates.peakMemoryMb !== undefined) { sets.push('peak_memory_mb = ?'); params.push(updates.peakMemoryMb); }
    if (updates.metrics !== undefined) { sets.push('metrics = ?'); params.push(JSON.stringify(updates.metrics)); }
    if (updates.summary !== undefined) { sets.push('summary = ?'); params.push(updates.summary); }
    if (updates.outputPath !== undefined) { sets.push('output_path = ?'); params.push(updates.outputPath); }
    if (updates.startedAt !== undefined) { sets.push('started_at = ?'); params.push(updates.startedAt); }
    if (updates.completedAt !== undefined) { sets.push('completed_at = ?'); params.push(updates.completedAt); }

    if (sets.length === 0) return false;

    params.push(experimentId);
    const result = this.db.prepare(`UPDATE experiments SET ${sets.join(', ')} WHERE experiment_id = ?`).run(...params);
    return result.changes > 0;
  }

  /** Get a single experiment by ID. */
  get(experimentId: string): ExperimentRecord | null {
    const row = this.db.prepare('SELECT * FROM experiments WHERE experiment_id = ?').get(experimentId) as Record<string, unknown> | undefined;
    return row ? this.rowToRecord(row) : null;
  }

  /** Query experiments with filters. */
  query(filters: ExperimentQuery = {}): ExperimentRecord[] {
    const conditions: string[] = [];
    const params: unknown[] = [];

    if (filters.stage) { conditions.push('stage = ?'); params.push(filters.stage); }
    if (filters.status) { conditions.push('status = ?'); params.push(filters.status); }
    if (filters.labelLike) { conditions.push('label LIKE ?'); params.push(`%${filters.labelLike}%`); }
    if (filters.hypothesisId) {
      conditions.push("hypothesis_ids LIKE ?");
      params.push(`%"${filters.hypothesisId}"%`);
    }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const order = filters.orderBy ?? 'created_at DESC';
    const limit = filters.limit ?? 50;
    const offset = filters.offset ?? 0;

    const rows = this.db.prepare(
      `SELECT * FROM experiments ${where} ORDER BY ${order} LIMIT ? OFFSET ?`
    ).all(...params, limit, offset) as Record<string, unknown>[];

    return rows.map(r => this.rowToRecord(r));
  }

  /** Count experiments by status. */
  countByStatus(status: string): number {
    const row = this.db.prepare('SELECT COUNT(*) as cnt FROM experiments WHERE status = ?').get(status) as { cnt: number } | undefined;
    return row?.cnt ?? 0;
  }

  /** Count experiments by stage. */
  countByStage(stage: string): number {
    const row = this.db.prepare('SELECT COUNT(*) as cnt FROM experiments WHERE stage = ?').get(stage) as { cnt: number } | undefined;
    return row?.cnt ?? 0;
  }

  /** Get the most stable parameter combination based on metric variance. */
  findMostStable(metricKey: string, stage?: string): Array<{ config: Record<string, unknown>; variance: number; count: number }> {
    const conditions: string[] = ["status = 'completed'"];
    const params: unknown[] = [];
    if (stage) { conditions.push('stage = ?'); params.push(stage); }
    const where = `WHERE ${conditions.join(' AND ')}`;

    const rows = this.db.prepare(
      `SELECT config_snapshot, metrics FROM experiments ${where}`
    ).all(...params) as Array<{ config_snapshot: string; metrics: string }>;

    // Group by config and compute variance in JS (SQLite lacks statistical aggregates)
    const groups = new Map<string, { config: Record<string, unknown>; values: number[] }>();
    for (const row of rows) {
      const config = JSON.parse(row.config_snapshot) as Record<string, unknown>;
      const metrics = JSON.parse(row.metrics) as Record<string, number>;
      if (metrics[metricKey] === undefined) continue;
      const key = JSON.stringify(config);
      if (!groups.has(key)) groups.set(key, { config, values: [] });
      groups.get(key)!.values.push(metrics[metricKey]);
    }

    const results: Array<{ config: Record<string, unknown>; variance: number; count: number }> = [];
    for (const [, g] of groups) {
      if (g.values.length < 2) continue;
      const mean = g.values.reduce((a, b) => a + b, 0) / g.values.length;
      const variance = g.values.reduce((s, v) => s + (v - mean) ** 2, 0) / g.values.length;
      results.push({ config: g.config, variance, count: g.values.length });
    }

    return results.sort((a, b) => a.variance - b.variance);
  }

  /** Batch insert experiments (for parameter sweeps). Uses a transaction for atomicity. */
  insertBatch(records: Array<Omit<ExperimentRecord, 'experimentId' | 'createdAt'>>): ExperimentRecord[] {
    const insertStmt = this.db.prepare(`
      INSERT INTO experiments (experiment_id, label, stage, git_commit, dirty_state,
        config_snapshot, seed, command, output_path, exit_code, duration_ms, peak_memory_mb,
        metrics, status, summary, hypothesis_ids, created_at, started_at, completed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const results: ExperimentRecord[] = [];
    const createdAt = new Date().toISOString();

    const transaction = this.db.transaction(() => {
      for (const record of records) {
        const experimentId = randomUUID();
        insertStmt.run(
          experimentId, record.label, record.stage ?? null, record.gitCommit,
          record.dirtyState ? 1 : 0, JSON.stringify(record.configSnapshot),
          record.seed ?? null, record.command, record.outputPath ?? null,
          record.exitCode ?? null, record.durationMs ?? null, record.peakMemoryMb ?? null,
          JSON.stringify(record.metrics), record.status, record.summary ?? null,
          record.hypothesisIds ? JSON.stringify(record.hypothesisIds) : null,
          createdAt, record.startedAt ?? null, record.completedAt ?? null,
        );
        results.push({ experimentId, ...record, createdAt });
      }
    });

    transaction();
    return results;
  }

  /** Record a stage transition in the experiment ledger for audit trail. */
  recordStageTransition(fromStage: string | undefined, toStage: string, reason?: string): void {
    this.db.prepare(`
      INSERT INTO experiments (experiment_id, label, stage, git_commit, dirty_state,
        config_snapshot, command, metrics, status, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      randomUUID(),
      `Stage transition: ${fromStage ?? 'start'} → ${toStage}`,
      toStage,
      'N/A', 0, '{}',
      reason ?? 'Stage transition',
      '{}',
      'completed',
      new Date().toISOString(),
    );
  }

  /** Get a summary of all experiments for the dashboard. */
  getDashboardSummary(): {
    total: number;
    byStatus: Record<string, number>;
    byStage: Record<string, number>;
    recent: ExperimentRecord[];
    runningCount: number;
  } {
    const total = (this.db.prepare('SELECT COUNT(*) as cnt FROM experiments').get() as { cnt: number }).cnt;
    const byStatus: Record<string, number> = {};
    const byStage: Record<string, number> = {};

    const statusRows = this.db.prepare('SELECT status, COUNT(*) as cnt FROM experiments GROUP BY status').all() as Array<{ status: string; cnt: number }>;
    for (const r of statusRows) byStatus[r.status] = r.cnt;

    const stageRows = this.db.prepare('SELECT stage, COUNT(*) as cnt FROM experiments GROUP BY stage').all() as Array<{ stage: string | null; cnt: number }>;
    for (const r of stageRows) if (r.stage) byStage[r.stage] = r.cnt;

    const recent = this.query({ limit: 10, orderBy: 'created_at DESC' });
    const runningCount = this.countByStatus('running');

    return { total, byStatus, byStage, recent, runningCount };
  }

  /** Close the database connection. */
  close(): void {
    this.db.close();
  }

  // ═══════════════════════════════════════════════════════════
  // R5: Cross-experiment regression + comparison
  // ═══════════════════════════════════════════════════════════

  /** Compare experiments across two metrics for correlation analysis.
   *  Returns linear regression: slope, intercept, R² (coefficient of determination). */
  compareExperiments(metricX: string, metricY: string, stage?: string): {
    points: Array<{ experimentId: string; label: string; x: number; y: number }>;
    regression: { slope: number; intercept: number; rSquared: number; correlation: number; n: number };
    interpretation: string;
  } {
    const completed = this.query({ status: 'completed', stage, limit: 500 });
    const points: Array<{ experimentId: string; label: string; x: number; y: number }> = [];

    for (const exp of completed) {
      const x = exp.metrics[metricX];
      const y = exp.metrics[metricY];
      if (typeof x === 'number' && typeof y === 'number' && isFinite(x) && isFinite(y)) {
        points.push({ experimentId: exp.experimentId, label: exp.label, x, y });
      }
    }

    const n = points.length;
    if (n < 3) {
      return {
        points,
        regression: { slope: 0, intercept: 0, rSquared: 0, correlation: 0, n },
        interpretation: `Insufficient data: need ≥3 experiments with both "${metricX}" and "${metricY}" metrics, found ${n}.`,
      };
    }

    // Linear regression: y = slope * x + intercept
    const sumX = points.reduce((s, p) => s + p.x, 0);
    const sumY = points.reduce((s, p) => s + p.y, 0);
    const sumXY = points.reduce((s, p) => s + p.x * p.y, 0);
    const sumX2 = points.reduce((s, p) => s + p.x * p.x, 0);
    const sumY2 = points.reduce((s, p) => s + p.y * p.y, 0);
    const meanX = sumX / n;
    const meanY = sumY / n;

    const slope = (n * sumXY - sumX * sumY) / (n * sumX2 - sumX * sumX);
    const intercept = (sumY - slope * sumX) / n;

    // R² = 1 - SSres / SStot
    const ssRes = points.reduce((s, p) => s + Math.pow(p.y - (slope * p.x + intercept), 2), 0);
    const ssTot = points.reduce((s, p) => s + Math.pow(p.y - meanY, 2), 0);
    const rSquared = ssTot > 0 ? 1 - ssRes / ssTot : 0;

    // Pearson correlation coefficient
    const num = n * sumXY - sumX * sumY;
    const den = Math.sqrt((n * sumX2 - sumX * sumX) * (n * sumY2 - sumY * sumY));
    const correlation = den > 0 ? num / den : 0;

    let interpretation: string;
    const absR = Math.abs(correlation);
    if (absR >= 0.8) interpretation = `Strong ${correlation > 0 ? 'positive' : 'negative'} correlation between "${metricX}" and "${metricY}" (r=${correlation.toFixed(3)}, R²=${rSquared.toFixed(3)}). ${metricX} explains ${(rSquared * 100).toFixed(1)}% of variance in ${metricY}.`;
    else if (absR >= 0.5) interpretation = `Moderate ${correlation > 0 ? 'positive' : 'negative'} correlation (r=${correlation.toFixed(3)}). Relationship is present but noisy.`;
    else if (absR >= 0.3) interpretation = `Weak correlation (r=${correlation.toFixed(3)}). ${metricX} and ${metricY} are loosely related — other factors likely dominate.`;
    else interpretation = `No significant correlation (r=${correlation.toFixed(3)}). "${metricX}" and "${metricY}" appear independent.`;

    return { points, regression: { slope, intercept, rSquared, correlation, n }, interpretation };
  }

  /** Rank experiments by metric stability (lowest variance of a key metric across runs). */
  rankByStability(metricKey: string, groupBy?: 'stage' | 'batch'): Array<{
    group: string;
    count: number;
    mean: number;
    stddev: number;
    cv: number; // coefficient of variation = stddev/mean
  }> {
    const completed = this.query({ status: 'completed', limit: 500 });
    const groups = new Map<string, number[]>();

    for (const exp of completed) {
      const val = exp.metrics[metricKey];
      if (typeof val !== 'number' || !isFinite(val)) continue;
      const group = groupBy === 'stage' ? (exp.stage ?? 'unknown') :
                    groupBy === 'batch' ? exp.createdAt.slice(0, 10) : 'all';
      if (!groups.has(group)) groups.set(group, []);
      groups.get(group)!.push(val);
    }

    const results: Array<{ group: string; count: number; mean: number; stddev: number; cv: number }> = [];
    for (const [group, values] of groups) {
      if (values.length < 2) continue;
      const n = values.length;
      const mean = values.reduce((s, v) => s + v, 0) / n;
      const variance = values.reduce((s, v) => s + Math.pow(v - mean, 2), 0) / (n - 1);
      const stddev = Math.sqrt(variance);
      const cv = mean !== 0 ? stddev / Math.abs(mean) : 0;
      results.push({ group, count: n, mean, stddev, cv });
    }

    return results.sort((a, b) => a.cv - b.cv); // lowest CV = most stable
  }

  private rowToRecord(row: Record<string, unknown>): ExperimentRecord {
    return {
      experimentId: row.experiment_id as string,
      label: row.label as string,
      stage: row.stage as string | undefined,
      gitCommit: row.git_commit as string,
      dirtyState: (row.dirty_state as number) === 1,
      configSnapshot: JSON.parse(row.config_snapshot as string),
      seed: row.seed as number | undefined,
      command: row.command as string,
      outputPath: row.output_path as string | undefined,
      exitCode: row.exit_code as number | undefined,
      durationMs: row.duration_ms as number | undefined,
      peakMemoryMb: row.peak_memory_mb as number | undefined,
      metrics: JSON.parse(row.metrics as string),
      status: row.status as ExperimentRecord['status'],
      summary: row.summary as string | undefined,
      hypothesisIds: row.hypothesis_ids ? JSON.parse(row.hypothesis_ids as string) : undefined,
      createdAt: row.created_at as string,
      startedAt: row.started_at as string | undefined,
      completedAt: row.completed_at as string | undefined,
    };
  }
}

// Singleton
let _store: ExperimentStore | null = null;
export function getExperimentStore(): ExperimentStore {
  if (!_store) _store = new ExperimentStore();
  return _store;
}
