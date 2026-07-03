// TestRunner sensor — execute test suites in sandbox, parse results
// Supports npm test, pytest, go test, cargo test, and custom commands.

import { SandboxRunner, type SandboxRunResult } from '../SandboxRunner.js';

export interface TestRunnerResult {
  passedCount: number;
  failed: number;
  skipped: number;
  total: number;
  durationMs: number;
  output: string;
  /** Individual test case results when parsable. */
  cases: TestCase[];
  /** Whether the overall suite passed. */
  success: boolean;
}

export interface TestCase {
  name: string;
  passed: boolean;
  skipped: boolean;
  durationMs?: number;
  error?: string;
}

type FrameworkParser = (output: string) => Pick<TestRunnerResult, 'passedCount' | 'failed' | 'skipped' | 'total' | 'cases'>;

const FRAMEWORK_PARSERS: Record<string, FrameworkParser> = {
  // Jest / Vitest: "Tests:  5 passed, 2 failed, 1 skipped, 8 total"
  jest: (output) => {
    const match = output.match(/Tests:\s+(\d+)\s+failed,\s+(\d+)\s+passed,\s+(\d+)\s+total/i)
      ?? output.match(/(\d+)\s+passed,\s+(\d+)\s+failed,\s+(\d+)\s+total/i)
      ?? output.match(/Tests:\s+(\d+)\s+passed,\s+(\d+)\s+failed,\s+(\d+)\s+total/i);
    if (match) {
      const failed = parseInt(match[1], 10);
      const passedCount = parseInt(match[2], 10);
      const total = parseInt(match[3], 10);
      return { passedCount, failed, skipped: total - passedCount - failed, total, cases: [] };
    }
    return { passedCount: 0, failed: 0, skipped: 0, total: 0, cases: [] };
  },

  // Pytest: "3 passed, 1 failed in 2.34s"
  pytest: (output) => {
    const match = output.match(/(\d+)\s+passed,\s*(\d+)\s+failed/);
    if (match) {
      const passedCount = parseInt(match[1], 10);
      const failed = parseInt(match[2], 10);
      const skipped = (output.match(/(\d+)\s+skipped/)?.[1]) ? parseInt(output.match(/(\d+)\s+skipped/)![1], 10) : 0;
      return { passedCount, failed, skipped, total: passedCount + failed + skipped, cases: [] };
    }
    return { passedCount: 0, failed: 0, skipped: 0, total: 0, cases: [] };
  },

  // Go test: "--- PASS: TestFoo (0.00s)" / "--- FAIL: TestBar (0.00s)"
  gotest: (output) => {
    const cases: TestCase[] = [];
    const passMatches = output.matchAll(/--- PASS:\s+(\S+)/g);
    const failMatches = output.matchAll(/--- FAIL:\s+(\S+)/g);
    const skipMatches = output.matchAll(/--- SKIP:\s+(\S+)/g);

    for (const m of passMatches) cases.push({ name: m[1], passed: true, skipped: false });
    for (const m of failMatches) cases.push({ name: m[1], passed: false, skipped: false });
    for (const m of skipMatches) cases.push({ name: m[1], passed: false, skipped: true });

    const passedCount = output.match(/^--- PASS:/gm)?.length ?? 0;
    const failed = output.match(/^--- FAIL:/gm)?.length ?? 0;
    const skipped = output.match(/^--- SKIP:/gm)?.length ?? 0;

    return { passedCount, failed, skipped, total: passedCount + failed + skipped, cases };
  },

  // Cargo test: "test result: ok. 5 passed; 0 failed; 1 ignored"
  cargo: (output) => {
    const match = output.match(/test result:\s*(ok|FAILED)\.\s*(\d+)\s+passed;\s*(\d+)\s+failed;\s*(\d+)\s+ignored/);
    if (match) {
      const passedCount = parseInt(match[2], 10);
      const failed = parseInt(match[3], 10);
      const skipped = parseInt(match[4], 10);
      return { passedCount, failed, skipped, total: passedCount + failed + skipped, cases: [] };
    }
    return { passedCount: 0, failed: 0, skipped: 0, total: 0, cases: [] };
  },
};

export class TestRunner {
  private sandbox: SandboxRunner;

  constructor(sandbox?: SandboxRunner) {
    this.sandbox = sandbox ?? new SandboxRunner();
  }

  /** Detect the test framework from a directory. */
  detectFramework(): string | null {
    const { existsSync } = require('node:fs');
    const { resolve } = require('node:path');
    const root = process.cwd();

    if (existsSync(resolve(root, 'vitest.config.ts')) || existsSync(resolve(root, 'vitest.config.js'))) return 'vitest';
    if (existsSync(resolve(root, 'jest.config.ts')) || existsSync(resolve(root, 'jest.config.js')) || existsSync(resolve(root, 'jest.config.json'))) return 'jest';
    if (existsSync(resolve(root, 'pytest.ini')) || existsSync(resolve(root, 'pyproject.toml'))) return 'pytest';
    if (existsSync(resolve(root, 'go.mod'))) return 'gotest';
    if (existsSync(resolve(root, 'Cargo.toml'))) return 'cargo';
    return null;
  }

  /** Run tests using auto-detected framework. */
  async run(opts?: { command?: string; framework?: string; timeoutMs?: number; env?: Record<string, string> }): Promise<TestRunnerResult> {
    const framework = opts?.framework ?? this.detectFramework() ?? 'jest';

    const defaultCommands: Record<string, string> = {
      jest: 'npx jest --no-coverage --verbose 2>&1',
      vitest: 'npx vitest run --reporter verbose 2>&1',
      pytest: 'python -m pytest -v 2>&1',
      gotest: 'go test ./... -v 2>&1',
      cargo: 'cargo test 2>&1',
    };

    const command = opts?.command ?? defaultCommands[framework] ?? 'npm test 2>&1';
    const timeoutMs = opts?.timeoutMs ?? 300_000;

    const result = await this.sandbox.run(command, { timeoutMs, env: opts?.env });

    const parser = FRAMEWORK_PARSERS[framework] ?? FRAMEWORK_PARSERS.jest;
    const parsed = parser(result.stdout + '\n' + result.stderr);

    // Fallback: check exit code for pass/fail
    if (parsed.total === 0) {
      if (result.exitCode === 0) {
        parsed.passedCount = 1;
        parsed.total = 1;
      } else {
        parsed.failed = 1;
        parsed.total = 1;
      }
    }

    return {
      ...parsed,
      durationMs: result.durationMs,
      output: result.stdout + (result.stderr ? '\n[stderr]\n' + result.stderr : ''),
      success: parsed.failed === 0 && result.exitCode === 0,
    };
  }

  /** Run tests repeatedly until passing, up to maxAttempts. */
  async retryUntilPass(opts?: { command?: string; framework?: string; maxAttempts?: number; timeoutMs?: number }): Promise<TestRunnerResult> {
    const maxAttempts = opts?.maxAttempts ?? 3;
    for (let i = 0; i < maxAttempts; i++) {
      const result = await this.run(opts);
      if (result.success) return result;
    }
    return this.run(opts); // return the last attempt
  }
}
