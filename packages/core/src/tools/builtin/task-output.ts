import type { ToolManifest, ToolResult } from '@nexus-ai/shared';
import { getBackgroundTaskTracker } from '../BackgroundTaskTracker.js';

export const taskOutputTool: ToolManifest = {
  definition: {
    name: 'TaskOutput',
    description:
      'Retrieve output from a running or completed background task. Returns stdout, stderr, status, and exit code.',
    parameters: {
      type: 'object',
      properties: {
        task_id: {
          type: 'string',
          description: 'The ID of the background task to retrieve output from.',
        },
        block: {
          type: 'boolean',
          description: 'Whether to block until the task completes (default: true).',
        },
        timeout: {
          type: 'number',
          description: 'Maximum time to wait in milliseconds (default: 30000).',
        },
      },
      required: ['task_id'],
    },
    requiresConfirmation: false,
    timeout: 60000,
  },
  permission: 'allow',
  handler: async (args: Record<string, unknown>): Promise<ToolResult> => {
    const taskId = String(args.task_id ?? '').trim();
    if (!taskId) {
      return { toolCallId: '', output: '', error: 'Missing required argument: task_id' };
    }

    const tracker = getBackgroundTaskTracker();
    const task = tracker.get(taskId);

    if (!task) {
      return {
        toolCallId: '',
        output: JSON.stringify({ error: `Task not found: ${taskId}` }),
      };
    }

    const shouldBlock = args.block !== false;
    const timeoutMs = (args.timeout as number) ?? 30000;

    if (shouldBlock && task.status === 'running') {
      await new Promise<void>((resolve) => {
        const check = setInterval(() => {
          if (task.status !== 'running') {
            clearInterval(check);
            resolve();
          }
        }, 200);
        setTimeout(() => {
          clearInterval(check);
          resolve();
        }, timeoutMs);
      });
    }

    return {
      toolCallId: '',
      output: JSON.stringify({
        taskId: task.taskId,
        status: task.status,
        stdout: task.stdout.slice(0, 50000),
        stderr: task.stderr.slice(0, 10000),
        exitCode: task.exitCode,
        duration: (task.endTime ?? Date.now()) - task.startTime,
      }),
    };
  },
};
