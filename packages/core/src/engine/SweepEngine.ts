// @ts-nocheck
// SweepEngine — parameter sweep batch execution
// Runs N-dimensional parameter grids as parallel experiment runs.
// Each run gets independent seed, audit trace, and result recording.

import { randomUUID } from 'node:crypto';
import { getExperimentStore } from '../engine/ExperimentStore.js';
import { getAuditLogger } from '../security/AuditLogger.js';
import { getMetricsCollector } from '../policy/MetricsCollector.js';

export interface SweepParam {
  name: string;
  values: Array<string | number>;
}

export interface SweepConfig {
  params: SweepParam[];
  /** Shell command template. Use {param_name} as placeholder, e.g. "python train.py --lr {learning_rate}" */
  commandTemplate: string;
  /** Max parallel runs (default: 4). */
  concurrency?: number;
  /** Timeout per run in ms (default: 600000 = 10min). */
  timeoutPerRun?: number;
  /** Tag for grouping results (e.g. experiment name). */
  tag?: string;
  /** Whether to lock seeds for reproducibility. */
  reproducible?: boolean;
}

export interface SweepRun {
  id: string;
  params: Record<string, string | number>;
  command: string;
  status: 'pending' | 'running' | 'completed' | 'failed' | 'timed_out';
  result?: string;
  error?: string;
  durationMs?: number;
  startTime?: string;
  endTime?: string;
  seed: number;
  traceId: string;
}

export interface SweepResult {
  runs: SweepRun[];
  summary: {
    total: number;
    completed: number;
    failed: number;
    timedOut: number;
    totalDurationMs: number;
    params: string[];
    tag: string;
  };
}

/** Generate the Cartesian product of parameter values. */
function cartesianProduct(params: SweepParam[]): Array<Record<string, string | number>> {
  if (params.length === 0) return [{}];
  const [first, ...rest] = params;
  const restProduct = cartesianProduct(rest);
  const result: Array<Record<string, string | number>> = [];
  for (const value of first.values) {
    for (const combo of restProduct) {
      result.push({ [first.name]: value, ...combo });
    }
  }
  return result;
}

/** Substitute {param_name} placeholders in a command template. */
function interpolateCommand(template: string, params: Record<string, string | number>): string {
  let result = template;
  for (const [key, value] of Object.entries(params)) {
    result = result.replace(new RegExp(`\\{${key}\\}`, 'g'), String(value));
  }
  return result;
}

export class SweepEngine {
  private runFn?: (command: string, opts: { cwd?: string; timeout?: number; env?: Record<string, string> }) => Promise<{ stdout: string; stderr: string; exitCode: number }>;

  /** Inject a command execution function (bash tool or direct shell). */
  setExecutor(fn: (command: string, opts: { cwd?: string; timeout?: number; env?: Record<string, string> }) => Promise<{ stdout: string; stderr: string; exitCode: number }>): void {
    this.runFn = fn;
  }

  /** Generate the run list from a sweep config (without executing). */
  plan(config: SweepConfig): SweepRun[] {
    const combinations = cartesianProduct(config.params);
    const baseSeed = Date.now() % 100000;
    return combinations.map((params, i) => ({
      id: randomUUID().slice(0, 8),
      params,
      command: interpolateCommand(config.commandTemplate, params),
      status: 'pending' as const,
      seed: baseSeed + i,
      traceId: randomUUID(),
    }));
  }

  /** Execute the full sweep with parallelism control. */
  async execute(config: SweepConfig, cwd?: string): Promise<SweepResult> {
    if (!this.runFn) throw new Error('SweepEngine: no executor injected. Call setExecutor() first.');

    const concurrency = config.concurrency ?? 4;
    const timeout = config.timeoutPerRun ?? 600_000;
    const tag = config.tag ?? `sweep-${Date.now()}`;
    const runs = this.plan(config);
    const startTime = Date.now();
    const audit = getAuditLogger();
    const experimentStore = getExperimentStore();
    const metrics = getMetricsCollector();

    // Execute in batches of `concurrency`
    for (let i = 0; i < runs.length; i += concurrency) {
      const batch = runs.slice(i, i + concurrency);
      await Promise.all(batch.map(async (run) => {
        run.status = 'running';
        run.startTime = new Date().toISOString();
        const runSpan = audit.startSpan(`sweep:${run.id}`, 'execution', run.traceId, undefined, {
          params: JSON.stringify(run.params),
          command: run.command,
          tag,
        });

        try {
          const result = await Promise.race([
            this.runFn!(run.command, { cwd, timeout, env: { NEXUS_SWEEP_RUN_ID: run.id, NEXUS_SWEEP_SEED: String(run.seed) } }),
            new Promise<{ stdout: string; stderr: string; exitCode: number }>((_, reject) =>
              setTimeout(() => reject(new Error('Sweep run timed out')), timeout)
            ),
          ]);

          run.result = result.stdout;
          run.error = result.stderr || undefined;
          run.status = result.exitCode === 0 ? 'completed' : 'failed';
          audit.endSpan(runSpan, result.exitCode === 0 ? 'ok' : 'error', {
            exitCode: result.exitCode,
            stdoutLen: result.stdout.length,
          });
        } catch (err) {
          run.status = err instanceof Error && err.message.includes('timed out') ? 'timed_out' : 'failed';
          run.error = err instanceof Error ? err.message : String(err);
          audit.endSpan(runSpan, 'error', { error: run.error });
        }

        run.endTime = new Date().toISOString();
        run.durationMs = run.startTime && run.endTime
          ? new Date(run.endTime).getTime() - new Date(run.startTime).getTime()
          : undefined;

        // Record in experiment store
        experimentStore.logRun({
          id: run.id,
          tag,
          params: run.params,
          command: run.command,
          status: run.status,
          result: run.result,
          error: run.error,
          durationMs: run.durationMs,
          seed: run.seed,
          traceId: run.traceId,
        });

        metrics.recordRequest(0, 0, run.durationMs ?? 0, 0);
      }));
    }

    const totalDurationMs = Date.now() - startTime;
    const completed = runs.filter(r => r.status === 'completed').length;
    const failed = runs.filter(r => r.status === 'failed').length;
    const timedOut = runs.filter(r => r.status === 'timed_out').length;

    return {
      runs,
      summary: {
        total: runs.length,
        completed,
        failed,
        timedOut,
        totalDurationMs,
        params: config.params.map(p => p.name),
        tag,
      },
    };
  }

  /** Format sweep results as a comparison table (markdown). */
  static formatTable(result: SweepResult): string {
    const lines: string[] = [];
    lines.push(`## Sweep: ${result.summary.tag}`);
    lines.push(`**${result.summary.total} runs** — ${result.summary.completed} ✓ / ${result.summary.failed} ✗ / ${result.summary.timedOut} ⏱`);
    lines.push(`**Duration:** ${(result.summary.totalDurationMs / 1000).toFixed(1)}s`);
    lines.push('');
    lines.push('| # | ' + result.summary.params.join(' | ') + ' | Status | Duration |');
    lines.push('|---|' + result.summary.params.map(() => '---').join('|') + '|--------|----------|');

    for (const run of result.runs) {
      const paramVals = result.summary.params.map(p => run.params[p] ?? '-').join(' | ');
      const statusIcon = run.status === 'completed' ? '✓' : run.status === 'failed' ? '✗' : '⏱';
      const duration = run.durationMs ? `${(run.durationMs / 1000).toFixed(1)}s` : '-';
      lines.push(`| ${run.id} | ${paramVals} | ${statusIcon} ${run.status} | ${duration} |`);
    }

    return lines.join('\n');
  }
}
