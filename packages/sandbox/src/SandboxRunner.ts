// SandboxRunner — safe command execution with Docker + Git time machine
// Every bash command runs inside a Docker container with a pre-execution git snapshot.
// On failure, the snapshot is restored automatically.

import { DockerRuntime, type DockerRunResult } from './DockerRuntime.js';
import { GitTimeMachine, type GitSnapshot } from './GitTimeMachine.js';

export interface SandboxRunResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  snapshot: GitSnapshot | null;
  restored: boolean;
  durationMs: number;
}

export class SandboxRunner {
  private docker: DockerRuntime;
  private git: GitTimeMachine;
  private workDir: string;
  private autoRestore: boolean;

  constructor(opts?: { image?: string; workDir?: string; autoRestore?: boolean }) {
    this.workDir = opts?.workDir ?? process.cwd();
    this.docker = new DockerRuntime(opts?.image ?? 'node:20-alpine');
    this.git = new GitTimeMachine(this.workDir);
    this.autoRestore = opts?.autoRestore ?? true;
  }

  get isDockerAvailable(): Promise<boolean> { return this.docker.checkAvailable(); }
  get isGitEnabled(): boolean { return this.git.isEnabled; }

  /** Run a command inside a sandboxed Docker container.
   *  Creates a git snapshot before execution. On failure (exitCode != 0),
   *  automatically restores the git snapshot if autoRestore is enabled. */
  async run(command: string, opts?: { timeoutMs?: number; env?: Record<string, string>; skipSnapshot?: boolean }): Promise<SandboxRunResult> {
    const start = Date.now();
    const timeoutMs = opts?.timeoutMs ?? 120_000;

    // Snapshot before execution
    let snapshot: GitSnapshot | null = null;
    if (!opts?.skipSnapshot) {
      snapshot = this.git.createSnapshot(`pre-exec: ${command.slice(0, 80)}`);
    }

    // Execute in Docker
    const result = await this.docker.runOnce(command, this.workDir, {
      timeoutMs,
      env: opts?.env,
    });

    let restored = false;
    if (result.exitCode !== 0 && snapshot && this.autoRestore) {
      restored = this.git.restoreSnapshot(snapshot.id);
    }

    return {
      exitCode: result.exitCode,
      stdout: result.stdout,
      stderr: result.stderr,
      timedOut: result.timedOut,
      snapshot,
      restored,
      durationMs: Date.now() - start,
    };
  }

  /** Run a command and require success. Throws on non-zero exit code. */
  async runOrThrow(command: string, opts?: { timeoutMs?: number; env?: Record<string, string> }): Promise<string> {
    const result = await this.run(command, opts);
    if (result.exitCode !== 0) {
      throw new Error(`Sandbox command failed (exit=${result.exitCode}): ${result.stderr || result.stdout}`);
    }
    return result.stdout;
  }

  /** Create a persistent container for multiple commands. */
  async createSession(env?: Record<string, string>): Promise<string | null> {
    const ok = await this.docker.ensureImage();
    if (!ok) return null;
    return this.docker.createContainer(this.workDir, env);
  }

  /** Execute a command in a persistent container session. */
  async execInSession(command: string, timeoutMs?: number): Promise<DockerRunResult> {
    return this.docker.exec(command, timeoutMs);
  }

  /** Destroy a persistent container session. */
  async destroySession(): Promise<void> {
    await this.docker.destroyContainer();
  }

  /** Manually restore the last snapshot. */
  restoreLastSnapshot(): boolean {
    return this.git.restoreSnapshot();
  }

  /** Clean up all Docker resources. */
  async cleanup(): Promise<number> {
    const count = await this.docker.cleanupAll();
    this.git.clearSnapshots();
    return count;
  }
}
