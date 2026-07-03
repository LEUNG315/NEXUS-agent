// ExperimentLoop — closed-loop: parameter injection → sandbox run → numerical analysis → record
// Phase 12.2: Wires ParameterSweep → SandboxRunner → NumericalWatchdog → ExperimentStore
// into a single automated scientific experiment pipeline.

import type { ExperimentStore, ExperimentRecord } from '../engine/ExperimentStore.js';
import type { HypothesisStore, Hypothesis } from '../engine/HypothesisStore.js';
import type { SweepEngine, SweepConfig, SweepResult, SweepRun } from '../engine/SweepEngine.js';
import { getExperimentStore } from '../engine/ExperimentStore.js';
import { randomUUID } from 'node:crypto';

export interface ExperimentLoopConfig {
  /** Command to execute each experiment. Use {param} placeholders. */
  commandTemplate: string;
  /** Parameter definitions for the sweep. */
  params: Array<{ name: string; values: Array<string | number> }>;
  /** Max concurrent experiments. */
  concurrency?: number;
  /** Timeout per experiment in ms. */
  timeoutPerRun?: number;
  /** Stage this experiment belongs to. */
  stage?: string;
  /** Hypothesis IDs this experiment tests. */
  hypothesisIds?: string[];
  /** Numerical validation rules. */
  numericalConstraints?: NumericalConstraints;
  /** Git commit hash for reproducibility. */
  gitCommit?: string;
}

export interface NumericalConstraints {
  /** Key → { min, max } bounds. */
  bounds?: Record<string, { min?: number; max?: number }>;
  /** Maximum allowed absolute value for any numerical result. */
  maxAbsValue?: number;
  /** NaN or Infinity in output is fatal. */
  nanIsFatal?: boolean;
  /** Max relative change between consecutive runs. */
  maxRelativeChange?: number;
}

export interface ExperimentLoopResult {
  experiments: ExperimentRecord[];
  sweep: { total: number; completed: number; failed: number; timedOut: number };
  violations: NumericalViolation[];
  passed: boolean;
  durationMs: number;
  summary: string;
}

export interface NumericalViolation {
  experimentId: string;
  type: 'nan' | 'inf' | 'bounds' | 'relative_change';
  key: string;
  value: number;
  message: string;
}

export class ExperimentLoop {
  private experimentStore: ExperimentStore;
  private hypothesisStore: HypothesisStore | null;

  constructor(opts?: { experimentStore?: ExperimentStore; hypothesisStore?: HypothesisStore }) {
    this.experimentStore = opts?.experimentStore ?? getExperimentStore();
    this.hypothesisStore = opts?.hypothesisStore ?? null;
  }

