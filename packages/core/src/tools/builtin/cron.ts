import { randomUUID } from 'node:crypto';
import type { ToolManifest, ToolResult } from '@nexus-ai/shared';
import { CronScheduler } from '../../scheduling/CronScheduler.js';

// Module-level scheduler instance — shared across all cron tools
let schedulerInstance: CronScheduler | null = null;

export function getCronScheduler(): CronScheduler {
  if (!schedulerInstance) {
    schedulerInstance = new CronScheduler();
  }
  return schedulerInstance;
}

export function setCronScheduler(scheduler: CronScheduler): void {
  schedulerInstance = scheduler;
}

export const cronCreateTool: ToolManifest = {
  definition: {
    name: 'cron-create',
    description:
      'Create a new cron job that fires a prompt on the given schedule. Supports standard 5-field cron (minute hour dom month dow).',
    parameters: {
      type: 'object',
      properties: {
        name: {
          type: 'string',
          description: 'A name for the cron job.',
        },
        schedule: {
          type: 'string',
          description: 'Standard 5-field cron expression: minute hour dom month dow.',
        },
        prompt: {
          type: 'string',
          description: 'The prompt to enqueue when the cron fires.',
        },
        recurring: {
          type: 'boolean',
          description: 'Whether the job should repeat (default true).',
        },
        durable: {
          type: 'boolean',
          description: 'Whether to persist the job to .nexus/cron/jobs.json (default false).',
        },
      },
      required: ['name', 'schedule', 'prompt'],
    },
    requiresConfirmation: false,
  },
  permission: 'allow',
  handler: async (args: Record<string, unknown>): Promise<ToolResult> => {
    const name = String(args.name ?? '').trim();
    const schedule = String(args.schedule ?? '').trim();
    const prompt = String(args.prompt ?? '').trim();

    if (!name || !schedule || !prompt) {
      return {
        toolCallId: '',
        output: '',
        error: 'Missing required arguments: name, schedule, prompt are all required.',
      };
    }

    const recurring = args.recurring !== undefined ? Boolean(args.recurring) : true;
    const durable = args.durable !== undefined ? Boolean(args.durable) : false;

    try {
      const scheduler = getCronScheduler();
      const job = scheduler.addJob(name, schedule, prompt, recurring, durable, () => {
        // When the job fires, the scheduler handles tracking; the prompt is available
        // for external consumers via the job object
      });

      return {
        toolCallId: '',
        output: JSON.stringify(job),
      };
    } catch (err) {
      return {
        toolCallId: '',
        output: '',
        error: `Failed to create cron job: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  },
};

export const cronListTool: ToolManifest = {
  definition: {
    name: 'cron-list',
    description: 'List all registered cron jobs.',
    parameters: {
      type: 'object',
      properties: {},
      required: [],
    },
    requiresConfirmation: false,
  },
  permission: 'allow',
  handler: async (_args: Record<string, unknown>): Promise<ToolResult> => {
    const scheduler = getCronScheduler();
    const jobs = scheduler.listJobs();

    return {
      toolCallId: '',
      output: JSON.stringify(jobs),
    };
  },
};

export const cronDeleteTool: ToolManifest = {
  definition: {
    name: 'cron-delete',
    description: 'Delete a cron job by ID.',
    parameters: {
      type: 'object',
      properties: {
        id: {
          type: 'string',
          description: 'The ID of the cron job to delete.',
        },
      },
      required: ['id'],
    },
    requiresConfirmation: false,
  },
  permission: 'allow',
  handler: async (args: Record<string, unknown>): Promise<ToolResult> => {
    const id = String(args.id ?? '').trim();

    if (!id) {
      return {
        toolCallId: '',
        output: '',
        error: 'Missing required argument: id',
      };
    }

    const scheduler = getCronScheduler();
    const removed = scheduler.removeJob(id);

    if (!removed) {
      return {
        toolCallId: '',
        output: '',
        error: `Cron job not found: ${id}`,
      };
    }

    return {
      toolCallId: '',
      output: JSON.stringify({ deleted: true, id }),
    };
  },
};
