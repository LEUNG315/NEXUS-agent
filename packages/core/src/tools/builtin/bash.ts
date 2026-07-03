// Bash tool — SIGTERM→SIGKILL double timeout, ANSI stripping, background jobs
// Patterned after open-claude-code's BashTool (best-in-class implementation)
import { spawn } from 'node:child_process';
import type { ToolManifest, ToolResult } from '@nexus-ai/shared';
import { getBackgroundTaskTracker } from '../BackgroundTaskTracker.js';
import { checkInjection } from '../../security/InjectionCheck.js';
import { isDangerousBash, getBashDangerLevel } from '../ToolPermissionManager.js';
import { sanitizeEnv } from '../../security/ProcessSandbox.js';

const DEFAULT_TIMEOUT_MS = 120_000;
const MAX_TIMEOUT_MS = 600_000;
const KILL_GRACE_MS = 5_000;       // grace period between SIGTERM and SIGKILL
const MAX_OUTPUT_BYTES = 1024 * 1024; // 1MB

function stripAnsi(str: string): string {
  // eslint-disable-next-line no-control-regex
  return str.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '');
}

export const bashTool: ToolManifest = {
  definition: {
    name: 'bash',
    description:
      'Execute a bash command and return its output. Commands are validated for injection and dangerous patterns before execution. Use sandbox mode (/sandbox on) for Docker-based isolation.',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'The shell command to execute' },
        timeout: { type: 'number', description: `Timeout in ms (default: ${DEFAULT_TIMEOUT_MS}, max: ${MAX_TIMEOUT_MS})` },
        description: { type: 'string', description: 'Description of what this command does' },
        run_in_background: { type: 'boolean', description: 'Run in background (default: false)' },
      },
      required: ['command'],
    },
    requiresConfirmation: true,
    timeout: MAX_TIMEOUT_MS,
  },
  permission: 'ask-user',
  handler: async (args: Record<string, unknown>): Promise<ToolResult> => {
    const command = String(args.command ?? '');
    if (!command) {
      return { toolCallId: '', output: '', error: 'Missing required argument: command' };
    }

    // ── Hard constraints (system-level, not prompt-level) ────────

    // 1. Injection detection
    const injection = checkInjection(command);
    if (!injection.safe) {
      return {
        toolCallId: '',
        output: '',
        error: `Command rejected (injection detected): ${injection.reason}`,
        errorCode: 'INSECURE_INPUT' as import('@nexus-ai/shared').ToolErrorCode,
      };
    }

    // 2. Danger level check
    const dangerLevel = getBashDangerLevel(command);
    if (dangerLevel === 'dangerous') {
      if (isDangerousBash(command)) {
        return {
          toolCallId: '',
          output: '',
          error: `Command rejected (dangerous): ${command.slice(0, 100)}. Use a safer alternative or disable sandbox protection.`,
        };
      }
    }

    const timeoutMs = Math.min(
      typeof args.timeout === 'number' && args.timeout > 0 ? args.timeout : DEFAULT_TIMEOUT_MS,
      MAX_TIMEOUT_MS,
    );

    const runInBackground = args.run_in_background === true;

    // ── Sandbox (env-based, Docker or bwrap) ────────────────────

    if (process.env.NEXUS_SANDBOX === '1') {
      return runSandboxed(command, timeoutMs, runInBackground);
    }

    if (runInBackground) {
      return runBackgroundCommand(command);
    }

    return executeCommand(command, timeoutMs);
  },
};

// ── Background execution ─────────────────────────────────────

