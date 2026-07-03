// @ts-nocheck
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile, readdir, stat } from 'node:fs/promises';
import { resolve, basename } from 'node:path';
import type { ToolManifest, ToolResult, Plan, PlanStep } from '@nexus-ai/shared';
import { getTodoStore } from '../../engine/TodoStore.js';
import { getStateStore } from '../../engine/StateStore.js';

const PLANS_DIR = resolve(process.cwd(), '.nexus', 'plans');

function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80) || 'untitled';
}

function formatPlanAsMarkdown(plan: Plan): string {
  const lines: string[] = [];
  lines.push(`# Plan: ${plan.title}`);
  lines.push(`## Task`);
  lines.push(`${plan.task}`);
  lines.push(`## Steps`);
  for (let i = 0; i < plan.steps.length; i++) {
    const checkbox = plan.steps[i].status === 'completed' ? 'x' : ' ';
    lines.push(`${i + 1}. [${checkbox}] ${plan.steps[i].description}`);
  }
  lines.push(`## Status: ${plan.status}`);
  return lines.join('\n') + '\n';
}

function parsePlanFromMarkdown(markdown: string, slug: string): Plan | null {
  const lines = markdown.split('\n');
  let title = '';
  let task = '';
  const steps: PlanStep[] = [];
  let status: Plan['status'] = 'draft';
  let inSteps = false;

  for (const line of lines) {
    if (line.startsWith('# Plan: ')) {
      title = line.slice('# Plan: '.length).trim();
    } else if (line.startsWith('## Task')) {
      // next non-empty, non-heading line is the task
      continue;
    } else if (line.startsWith('## Steps')) {
      inSteps = true;
      continue;
    } else if (line.startsWith('## Status:')) {
      inSteps = false;
      const raw = line.slice('## Status:'.length).trim();
      if (['draft', 'approved', 'executing', 'completed', 'rejected'].includes(raw)) {
        status = raw as Plan['status'];
      }
    } else if (inSteps && /^\d+\.\s*\[.?\].*/.test(line)) {
      const match = line.match(/^\d+\.\s*\[(.)\]\s*(.*)/);
      if (match) {
        const stepStatus: PlanStep['status'] = match[1] === 'x' ? 'completed' : 'pending';
        steps.push({
          id: randomUUID(),
          description: match[2].trim(),
          files: [],
          status: stepStatus,
        });
      }
    } else if (!task && line.trim() && !line.startsWith('#')) {
      // capture first non-empty non-heading line as task after ## Task
      const taskIndex = lines.indexOf('## Task');
      if (taskIndex >= 0) {
        const currentIndex = lines.indexOf(line);
        if (currentIndex > taskIndex && currentIndex < lines.indexOf('## Steps', taskIndex)) {
          task = line.trim();
        }
      }
    }
  }

  if (!title) return null;

  return {
    id: slug,
    title,
    task,
    steps,
    createdAt: '',
    updatedAt: '',
    status,
  };
}

async function getCurrentPlanSlug(): Promise<string | null> {
  try {
    await mkdir(PLANS_DIR, { recursive: true });
    const entries = await readdir(PLANS_DIR);
    for (const entry of entries) {
      if (entry.endsWith('.md')) {
        // Return the first plan file (there should only be one active)
        return entry.replace(/\.md$/, '');
      }
    }
    return null;
  } catch {
    return null;
  }
}

export const enterPlanModeTool: ToolManifest = {
  definition: {
    name: 'enter-plan-mode',
    description:
      'Create a new plan with steps. Writes the plan to .nexus/plans/{slug}.md and returns the plan as JSON.',
    parameters: {
      type: 'object',
      properties: {
        task: {
          type: 'string',
          description: 'The task description for the plan.',
        },
        files: {
          type: 'array',
          description: 'Optional list of files to include in the plan.',
        },
      },
      required: ['task'],
    },
    requiresConfirmation: false,
  },
  permission: 'allow',
  handler: async (args: Record<string, unknown>): Promise<ToolResult> => {
    const task = String(args.task ?? '').trim();

    if (!task) {
      return {
        toolCallId: '',
        output: '',
        error: 'Missing required argument: task',
      };
    }

    const files = Array.isArray(args.files) ? args.files.map(String) : [];
    const now = new Date().toISOString();
    const slug = slugify(task);
    const title = task.length > 60 ? task.slice(0, 60) + '...' : task;

    const plan: Plan = {
      id: slug,
      title,
      task: task,
      steps: [
        {
          id: randomUUID(),
          description: task,
          files,
          status: 'pending',
        },
      ],
      createdAt: now,
      updatedAt: now,
      status: 'draft',
    };

    const markdown = formatPlanAsMarkdown(plan);

    try {
      await mkdir(PLANS_DIR, { recursive: true });
      await writeFile(resolve(PLANS_DIR, `${slug}.md`), markdown, 'utf-8');

      // Sync to StateStore so Plan↔Todo linkage has access
      const stateStore = getStateStore();
      stateStore.savePlan({
        id: slug,
        title,
        task,
        steps: plan.steps.map(s => ({ id: s.id, description: s.description, status: s.status })),
        status: 'draft',
        createdAt: now,
        updatedAt: now,
      });

      // Auto-create todo for the first step
      getTodoStore().syncPlanStepToTodo(plan.steps[0].id);

      return {
        toolCallId: '',
        output: JSON.stringify(plan),
      };
    } catch (err) {
      return {
        toolCallId: '',
        output: '',
        error: `Failed to write plan: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  },
};

export const exitPlanModeTool: ToolManifest = {
  definition: {
    name: 'exit-plan-mode',
    description:
      'Read the current plan from .nexus/plans/ and return its status.',
    parameters: {
      type: 'object',
      properties: {},
      required: [],
    },
    requiresConfirmation: false,
  },
  permission: 'allow',
  handler: async (_args: Record<string, unknown>): Promise<ToolResult> => {
    try {
      const slug = await getCurrentPlanSlug();

      if (!slug) {
        return {
          toolCallId: '',
          output: JSON.stringify({ status: 'no active plan' }),
        };
      }

      const filePath = resolve(PLANS_DIR, `${slug}.md`);
      const content = await readFile(filePath, 'utf-8');
      const plan = parsePlanFromMarkdown(content, slug);

      if (!plan) {
        return {
          toolCallId: '',
          output: JSON.stringify({ status: 'no active plan' }),
        };
      }

      return {
        toolCallId: '',
        output: JSON.stringify({ id: plan.id, status: plan.status, title: plan.title, steps: plan.steps }),
      };
    } catch (err) {
      return {
        toolCallId: '',
        output: JSON.stringify({ status: 'no active plan' }),
      };
    }
  },
};
