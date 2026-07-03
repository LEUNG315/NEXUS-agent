// DockerRuntime — manage Docker container lifecycle for sandboxed execution
// Gracefully degrades when Docker is not available.

import { spawn } from 'node:child_process';

export interface DockerRunResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export interface DockerContainerInfo {
  id: string;
  image: string;
  status: string;
  createdAt: string;
}

export class DockerRuntime {
  private image: string;
  private containerId: string | null = null;
  private available: boolean | null = null;

  constructor(image = 'node:20-alpine') {
    this.image = image;
  }

  /** Check whether Docker is available on this host. Cached after first check. */
  async checkAvailable(): Promise<boolean> {
    if (this.available !== null) return this.available;
    try {
      const result = await this.dockerExec(['info', '--format', '{{.ServerVersion}}'], 10_000);
      this.available = result.exitCode === 0;
    } catch {
      this.available = false;
    }
    return this.available;
  }

  /** Pull the base image if not already present. */
  async ensureImage(): Promise<boolean> {
    const ok = await this.checkAvailable();
    if (!ok) return false;
    try {
      const result = await this.dockerExec(['image', 'inspect', this.image, '--format', '{{.ID}}'], 30_000);
      if (result.exitCode !== 0) {
        await this.dockerExec(['pull', this.image], 120_000);
      }
      return true;
    } catch {
      return false;
    }
  }

  /** Create and start a container from the base image.
   *  Mounts `workDir` at /workspace inside the container. */
  async createContainer(workDir: string, env?: Record<string, string>): Promise<string | null> {
    const ok = await this.checkAvailable();
    if (!ok) return null;

    const envArgs: string[] = [];
    if (env) {
      for (const [k, v] of Object.entries(env)) {
        envArgs.push('--env', `${k}=${v}`);
      }
    }

    const result = await this.dockerExec(
      [
        'run', '--rm', '-d',
        '--workdir', '/workspace',
        '--network', 'none',
        '-v', `${workDir}:/workspace:rw`,
        '--cpus', '2',
        '--memory', '512m',
        '--pids-limit', '100',
        ...envArgs,
        this.image,
        'tail', '-f', '/dev/null',
      ],
      10_000,
    );
    if (result.exitCode === 0) {
      this.containerId = result.stdout.trim();
      return this.containerId;
    }
    return null;
  }

  /** Execute a command inside the running container. */
  async exec(command: string, timeoutMs = 120_000): Promise<DockerRunResult> {
    if (!this.containerId) {
      return { exitCode: -1, stdout: '', stderr: 'No active container', timedOut: false };
    }
    return this.dockerExec(
      ['exec', this.containerId, 'sh', '-c', command],
      timeoutMs,
    );
  }

  /** Run a single command in an ephemeral container (create, run, cleanup). */
  async runOnce(command: string, workDir: string, opts?: { timeoutMs?: number; env?: Record<string, string> }): Promise<DockerRunResult> {
    const ok = await this.checkAvailable();
    if (!ok) {
      return { exitCode: -1, stdout: '', stderr: 'Docker not available', timedOut: false };
    }
    const timeoutMs = opts?.timeoutMs ?? 120_000;
    const envArgs: string[] = [];
    if (opts?.env) {
      for (const [k, v] of Object.entries(opts.env)) envArgs.push('--env', `${k}=${v}`);
    }
    return this.dockerExec(
      [
        'run', '--rm',
        '--workdir', '/workspace',
        '--network', 'none',
        '-v', `${workDir}:/workspace:rw`,
        '--cpus', '2',
        '--memory', '512m',
        '--pids-limit', '100',
        ...envArgs,
        this.image,
        'sh', '-c', command,
      ],
      timeoutMs,
    );
  }

  /** Stop and remove the running container. */
  async destroyContainer(): Promise<void> {
    if (this.containerId) {
      await this.dockerExec(['stop', this.containerId], 10_000).catch(() => {});
      await this.dockerExec(['rm', '-f', this.containerId], 5_000).catch(() => {});
      this.containerId = null;
    }
  }

  /** List running containers created by this runtime. */
  async listContainers(): Promise<DockerContainerInfo[]> {
    const result = await this.dockerExec(
      ['ps', '-a', '--filter', `ancestor=${this.image}`, '--format', '{{.ID}}\t{{.Image}}\t{{.Status}}\t{{.CreatedAt}}'],
      5_000,
    );
    if (result.exitCode !== 0) return [];
    return result.stdout.trim().split('\n').filter(Boolean).map(line => {
      const [id, image, status, createdAt] = line.split('\t');
      return { id, image, status, createdAt };
    });
  }

  /** Clean up all containers from this image. */
  async cleanupAll(): Promise<number> {
    const containers = await this.listContainers();
    for (const c of containers) {
      await this.dockerExec(['rm', '-f', c.id], 5_000).catch(() => {});
    }
    return containers.length;
  }

  // ── Private ──────────────────────────────────────────────────

  private dockerExec(args: string[], timeoutMs: number): Promise<DockerRunResult> {
    return new Promise((resolve) => {
      let stdout = '';
      let stderr = '';
      let timedOut = false;

      const child = spawn('docker', args, {
        stdio: ['pipe', 'pipe', 'pipe'],
      });

      const timer = setTimeout(() => {
        timedOut = true;
        child.kill('SIGTERM');
        setTimeout(() => {
          try { child.kill('SIGKILL'); } catch { /* already dead */ }
        }, 5_000);
      }, timeoutMs);

      child.stdout?.on('data', (d: Buffer) => { stdout += d.toString(); });
      child.stderr?.on('data', (d: Buffer) => { stderr += d.toString(); });

      child.on('close', (code) => {
        clearTimeout(timer);
        resolve({ exitCode: code ?? -1, stdout: stdout.trim(), stderr: stderr.trim(), timedOut });
      });

      child.on('error', () => {
        clearTimeout(timer);
        resolve({ exitCode: -1, stdout: '', stderr: 'docker command not found', timedOut: false });
      });

      child.stdin?.end();
    });
  }
}