function runBackgroundCommand(command: string): Promise<ToolResult> {
  return new Promise((resolve) => {
    const child = spawn('bash', ['-c', command], {
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: sanitizeEnv(process.env as Record<string, string | undefined>),
    });

    let stdout = '';
    let stderr = '';

    child.stdout?.on('data', (d: Buffer) => { stdout += d.toString(); });
    child.stderr?.on('data', (d: Buffer) => { stderr += d.toString(); });

    const tracker = getBackgroundTaskTracker();
    const taskId = `bg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    tracker.track(taskId, child);

    child.on('close', (code) => {
      // Update tracker with final output
      const task = tracker.get(taskId);
      if (task) {
        task.stdout = stripAnsi(stdout.slice(0, MAX_OUTPUT_BYTES));
        task.stderr = stripAnsi(stderr.slice(0, MAX_OUTPUT_BYTES));
      }
    });

    child.unref();

    resolve({
      toolCallId: '',
      output: JSON.stringify({
        taskId,
        pid: child.pid,
        message: `Background job started. Use TaskOutput with task_id="${taskId}" to retrieve output.`,
      }),
    });
  });
}

// ── Sandbox execution (Docker or bwrap) ──────────────────────────

async function runSandboxed(command: string, timeoutMs: number, runInBackground: boolean): Promise<ToolResult> {
  const { ProcessSandbox } = await import('../../security/ProcessSandbox.js');
  const sandbox = new ProcessSandbox();

  const sandboxStatus = sandbox.check();
  if (!sandboxStatus.available) {
    return {
      toolCallId: '',
      output: '',
      error: `Sandbox not available on this platform (${process.platform}). Use /sandbox off to disable.`,
    };
  }

  const wrappedCommand = sandbox.wrapCommand(command, {
    allowWrite: [process.env.NEXUS_WORKSPACE ?? process.cwd()],
    allowNet: false,
  });

  if (runInBackground) {
    return runBackgroundCommand(wrappedCommand);
  }

  return executeCommand(wrappedCommand, timeoutMs);
}

// ── Shared command execution ─────────────────────────────────────

function executeCommand(command: string, timeoutMs: number): Promise<ToolResult> {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;

    const child = spawn('bash', ['-c', command], {
      cwd: process.env.NEXUS_WORKSPACE ?? process.cwd(),
      env: sanitizeEnv(process.env as Record<string, string | undefined>),
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const tracker = getBackgroundTaskTracker();
    const taskId = `bash-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    tracker.track(taskId, child);

    child.stdout?.on('data', (data: Buffer) => {
      if (stdout.length < MAX_OUTPUT_BYTES) stdout += data.toString();
    });

    child.stderr?.on('data', (data: Buffer) => {
      if (stderr.length < MAX_OUTPUT_BYTES) stderr += data.toString();
    });

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
      setTimeout(() => {
        try { child.kill('SIGKILL'); } catch { /* already dead */ }
      }, KILL_GRACE_MS);
    }, timeoutMs);

    child.on('close', (code) => {
      clearTimeout(timer);
      if (stdout.length > MAX_OUTPUT_BYTES) stdout = stdout.slice(0, MAX_OUTPUT_BYTES) + '\n[output truncated at 1MB]';
      if (stderr.length > MAX_OUTPUT_BYTES) stderr = stderr.slice(0, MAX_OUTPUT_BYTES) + '\n[stderr truncated at 1MB]';
      stdout = stripAnsi(stdout);
      stderr = stripAnsi(stderr);

      if (timedOut) {
        const output = [stdout, stderr].filter(Boolean).join('\n').trim() || '(no output before timeout)';
        resolve({ toolCallId: '', output: JSON.stringify({ stdout: output, stderr: '', exitCode: null, timedOut: true }), error: `Command timed out after ${timeoutMs}ms` });
        return;
      }

      const textOutput = [stdout, stderr ? `[stderr]\n${stderr}` : ''].filter(Boolean).join('\n').trim() || '(no output)';
      if (code !== 0) {
        resolve({ toolCallId: '', output: JSON.stringify({ stdout: textOutput, stderr: '', exitCode: code }), error: `Command exited with code ${code}` });
      } else {
        resolve({ toolCallId: '', output: JSON.stringify({ stdout: textOutput, stderr: '', exitCode: 0 }) });
      }
    });

    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ toolCallId: '', output: '', error: `Failed to execute command: ${err.message}` });
    });

    child.stdin?.end();
  });
}
