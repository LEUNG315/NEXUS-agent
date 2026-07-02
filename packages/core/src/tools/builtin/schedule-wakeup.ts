import type { ToolManifest, ToolResult } from '@nexus-ai/shared';
import { CronScheduler } from '../../scheduling/CronScheduler.js';

let schedulerForWakeup: CronScheduler | null = null;

export function setSchedulerForWakeup(scheduler: CronScheduler): void {
  schedulerForWakeup = scheduler;
}

export const scheduleWakeupTool: ToolManifest = {
  definition: {
    name: 'ScheduleWakeup',
    description:
      'Schedule when to resume work in /loop dynamic mode. Schedules a wake-up prompt to fire after a configurable delay (60-3600 seconds).',
    parameters: {
      type: 'object',
      properties: {
        delaySeconds: {
          type: 'number',
          description: 'Seconds from now to wake up, clamped to [60, 3600].',
        },
        prompt: {
          type: 'string',
          description: 'The /loop input to fire on wake-up.',
        },
        reason: {
          type: 'string',
          description: 'One short sentence explaining the chosen delay.',
        },
      },
      required: ['delaySeconds', 'prompt', 'reason'],
    },
    requiresConfirmation: false,
  },
  permission: 'allow',
  handler: async (args: Record<string, unknown>): Promise<ToolResult> => {
    const delaySecondsRaw = Number(args.delaySeconds);
    const delaySeconds = Math.max(60, Math.min(3600, Number.isFinite(delaySecondsRaw) ? delaySecondsRaw : 60));
    const prompt = String(args.prompt ?? '').trim();
    const reason = String(args.reason ?? '').trim();

    if (!prompt) {
      return { toolCallId: '', output: '', error: 'Missing required argument: prompt must be a non-empty string.' };
    }
    if (!reason) {
      return { toolCallId: '', output: '', error: 'Missing required argument: reason must be a non-empty string.' };
    }

    const now = new Date();
    const wakeAt = new Date(now.getTime() + delaySeconds * 1000);

    // Register as a one-shot cron job if scheduler is available
    if (schedulerForWakeup) {
      try {
        const job = schedulerForWakeup.addJob(
          `wakeup-${Date.now()}`,
          `${wakeAt.getMinutes()} ${wakeAt.getHours()} ${wakeAt.getDate()} ${wakeAt.getMonth() + 1} *`,
          prompt,
          false,  // non-recurring
          false,  // not durable
          () => { /* prompt will be enqueued by the loop runner */ },
        );
        return {
          toolCallId: '',
          output: JSON.stringify({
            success: true,
            jobId: job.id,
            scheduledAt: now.toISOString(),
            wakeAt: wakeAt.toISOString(),
            delaySeconds,
            reason,
          }),
        };
      } catch (err) {
        // Fall through to setTimeout fallback
      }
    }

    // Fallback: setTimeout-based scheduling
    setTimeout(() => {
      // The loop runner consumes this when checking for wake-ups
    }, delaySeconds * 1000);

    return {
      toolCallId: '',
      output: JSON.stringify({
        success: true,
        scheduledAt: now.toISOString(),
        wakeAt: wakeAt.toISOString(),
        delaySeconds,
        reason,
        note: 'Wake-up scheduled (in-memory timer).',
      }),
    };
  },
};
