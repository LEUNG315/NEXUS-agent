import type { ToolManifest, ToolResult } from '@nexus-ai/shared';
import { getBackgroundTaskTracker } from '../BackgroundTaskTracker.js';

/** Module-level shell output buffer — populated by the bash tool. */
const shellOutputs = new Map<string, { stdout: string; stderr: string; running: boolean; cmd: string }>();

export function recordShellStart(shellId: string, cmd: string): void {
  shellOutputs.set(shellId, { stdout: '', stderr: '', running: true, cmd });
}

export function recordShellOutput(shellId: string, stdout: string, stderr: string, running: boolean): void {
  shellOutputs.set(shellId, { stdout, stderr, running, cmd: shellOutputs.get(shellId)?.cmd ?? '' });
}

export function getShellOutput(shellId: string): { stdout: string; stderr: string; running: boolean; cmd: string } | undefined {
  return shellOutputs.get(shellId);
}

export const bashOutputTool: ToolManifest = {
  definition: {
    name: 'BashOutput',
    description: 'Read the stdout and stderr output of a running background bash shell command. The shell_id can be found from the bash tool response when the command was started in the background.',
    parameters: {
      type: 'object',
      properties: {
        shell_id: {
          type: 'string',
          description: 'The ID of the background shell to read output from.',
        },
        filter: {
          type: 'string',
          description: 'Optional regex filter to apply to the output.',
        },
      },
      required: ['shell_id'],
    },
    requiresConfirmation: false,
    timeout: 10000,
  },
  permission: 'allow',
  handler: async (args: Record<string, unknown>): Promise<ToolResult> => {
    const shellId = String(args.shell_id ?? '');
    if (!shellId) return { toolCallId: '', output: '', error: 'shell_id is required' };

    // Try BackgroundTaskTracker first, then shell registry
    const tracker = getBackgroundTaskTracker();
    const task = tracker.get(shellId);
    if (task) {
      return {
        toolCallId: '',
        output: JSON.stringify({ taskId: task.taskId, status: task.status, stdout: task.stdout.slice(0, 50000), stderr: task.stderr.slice(0, 10000), exitCode: task.exitCode }),
      };
    }

    const shell = shellOutputs.get(shellId);
    if (!shell) return { toolCallId: '', output: `Shell ${shellId} not found. It may have already completed.` };

    let text = shell.stdout + (shell.stderr ? '\n[stderr]\n' + shell.stderr : '');
    const filter = args.filter ? String(args.filter) : '';
    if (filter) {
      try { const re = new RegExp(filter); text = text.split('\n').filter(line => re.test(line)).join('\n'); } catch { /* pass-through */ }
    }

    return { toolCallId: '', output: `[${shell.running ? 'running' : 'completed'}] Shell ${shellId}:\n${text.slice(-10000)}` };
  },
};
