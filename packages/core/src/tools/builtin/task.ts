import { randomUUID } from 'node:crypto';
import type { ToolManifest, ToolResult } from '@nexus-ai/shared';
import { getTodoStore } from '../../engine/TodoStore.js';

interface Task {
  id: string;
  subject: string;
  description: string;
  status: 'pending' | 'in_progress' | 'completed' | 'deleted';
  activeForm?: string;
  dependencies?: string[];    // task IDs this task depends on
  blockedBy?: string[];        // task IDs blocking this one (set via TaskUpdate)
  blocks?: string[];           // task IDs this task blocks (set via TaskUpdate)
  metadata?: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

const tasks = new Map<string, Task>();

function formatTask(task: Task): Record<string, unknown> {
  const result: Record<string, unknown> = {
    id: task.id,
    subject: task.subject,
    description: task.description,
    status: task.status,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
  };
  if (task.activeForm) result.activeForm = task.activeForm;
  if (task.dependencies?.length) result.dependencies = task.dependencies;
  if (task.blockedBy?.length) result.blockedBy = task.blockedBy;
  if (task.blocks?.length) result.blocks = task.blocks;
  if (task.metadata && Object.keys(task.metadata).length > 0) result.metadata = task.metadata;
  // Resolve dependency subjects for readability
  if (task.dependencies?.length || task.blockedBy?.length) {
    const depDetails: Array<{ id: string; subject: string; status: string }> = [];
    const allDepIds = [...(task.dependencies ?? []), ...(task.blockedBy ?? [])];
    for (const depId of [...new Set(allDepIds)]) {
      const dep = tasks.get(depId);
      if (dep) depDetails.push({ id: dep.id, subject: dep.subject, status: dep.status });
    }
    if (depDetails.length > 0) result.dependencyDetails = depDetails;
  }
  return result;
}

export const taskCreateTool: ToolManifest = {
  definition: {
    name: 'task-create',
    description:
      'Create a new task for tracking work items. Use this when you need to create a structured task with a subject and optional description. Use activeForm for present-continuous spinner display. All tasks are created with status "pending".',
    parameters: {
      type: 'object',
      properties: {
        subject: {
          type: 'string',
          description: 'A brief, actionable title in imperative form (e.g. "Fix authentication bug in login flow").',
        },
        description: {
          type: 'string',
          description: 'What needs to be done.',
        },
        activeForm: {
          type: 'string',
          description: 'Present continuous form shown in the spinner when the task is in_progress (e.g. "Fixing authentication bug"). If omitted, the spinner shows the subject instead.',
        },
        metadata: {
          type: 'object',
          description: 'Optional metadata: priority (critical/high/medium/low), estimated_duration, files (array of file paths).',
        },
      },
      required: ['subject'],
    },
    requiresConfirmation: false,
  },
  permission: 'allow',
  handler: async (args: Record<string, unknown>): Promise<ToolResult> => {
    const subject = String(args.subject ?? '').trim();

    if (!subject) {
      return {
        toolCallId: '',
        output: '',
        error: 'Missing required argument: subject',
      };
    }

    const now = new Date().toISOString();
    const task: Task = {
      id: randomUUID(),
      subject,
      description: String(args.description ?? ''),
      status: 'pending',
      activeForm: args.activeForm !== undefined ? String(args.activeForm) : undefined,
      metadata: args.metadata !== undefined ? (args.metadata as Record<string, unknown>) : undefined,
      createdAt: now,
      updatedAt: now,
    };

    tasks.set(task.id, task);

    // Sync to TodoStore for cross-session persistence and Plan↔Todo linkage
    getTodoStore().add(subject);

    return {
      toolCallId: '',
      output: JSON.stringify(formatTask(task)),
    };
  },
};

const VALID_STATUSES = ['pending', 'in_progress', 'completed', 'deleted'] as const;

export const taskUpdateTool: ToolManifest = {
  definition: {
    name: 'task-update',
    description:
      'Update an existing task. Change status, subject, description, activeForm, or metadata. Use addBlockedBy and addBlocks to set up dependencies — only the id is required, all other fields are optional and only updated when provided. Use removeBlockedBy to clear a dependency.',
    parameters: {
      type: 'object',
      properties: {
        id: {
          type: 'string',
          description: 'The ID of the task to update.',
        },
        status: {
          type: 'string',
          description: 'New status for the task.',
          enum: ['pending', 'in_progress', 'completed', 'deleted'],
        },
        subject: {
          type: 'string',
          description: 'New subject for the task.',
        },
        description: {
          type: 'string',
          description: 'New description for the task.',
        },
        activeForm: {
          type: 'string',
          description: 'New present-continuous form for spinner display.',
        },
        addBlockedBy: {
          type: 'array',
          description: 'Task IDs that must complete before this task can start.',
          items: { type: 'string' },
        },
        addBlocks: {
          type: 'array',
          description: 'Task IDs that this task blocks (reverse dependencies).',
          items: { type: 'string' },
        },
        removeBlockedBy: {
          type: 'array',
          description: 'Task IDs to remove from the blockedBy list.',
          items: { type: 'string' },
        },
        metadata: {
          type: 'object',
          description: 'Merge metadata keys into the task. Set a key to null to delete it.',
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

    const task = tasks.get(id);

    if (!task) {
      return {
        toolCallId: '',
        output: '',
        error: `Task not found: ${id}`,
      };
    }

    if (args.status !== undefined) {
      const status = String(args.status);
      if (!VALID_STATUSES.includes(status as typeof VALID_STATUSES[number])) {
        return {
          toolCallId: '',
          output: '',
          error: `Invalid status: ${status}. Must be one of: ${VALID_STATUSES.join(', ')}`,
        };
      }
      task.status = status as Task['status'];
      // Sync to TodoStore: find matching todo by subject prefix, update status
      if (status === 'completed' || status === 'in_progress') {
        const todoStore = getTodoStore();
        const todoStatus = status === 'completed' ? 'completed' as const : 'in_progress' as const;
        const todos = todoStore.state.getTodoList();
        const match = todos.find(t => t.content.startsWith(task.subject.slice(0, 30)));
        if (match) {
          todoStore.update(match.id, { status: todoStatus });
        }
      }
    }

    if (args.subject !== undefined) {
      task.subject = String(args.subject);
    }

    if (args.description !== undefined) {
      task.description = String(args.description);
    }

    if (args.activeForm !== undefined) {
      task.activeForm = args.activeForm === null ? undefined : String(args.activeForm);
    }

    // Dependency management (CC parity: blocks/blockedBy)
    if (args.addBlockedBy !== undefined && Array.isArray(args.addBlockedBy)) {
      task.blockedBy = [...new Set([...(task.blockedBy ?? []), ...(args.addBlockedBy as string[])])];
      task.dependencies = task.blockedBy;
      // Set reverse links
      for (const depId of (args.addBlockedBy as string[])) {
        const dep = tasks.get(depId);
        if (dep) {
          dep.blocks = [...new Set([...(dep.blocks ?? []), task.id])];
        }
      }
    }

    if (args.addBlocks !== undefined && Array.isArray(args.addBlocks)) {
      task.blocks = [...new Set([...(task.blocks ?? []), ...(args.addBlocks as string[])])];
      // Set reverse links
      for (const blockedId of (args.addBlocks as string[])) {
        const blocked = tasks.get(blockedId);
        if (blocked) {
          blocked.blockedBy = [...new Set([...(blocked.blockedBy ?? []), task.id])];
          blocked.dependencies = blocked.blockedBy;
        }
      }
    }

    if (args.removeBlockedBy !== undefined && Array.isArray(args.removeBlockedBy)) {
      const toRemove = new Set(args.removeBlockedBy as string[]);
      task.blockedBy = (task.blockedBy ?? []).filter(d => !toRemove.has(d));
      task.dependencies = task.blockedBy;
      // Clear reverse links
      for (const depId of toRemove) {
        const dep = tasks.get(depId);
        if (dep?.blocks) {
          dep.blocks = dep.blocks.filter(b => b !== task.id);
        }
      }
    }

    if (args.metadata !== undefined) {
      const incoming = args.metadata as Record<string, unknown>;
      task.metadata = task.metadata ?? {};
      for (const [key, value] of Object.entries(incoming)) {
        if (value === null) {
          delete task.metadata[key];
        } else {
          task.metadata[key] = value;
        }
      }
      if (Object.keys(task.metadata).length === 0) task.metadata = undefined;
    }

    task.updatedAt = new Date().toISOString();

    return {
      toolCallId: '',
      output: JSON.stringify(formatTask(task)),
    };
  },
};

export const taskGetTool: ToolManifest = {
  definition: {
    name: 'task-get',
    description: 'Get a single task by its ID. Returns the task details or an error if not found.',
    parameters: {
      type: 'object',
      properties: {
        id: {
          type: 'string',
          description: 'The ID of the task to retrieve.',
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

    const task = tasks.get(id);

    if (!task) {
      return {
        toolCallId: '',
        output: '',
        error: `Task not found: ${id}`,
      };
    }

    return {
      toolCallId: '',
      output: JSON.stringify(formatTask(task)),
    };
  },
};

export const taskListTool: ToolManifest = {
  definition: {
    name: 'task-list',
    description:
      'List all tasks, optionally filtered by status. Returns an array of matching tasks with dependency details. The summary includes counts per status and number of blocked tasks.',
    parameters: {
      type: 'object',
      properties: {
        status: {
          type: 'string',
          description: 'Optional status filter. Only tasks with this status are returned.',
          enum: ['pending', 'in_progress', 'completed', 'deleted'],
        },
      },
      required: [],
    },
    requiresConfirmation: false,
  },
  permission: 'allow',
  handler: async (args: Record<string, unknown>): Promise<ToolResult> => {
    let results = Array.from(tasks.values());

    if (args.status !== undefined) {
      const status = String(args.status);
      if (!VALID_STATUSES.includes(status as typeof VALID_STATUSES[number])) {
        return {
          toolCallId: '',
          output: '',
          error: `Invalid status: ${status}. Must be one of: ${VALID_STATUSES.join(', ')}`,
        };
      }
      results = results.filter((t) => t.status === status);
    }

    const nonDeleted = results.filter(t => t.status !== 'deleted');
    const blocked = nonDeleted.filter(t =>
      (t.blockedBy && t.blockedBy.length > 0) &&
      t.blockedBy.some(depId => {
        const dep = tasks.get(depId);
        return dep && dep.status !== 'completed';
      })
    );

    return {
      toolCallId: '',
      output: JSON.stringify({
        tasks: results.map(formatTask),
        count: results.length,
        summary: {
          total: nonDeleted.length,
          pending: nonDeleted.filter(t => t.status === 'pending').length,
          in_progress: nonDeleted.filter(t => t.status === 'in_progress').length,
          completed: nonDeleted.filter(t => t.status === 'completed').length,
          blocked: blocked.length,
        },
      }),
    };
  },
};

// ── TodoWrite (CC parity) ──────────────────────────────────
export const todoWriteTool: ToolManifest = {
  definition: {
    name: 'TodoWrite',
    description: 'Write or merge the full task list. Use to manage your own task tracking — create, update, complete, or delete tasks in one atomic operation. merge=false replaces all, merge=true upserts by matching subject.',
    parameters: {
      type: 'object',
      properties: {
        todos: { type: 'array', description: 'Todo items array. Each item: {subject, description?, status?}' },
        merge: { type: 'boolean', description: 'Merge by subject (default: false = replace all)' },
      },
      required: ['todos'],
    },
    requiresConfirmation: false,
    timeout: 10000,
  },
  permission: 'allow',
  handler: async (args: Record<string, unknown>): Promise<ToolResult> => {
    const incoming = (args.todos as Array<{ subject: string; description?: string; status?: string }>) ?? [];
    const merge = args.merge === true;
    if (merge) {
      for (const item of incoming) {
        const existing = [...tasks.values()].find(t => t.subject === item.subject);
        if (existing) {
          if (item.description !== undefined) existing.description = item.description;
          if (item.status) { if (item.status === 'deleted') { tasks.delete(existing.id); continue; } existing.status = item.status as Task['status']; }
          existing.updatedAt = new Date().toISOString();
        } else if (item.status !== 'deleted') {
          const id = randomUUID(); const now = new Date().toISOString();
          tasks.set(id, { id, subject: item.subject, description: item.description ?? '', status: (item.status as Task['status']) ?? 'pending', createdAt: now, updatedAt: now });
        }
      }
    } else {
      tasks.clear();
      for (const item of incoming) {
        if (item.status === 'deleted') continue;
        const id = randomUUID(); const now = new Date().toISOString();
        tasks.set(id, { id, subject: item.subject, description: item.description ?? '', status: (item.status as Task['status']) ?? 'pending', createdAt: now, updatedAt: now });
      }
    }
    const all = [...tasks.values()].filter(t => t.status !== 'deleted');
    return { toolCallId: '', output: JSON.stringify({ todos: all.map(formatTask), count: all.length, byStatus: { pending: all.filter(t => t.status === 'pending').length, in_progress: all.filter(t => t.status === 'in_progress').length, completed: all.filter(t => t.status === 'completed').length } }) };
  },
};

// TaskDelete — dedicated tool matching CC's interface (thin wrapper over TaskUpdate status=deleted)
export const taskDeleteTool: ToolManifest = {
  definition: {
    name: 'TaskDelete',
    description: 'Delete a task by its ID. Removes the task from the task list entirely. Use this when a task is no longer needed.',
    parameters: {
      type: 'object',
      properties: {
        id: {
          type: 'string',
          description: 'The ID of the task to delete.',
        },
      },
      required: ['id'],
    },
    requiresConfirmation: false,
    timeout: 5000,
  },
  permission: 'allow',
  handler: async (args: Record<string, unknown>): Promise<ToolResult> => {
    const id = String(args.id ?? '');
    if (!id) return { toolCallId: '', output: '', error: 'id is required' };
    const task = tasks.get(id);
    if (!task) return { toolCallId: '', output: `Task "${id}" not found.` };
    tasks.delete(id);
    return { toolCallId: '', output: `Task "${task.subject}" deleted.` };
  },
};