  /** Run a full experiment loop: sweep → validate → record.
   *  The `executeFn` runs a single experiment and returns stdout+exitCode. */
  async run(
    config: ExperimentLoopConfig,
    executeFn: (command: string, params: Record<string, string | number>) => Promise<{ stdout: string; stderr: string; exitCode: number; durationMs: number }>,
  ): Promise<ExperimentLoopResult> {
    const start = Date.now();
    const violations: NumericalViolation[] = [];

    // 1. Generate parameter combinations
    const combinations = this.cartesian(config.params);
    const sweepRuns: Array<{ params: Record<string, string | number>; command: string }> = combinations.map(combo => {
      let cmd = config.commandTemplate;
      for (const [key, val] of Object.entries(combo)) {
        cmd = cmd.replace(new RegExp(`\\{${key}\\}`, 'g'), String(val));
      }
      return { params: combo, command: cmd };
    });

    // 2. Execute experiments (sequential for safety, could be parallelized)
    const experiments: ExperimentRecord[] = [];
    let completed = 0;
    let failed = 0;
    let timedOut = 0;

    // Get git commit
    let gitCommit = config.gitCommit ?? 'unknown';
    if (!config.gitCommit) {
      try {
        const { execSync } = require('node:child_process');
        gitCommit = execSync('git rev-parse --short HEAD', { encoding: 'utf-8', timeout: 5_000 }).trim();
      } catch { /* not a git repo */ }
    }

    for (const run of sweepRuns) {
      const experimentId = randomUUID();

      // Record as "running"
      const record: ExperimentRecord = {
        experimentId,
        label: `Sweep: ${Object.entries(run.params).map(([k, v]) => `${k}=${v}`).join(', ')}`,
        stage: config.stage,
        gitCommit,
        dirtyState: false,
        configSnapshot: run.params,
        command: run.command,
        metrics: {},
        status: 'running',
        hypothesisIds: config.hypothesisIds,
        createdAt: new Date().toISOString(),
        startedAt: new Date().toISOString(),
      };

      this.experimentStore.insert(record);

      // Execute
      try {
        const result = await executeFn(run.command, run.params);
        const exitCode = result.exitCode;
        const isTimeout = exitCode === 124 || result.stderr.includes('timed out');

        // Extract numerical metrics from stdout
        const metrics = this.extractMetrics(result.stdout);

        // Validate numerical output
        if (config.numericalConstraints) {
          const runViolations = this.validateNumerical(experimentId, metrics, config.numericalConstraints);
          violations.push(...runViolations);
        }

        const status = isTimeout ? 'timeout' : exitCode === 0 ? 'completed' : 'failed';

        this.experimentStore.update(experimentId, {
          status,
          exitCode: isTimeout ? undefined : exitCode,
          durationMs: result.durationMs,
          metrics,
          outputPath: undefined,
          completedAt: new Date().toISOString(),
        });

        record.status = status;
        record.exitCode = isTimeout ? undefined : exitCode;
        record.durationMs = result.durationMs;
        record.metrics = metrics;

        if (status === 'completed') completed++;
        else if (status === 'timeout') timedOut++;
        else failed++;

      } catch (err: any) {
        failed++;
        this.experimentStore.update(experimentId, {
          status: 'failed',
          exitCode: -1,
          completedAt: new Date().toISOString(),
        });
        record.status = 'failed';
        record.exitCode = -1;
      }

      experiments.push(record);
    }

    const durationMs = Date.now() - start;
    const passed = violations.length === 0 && failed === 0 && timedOut === 0;

    const summary = passed
      ? `All ${completed} experiments completed successfully with no numerical violations.`
      : `${completed} passed, ${failed} failed, ${timedOut} timed out. ${violations.length} numerical violation(s).`;

    return {
      experiments,
      sweep: { total: sweepRuns.length, completed, failed, timedOut },
      violations,
      passed,
      durationMs,
      summary,
    };
  }

  /** Generate Cartesian product of parameter values. */
  private cartesian(params: Array<{ name: string; values: Array<string | number> }>): Array<Record<string, string | number>> {
    if (params.length === 0) return [{}];
    const [first, ...rest] = params;
    const restProduct = this.cartesian(rest);
    const result: Array<Record<string, string | number>> = [];
    for (const value of first.values) {
      for (const combo of restProduct) {
        result.push({ [first.name]: value, ...combo });
      }
    }
    return result;
  }

  /** Extract numerical key=value pairs from scientific output. */
  private extractMetrics(output: string): Record<string, number> {
    const metrics: Record<string, number> = {};
    const re = /([\w_]+)\s*[=:]\s*([-+]?\d*\.?\d+(?:[eE][-+]?\d+)?)/g;
    let match: RegExpExecArray | null;
    while ((match = re.exec(output)) !== null) {
      const key = match[1];
      const val = parseFloat(match[2]);
      if (!isNaN(val) && isFinite(val)) {
        metrics[key] = val;
      }
    }
    return metrics;
  }

  /** Check numerical output against constraints. */
  private validateNumerical(
    experimentId: string,
    metrics: Record<string, number>,
    constraints: NumericalConstraints,
  ): NumericalViolation[] {
    const violations: NumericalViolation[] = [];

    for (const [key, value] of Object.entries(metrics)) {
      // NaN / Infinity
      if (!isFinite(value)) {
        if (constraints.nanIsFatal !== false) {
          violations.push({
            experimentId, type: isNaN(value) ? 'nan' : 'inf', key, value,
            message: `${key} = ${value} (${isNaN(value) ? 'NaN' : 'Infinity'})`,
          });
        }
        continue;
      }

      // Absolute bound
      if (constraints.maxAbsValue && Math.abs(value) > constraints.maxAbsValue) {
        violations.push({
          experimentId, type: 'bounds', key, value,
          message: `${key} = ${value} exceeds max |${constraints.maxAbsValue}|`,
        });
      }

      // Key-specific bounds
      if (constraints.bounds) {
        const bound = constraints.bounds[key];
        if (bound) {
          if (bound.min !== undefined && value < bound.min) {
            violations.push({
              experimentId, type: 'bounds', key, value,
              message: `${key} = ${value} below minimum ${bound.min}`,
            });
          }
          if (bound.max !== undefined && value > bound.max) {
            violations.push({
              experimentId, type: 'bounds', key, value,
              message: `${key} = ${value} exceeds maximum ${bound.max}`,
            });
          }
        }
      }
    }

    return violations;
  }
}
