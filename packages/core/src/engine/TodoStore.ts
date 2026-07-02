// TodoStore — high-level todo management aligned with CC's TaskCreate/TaskUpdate tools
// Built on StateStore. Handles todo lifecycle including dependency DAG validation
// and Plan↔Todo bidirectional sync.

import { getStateStore, type TodoItem, type PlanState } from './StateStore.js';

export interface TodoListStatus {
  total: number;
  pending: number;
  inProgress: number;
  completed: number;
  cancelled: number;
  blocked: number; // has unmet dependencies
}

export interface PlanTodoView {
  plan: PlanState | null;
  todos: TodoItem[];
  status: TodoListStatus;
  stepCoverage: Array<{ stepId: string; stepDesc: string; stepStatus: string; linkedTodos: TodoItem[] }>;
}

export class TodoStore {
  state = getStateStore();

  getContext(): string {
    const todos = this.state.getTodoList();
    if (todos.length === 0) return '';

    const lines: string[] = [];
    lines.push(`## Active Tasks (${todos.length})`);
    for (const t of todos) {
      const icon = t.status === 'completed' ? '✓' : t.status === 'in_progress' ? '►' : t.status === 'cancelled' ? '✗' : '○';
      lines.push(`${icon} ${t.content}`);
      if (t.dependencies && t.dependencies.length > 0) {
        const deps = t.dependencies.map(d => {
          const dep = todos.find(x => x.id === d);
          return dep ? dep.content.slice(0, 40) : d.slice(0, 8);
        });
        lines.push(`  depends on: ${deps.join(', ')}`);
      }
    }
    return lines.join('\n');
  }

  getStatus(): TodoListStatus {
    const todos = this.state.getTodoList();
    const blockedTodos = todos.filter(t => {
      if (t.status !== 'pending') return false;
      if (!t.dependencies || t.dependencies.length === 0) return false;
      return t.dependencies.some(d => {
        const dep = todos.find(x => x.id === d);
        return dep && dep.status !== 'completed';
      });
    });
    return {
      total: todos.length,
      pending: todos.filter(t => t.status === 'pending').length,
      inProgress: todos.filter(t => t.status === 'in_progress').length,
      completed: todos.filter(t => t.status === 'completed').length,
      cancelled: todos.filter(t => t.status === 'cancelled').length,
      blocked: blockedTodos.length,
    };
  }

  /** Get a unified view of plan + todos for the joint /plan command. */
  getPlanTodoView(): PlanTodoView {
    const plan = this.state.getActivePlan();
    const todos = this.state.getTodoList();
    const status = this.getStatus();

    const stepCoverage = (plan?.steps ?? []).map(step => {
      const stepPattern = step.description.slice(0, 30).toLowerCase();
      const linkedTodos = todos.filter(t =>
        t.content.toLowerCase().includes(stepPattern) ||
        t.content.toLowerCase().includes(step.id.slice(0, 8))
      );
      return { stepId: step.id, stepDesc: step.description, stepStatus: step.status, linkedTodos };
    });

    return { plan, todos, status, stepCoverage };
  }

  /** Sync: when a plan step is marked in_progress, auto-create a corresponding todo. */
  syncPlanStepToTodo(stepId: string): TodoItem | null {
    const plan = this.state.getActivePlan();
    if (!plan) return null;
    const step = plan.steps.find(s => s.id === stepId);
    if (!step) return null;

    // Check if a todo for this step already exists
    const todos = this.state.getTodoList();
    const existing = todos.find(t =>
      t.content.includes(step.description.slice(0, 30)) ||
      t.content.includes(step.id.slice(0, 8))
    );
    if (existing) {
      if (existing.status === 'pending') {
        return this.state.updateTodo(existing.id, { status: 'in_progress' }) ?? existing;
      }
      return existing;
    }

    // Create new todo linked to plan step
    return this.state.addTodo(`[Plan: ${plan.title}] ${step.description}`);
  }

  /** Sync: when all todos for a plan step are completed, update the plan step status. */
  syncTodosToPlanSteps(): PlanState | null {
    const plan = this.state.getActivePlan();
    if (!plan) return null;

    const todos = this.state.getTodoList();
    let changed = false;

    for (const step of plan.steps) {
      if (step.status === 'completed') continue;
      const stepPattern = step.description.slice(0, 30).toLowerCase();
      const linkedTodos = todos.filter(t =>
        t.content.toLowerCase().includes(stepPattern) ||
        t.content.toLowerCase().includes(step.id.slice(0, 8))
      );
      if (linkedTodos.length > 0 && linkedTodos.every(t => t.status === 'completed')) {
        step.status = 'completed';
        changed = true;
      }
    }

    // Check if all steps are done
    if (plan.steps.every(s => s.status === 'completed') && plan.status === 'executing') {
      plan.status = 'completed';
      changed = true;
    }

    if (changed) {
      this.state.savePlan(plan);
    }

    return plan;
  }

  /** Find next actionable task (pending, no unmet dependencies). */
  getNextActionable(): TodoItem | null {
    const todos = this.state.getTodoList();
    const completed = new Set(todos.filter(t => t.status === 'completed').map(t => t.id));
    for (const t of todos) {
      if (t.status !== 'pending') continue;
      if (!t.dependencies || t.dependencies.every(d => completed.has(d))) {
        return t;
      }
    }
    return null;
  }

  /** Add a task with optional dependencies (by task content prefix match). */
  add(content: string, dependsOnContent?: string[]): TodoItem {
    const todos = this.state.getTodoList();
    const dependencies: string[] = [];
    if (dependsOnContent) {
      for (const prefix of dependsOnContent) {
        const match = todos.find(t => t.content.startsWith(prefix));
        if (match) dependencies.push(match.id);
      }
    }
    return this.state.addTodo(content, dependencies.length > 0 ? dependencies : undefined);
  }

  update(id: string, updates: Partial<Pick<TodoItem, 'content' | 'status'>>): TodoItem | null {
    const result = this.state.updateTodo(id, updates);
    // After updating a todo, sync plan steps
    if (result && updates.status === 'completed') {
      this.syncTodosToPlanSteps();
    }
    return result;
  }
}

export function getTodoStore(): TodoStore {
  return new TodoStore();
}
