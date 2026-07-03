// CodeLoop — closed-loop: edit → compile → test → fix → commit
// Phase 12.1: Orchestrates the full code change lifecycle with automatic
// failure recovery. Each iteration checks compilation, runs tests, and
// retries up to maxAttempts before flagging for human review.

import { execSync } from 'node:child_process';
import type { ExperienceCollector, ExperienceAction } from '../evolution/ExperienceCollector.js';

export interface CodeLoopConfig {
  maxAttempts?: number;
  compileTimeoutMs?: number;
  testTimeoutMs?: number;
  autoCommit?: boolean;
  commitMessageTemplate?: string;
}

export interface CodeLoopRun {
  outcome: 'success' | 'failure' | 'timeout';
  attempts: number;
  compilationPassed: boolean;
  testsPassed: boolean;
  testResult?: { passedCount: number; failed: number; total: number; output: string };
  commitsCreated: string[];
  errors: string[];
  durationMs: number;
  filesChanged: string[];
}

export interface CodeFixer {
  fixFn: (error: string, attempt: number) => Promise<{ filesChanged: string[] }>;
}

export class CodeLoop {
  private collector: ExperienceCollector | null = null;
  private failureCounts: Map<string, number> = new Map();
  private failureThreshold = 3;

  constructor(opts?: { collector?: ExperienceCollector; failureThreshold?: number }) {
    this.collector = opts?.collector ?? null;
    this.failureThreshold = opts?.failureThreshold ?? 3;
  }

  /** Run the full code loop.
   *  fixFn receives error output and attempt number, returns files it changed. */
  async run(
    description: string,
    fixer: CodeFixer,
    opts?: {
      compileCommand?: string;
      testCommand?: string;
      filesChanged?: string[];
    },
    config?: CodeLoopConfig,
  ): Promise<CodeLoopRun> {
    const start = Date.now();
    const maxAttempts = config?.maxAttempts ?? 3;
    const autoCommit = config?.autoCommit ?? true;
    const errors: string[] = [];
    const commitsCreated: string[] = [];
    const allFilesChanged: string[] = [...(opts?.filesChanged ?? [])];

    const actions: ExperienceAction[] = [];
    let compilationPassed = false;
    let testsPassed = false;
    let testResult: CodeLoopRun['testResult'] | undefined;
    let attempts = 0;

    for (let i = 0; i < maxAttempts; i++) {
      attempts = i + 1;

      // Circuit breaker: too many failures for this task
      const fails = this.failureCounts.get(description) ?? 0;
      if (fails >= this.failureThreshold) {
        errors.push('Circuit breaker open — too many failures');
        break;
      }

      // Step 1: Compile
      const compileCmd = opts?.compileCommand ?? 'npx tsc --noEmit';
      const compileResult = this.runCommand(compileCmd, config?.compileTimeoutMs ?? 60_000);
      if (!compileResult.passed) {
        errors.push(`Compilation failed (attempt ${attempts}): ${compileResult.error}`);
        this.failureCounts.set(description, fails + 1);
        actions.push({
          type: 'tool_call', name: 'compile', description: compileCmd, successful: false,
          context: compileResult.error,
        });

        if (i < maxAttempts - 1) {
          const fixResult = await fixer.fixFn(compileResult.error ?? 'Compilation failed', attempts);
          for (const f of fixResult.filesChanged) {
            if (!allFilesChanged.includes(f)) allFilesChanged.push(f);
          }
          continue;
        }
        break;
      }
      compilationPassed = true;
      actions.push({ type: 'tool_call', name: 'compile', description: compileCmd, successful: true });

      // Step 2: Test
      const testCmd = opts?.testCommand ?? 'npm test';
      const testRun = this.runCommand(testCmd, config?.testTimeoutMs ?? 300_000);

      if (!testRun.passed) {
        const errorMsg = `Tests failed\n${testRun.error?.slice(0, 1000) ?? testRun.output?.slice(0, 1000) ?? ''}`;
        errors.push(`Test failure (attempt ${attempts})`);
        this.failureCounts.set(description, fails + 1);
        actions.push({
          type: 'tool_call', name: 'test', description: testCmd, successful: false,
          context: errorMsg,
        });

        if (i < maxAttempts - 1) {
          const fixResult = await fixer.fixFn(errorMsg, attempts);
          for (const f of fixResult.filesChanged) {
            if (!allFilesChanged.includes(f)) allFilesChanged.push(f);
          }
          continue;
        }
        break;
      }
      testsPassed = true;
      testResult = {
        passedCount: 1,
        failed: 0,
        total: 1,
        output: testRun.output ?? 'All tests passed',
      };
      actions.push({ type: 'tool_call', name: 'test', description: testCmd, successful: true });
      this.failureCounts.set(description, 0); // reset on success

      // Auto-commit
      if (autoCommit) {
        try {
          execSync('git add -A', { cwd: process.cwd(), timeout: 10_000 });
          const msgTemplate = config?.commitMessageTemplate ?? '{description}';
          const msg = msgTemplate.replace('{description}', description);
          const hash = execSync(`git commit -m "${msg.replace(/"/g, '\\"')}"`, { cwd: process.cwd(), encoding: 'utf-8', timeout: 10_000 }).trim();
          const shortHash = execSync(`git rev-parse --short HEAD`, { cwd: process.cwd(), encoding: 'utf-8', timeout: 5_000 }).trim();
          commitsCreated.push(shortHash);
        } catch { /* commit not critical */ }
      }

      break;
    }

    const durationMs = Date.now() - start;

    // Record experience
    if (this.collector) {
      this.collector.record({
        task: description,
        actions,
        outcome: testsPassed ? 'success' : compilationPassed ? 'partial' : 'failure',
        rootCause: errors.length > 0 ? errors[errors.length - 1] : undefined,
        tags: ['code-loop', testsPassed ? 'success' : 'failure'],
        durationMs,
      });
    }

    return {
      outcome: testsPassed ? 'success' : 'failure',
      attempts,
      compilationPassed,
      testsPassed,
      testResult,
      commitsCreated,
      errors,
      durationMs,
      filesChanged: allFilesChanged,
    };
  }

  private runCommand(command: string, timeoutMs: number): { passed: boolean; output?: string; error?: string } {
    try {
      const output = execSync(command, {
        cwd: process.cwd(),
        encoding: 'utf-8',
        timeout: timeoutMs,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      return { passed: true, output: output.slice(0, 5000) };
    } catch (err: any) {
      const stderr = err.stderr?.toString() ?? '';
      const stdout = err.stdout?.toString() ?? '';
      return { passed: false, output: stdout.slice(0, 2000), error: (stderr || stdout || err.message).slice(0, 2000) };
    }
  }
}
