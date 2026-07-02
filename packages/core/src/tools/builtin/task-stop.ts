import type { ToolManifest, ToolResult } from '@nexus-ai/shared';
import { getBackgroundTaskTracker } from '../BackgroundTaskTracker.js';

export const taskStopTool: ToolManifest = {
  definition: {
    name: 'TaskStop',
    description:
      'Stop a running background task by its ID. Sends SIGTERM to the child process.',
    parameters: {
      type: 'object',
      properties: {
        task_id: {
          type: 'string',
          description: 'The ID of the background task to stop.',
        },
      },
      required: ['task_id'],
    },
    requiresConfirmation: false,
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

    if (task.status !== 'running') {
      return {
        toolCallId: '',
        output: JSON.stringify({
          taskId,
          stopped: false,
          reason: `Task is already ${task.status}`,
        }),
      };
    }

    const stopped = tracker.stop(taskId);
    return {
      toolCallId: '',
      output: JSON.stringify({
        taskId,
        stopped,
        message: stopped ? 'Task stopped successfully' : 'Failed to stop task',
      }),
    };
  },
};
