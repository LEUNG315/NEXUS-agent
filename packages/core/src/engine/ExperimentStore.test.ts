// @ts-nocheck
import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { ExperimentStore } from './ExperimentStore.js';
import Database from 'better-sqlite3';
import { existsSync, unlinkSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

const TEST_DB = resolve(process.cwd(), '.nexus', 'state', 'test-experiments.db');

function cleanup() {
  try { if (existsSync(TEST_DB)) unlinkSync(TEST_DB); } catch {}
}

describe('ExperimentStore', () => {
  let store: ExperimentStore;
  let db: Database.Database;

  beforeEach(() => {
    const dir = resolve(process.cwd(), '.nexus', 'state');
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    // Clean up previous test DB
    try { if (existsSync(TEST_DB)) unlinkSync(TEST_DB); } catch {}
    db = new Database(TEST_DB);
    db.pragma('journal_mode = WAL');
    db.exec(`
      CREATE TABLE IF NOT EXISTS experiments (
        experiment_id TEXT PRIMARY KEY, label TEXT NOT NULL, stage TEXT,
        git_commit TEXT NOT NULL, dirty_state INTEGER NOT NULL DEFAULT 0,
        config_snapshot TEXT NOT NULL DEFAULT '{}', seed INTEGER,
        command TEXT NOT NULL, output_path TEXT, exit_code INTEGER,
        duration_ms INTEGER, peak_memory_mb REAL,
        metrics TEXT NOT NULL DEFAULT '{}', status TEXT NOT NULL DEFAULT 'queued',
        summary TEXT, hypothesis_ids TEXT,
        created_at TEXT NOT NULL, started_at TEXT, completed_at TEXT
      )
    `);
    store = new ExperimentStore(db);
  });

  afterAll(cleanup);

  const makeRecord = () => ({
    label: 'Test experiment',
    stage: 'baseline_reproduction',
    gitCommit: 'abc123',
    dirtyState: false,
    configSnapshot: { param1: 0.01, param2: 64 },
    seed: 42,
    command: 'python train.py --lr 0.01 --batch 64',
    metrics: { accuracy: 0.95, loss: 0.12 },
    status: 'completed' as const,
    durationMs: 120000,
    exitCode: 0,
  });

  describe('insert + get', () => {
    it('inserts and retrieves an experiment', () => {
      const record = store.insert(makeRecord());
      expect(record.experimentId).toBeTruthy();
      expect(record.createdAt).toBeTruthy();
      expect(record.status).toBe('completed');
      expect(record.metrics.accuracy).toBe(0.95);

      const retrieved = store.get(record.experimentId);
      expect(retrieved).not.toBeNull();
      expect(retrieved!.label).toBe('Test experiment');
      expect(retrieved!.configSnapshot.param1).toBe(0.01);
    });

    it('returns null for non-existent experiment', () => {
      expect(store.get('nonexistent')).toBeNull();
    });
  });

  describe('update', () => {
    it('updates status and metrics', () => {
      const record = store.insert({ ...makeRecord(), status: 'running' });
      store.update(record.experimentId, { status: 'completed', durationMs: 5000, exitCode: 0, metrics: { accuracy: 0.97 } });
      const updated = store.get(record.experimentId);
      expect(updated!.status).toBe('completed');
      expect(updated!.durationMs).toBe(5000);
      expect(updated!.metrics.accuracy).toBe(0.97);
    });
  });

  describe('query', () => {
    it('filters by status', () => {
      store.insert({ ...makeRecord(), label: 'Run 1', status: 'completed' });
      store.insert({ ...makeRecord(), label: 'Run 2', status: 'failed' });
      store.insert({ ...makeRecord(), label: 'Run 3', status: 'completed' });

      const completed = store.query({ status: 'completed' });
      expect(completed).toHaveLength(2);
      expect(completed.every(r => r.status === 'completed')).toBe(true);

      const failed = store.query({ status: 'failed' });
      expect(failed).toHaveLength(1);
    });

    it('filters by stage', () => {
      store.insert({ ...makeRecord(), label: 'R1', stage: 'baseline_reproduction' });
      store.insert({ ...makeRecord(), label: 'R2', stage: 'parameter_sweep' });

      expect(store.query({ stage: 'baseline_reproduction' })).toHaveLength(1);
      expect(store.query({ stage: 'parameter_sweep' })).toHaveLength(1);
    });

    it('filters by label pattern', () => {
      store.insert({ ...makeRecord(), label: 'Grid search lr=0.01' });
      store.insert({ ...makeRecord(), label: 'Grid search lr=0.1' });
      store.insert({ ...makeRecord(), label: 'Ablation no-dropout' });

      expect(store.query({ labelLike: 'Grid search' })).toHaveLength(2);
      expect(store.query({ labelLike: 'Ablation' })).toHaveLength(1);
    });

    it('limits results', () => {
      for (let i = 0; i < 10; i++) store.insert({ ...makeRecord(), label: `Run ${i}` });
      expect(store.query({ limit: 3 })).toHaveLength(3);
    });
  });

  describe('countByStatus', () => {
    it('returns correct counts', () => {
      store.insert({ ...makeRecord(), status: 'completed' });
      store.insert({ ...makeRecord(), status: 'completed' });
      store.insert({ ...makeRecord(), status: 'failed' });
      store.insert({ ...makeRecord(), status: 'running' });

      expect(store.countByStatus('completed')).toBe(2);
      expect(store.countByStatus('failed')).toBe(1);
      expect(store.countByStatus('running')).toBe(1);
      expect(store.countByStatus('queued')).toBe(0);
    });
  });

  describe('batch insert', () => {
    it('inserts multiple experiments atomically', () => {
      const results = store.insertBatch([
        { ...makeRecord(), label: 'Batch 1', status: 'queued' },
        { ...makeRecord(), label: 'Batch 2', status: 'queued' },
        { ...makeRecord(), label: 'Batch 3', status: 'queued' },
      ]);
      expect(results).toHaveLength(3);
      expect(results[0].experimentId).toBeTruthy();
      expect(store.query()).toHaveLength(3);
    });
  });

  describe('findMostStable', () => {
    it('finds parameter config with lowest metric variance', () => {
      const configA = { lr: 0.01 };
      const configB = { lr: 0.1 };

      // Config A: 3 runs, low variance
      store.insert({ ...makeRecord(), label: 'A1', configSnapshot: configA, metrics: { accuracy: 0.95 } });
      store.insert({ ...makeRecord(), label: 'A2', configSnapshot: configA, metrics: { accuracy: 0.95 } });
      store.insert({ ...makeRecord(), label: 'A3', configSnapshot: configA, metrics: { accuracy: 0.94 } });

      // Config B: 3 runs, high variance
      store.insert({ ...makeRecord(), label: 'B1', configSnapshot: configB, metrics: { accuracy: 0.70 } });
      store.insert({ ...makeRecord(), label: 'B2', configSnapshot: configB, metrics: { accuracy: 0.90 } });
      store.insert({ ...makeRecord(), label: 'B3', configSnapshot: configB, metrics: { accuracy: 0.50 } });

      const stable = store.findMostStable('accuracy');
      expect(stable.length).toBeGreaterThan(0);
      // Config A should be most stable (lowest variance)
      expect(stable[0].config.lr).toBe(0.01);
    });
  });

  describe('dashboard summary', () => {
    it('returns aggregate statistics', () => {
      store.insert({ ...makeRecord(), stage: 'baseline_reproduction', status: 'completed' });
      store.insert({ ...makeRecord(), stage: 'parameter_sweep', status: 'running' });
      store.insert({ ...makeRecord(), stage: 'analysis', status: 'completed' });

      const summary = store.getDashboardSummary();
      expect(summary.total).toBe(3);
      expect(summary.byStatus['completed']).toBe(2);
      expect(summary.byStatus['running']).toBe(1);
      expect(summary.byStage['baseline_reproduction']).toBe(1);
      expect(summary.runningCount).toBe(1);
      expect(summary.recent).toHaveLength(3);
    });
  });
});
