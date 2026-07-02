import { exec } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';

interface ExecResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

/**
 * Parse a cd argument and resolve it against the current working directory.
 * Handles absolute paths, ~/ home paths, relative paths, and empty (home).
 */
function resolveCdTarget(arg: string, cwd: string, homeDir: string): string {
  let target = arg.trim();

  // cd with no arguments → home directory
  if (target === '') {
    return homeDir;
  }

  // cd - → previous directory (we don't track OLDPWD in this simple impl,
  // so just return cwd — this is a best-effort shell)
  if (target === '-') {
    return cwd;
  }

  // Expand ~ to home directory
  if (target.startsWith('~/') || target === '~') {
    target = path.join(homeDir, target.slice(target[1] === '/' ? 2 : 1));
  }

  // Resolve relative to current cwd
  if (path.isAbsolute(target)) {
    return target;
  }

  return path.resolve(cwd, target);
}

/**
 * Parse `export VAR=value` commands from a shell command string.
 * Returns a record of VAR → value pairs, or null if not an export.
 */
function parseExport(command: string): Record<string, string> | null {
  const trimmed = command.trim();

  // Match: export VAR=value or export VAR="value with spaces"
  const match = trimmed.match(
    /^export\s+([A-Za-z_][A-Za-z0-9_]*)=(.+)$/,
  );
  if (!match) return null;

  const varName = match[1];
  let varValue = match[2].trim();

  // Strip surrounding quotes (single or double)
  if (
    (varValue.startsWith('"') && varValue.endsWith('"')) ||
    (varValue.startsWith("'") && varValue.endsWith("'"))
  ) {
    varValue = varValue.slice(1, -1);
  }

  return { [varName]: varValue };
}

/**
 * Check if a command is a `cd` command and extract the target directory.
 * Returns the target string (may be empty), or null if not a cd command.
 */
function parseCd(command: string): string | null {
  const trimmed = command.trim();

  // Match plain `cd` with optional whitespace-only arg
  if (trimmed === 'cd') {
    return '';
  }

  // Match `cd <path>` — capture everything after 'cd '
  const match = trimmed.match(/^cd\s+(.+)$/);
  if (match) {
    return match[1].trim();
  }

  return null;
}

/**
 * PersistentShell maintains a persistent shell session that keeps
 * the current working directory, environment variables, and shell
 * history across multiple command invocations.
 */
export class PersistentShell {
  private cwd: string;
  private env: Record<string, string>;
  private history: string[] = [];

  constructor(homeDir?: string) {
    this.cwd = homeDir ?? os.homedir();
    this.env = {};
  }

  /**
   * Execute a command in the persistent shell context.
   * The command runs with the tracked cwd and merged env vars.
   */
  async exec(
    command: string,
    options?: { timeout?: number },
  ): Promise<ExecResult> {
    const homeDir = os.homedir();

    return new Promise<ExecResult>((resolve) => {
      exec(
        command,
        {
          cwd: this.cwd,
          env: { ...process.env, ...this.env },
          timeout: options?.timeout,
        },
        (error, stdout, stderr) => {
          // Record history regardless of outcome
          this.history.push(command);

          // After execution, check for cd or export commands to update state
          const cdTarget = parseCd(command);
          if (cdTarget !== null) {
            const newCwd = resolveCdTarget(cdTarget, this.cwd, homeDir);
            this.cwd = newCwd;
          }

          const exportVars = parseExport(command);
          if (exportVars !== null) {
            Object.assign(this.env, exportVars);
          }

          const exitCode = error
            ? typeof (error as { code?: unknown }).code === 'number'
              ? (error as { code?: unknown }).code as number
              : 1
            : 0;

          resolve({
            stdout: stdout || '',
            stderr: stderr || '',
            exitCode,
          });
        },
      );
    });
  }

  /** Get the current working directory of the persistent shell. */
  getCwd(): string {
    return this.cwd;
  }

  /** Get the current environment variable overrides. */
  getEnv(): Record<string, string> {
    return { ...this.env };
  }

  /** Reset the shell to its initial state. */
  reset(): void {
    this.cwd = os.homedir();
    this.env = {};
    this.history = [];
  }
}
