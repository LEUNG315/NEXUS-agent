import type { ToolManifest, ToolResult } from '@nexus-ai/shared';
import { getBackgroundTaskTracker } from '../BackgroundTaskTracker.js';
import { getShellOutput, recordShellOutput } from './bash-output.js';

export const killBashCommandTool: ToolManifest = {
  definition: {
    name: 'KillBashCommand',
    description: 'Kill a running background bash shell command by its shell_id. The shell_id can be found from the bash tool response or from BashOutput.',
    parameters: {
      type: 'object',
      properties: {
        shell_id: {
          type: 'string',
          description: 'The ID of the background shell to kill.',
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

    // Try BackgroundTaskTracker first
    const tracker = getBackgroundTaskTracker();
    const task = tracker.get(shellId);
    if (task) {
      const killed = tracker.stop(shellId);
      return { toolCallId: '', output: killed ? `Killed task ${shellId}.` : `Task ${shellId} could not be killed.` };
    }

    const shell = getShellOutput(shellId);
    if (!shell) return { toolCallId: '', output: `Shell ${shellId} not found or already completed.` };
    if (!shell.running) return { toolCallId: '', output: `Shell ${shellId} is not running.` };

    recordShellOutput(shellId, shell.stdout, shell.stderr, false);
    return { toolCallId: '', output: `Killed shell ${shellId}.` };
  },
};
