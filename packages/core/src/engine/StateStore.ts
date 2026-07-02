// StateStore — explicit persistent state for Nexus sessions
// All state lives in .nexus/state/ as JSON files, one per domain.
// Cross-session recoverable, crash-safe (atomic writes).

import { mkdirSync, writeFileSync, readFileSync, existsSync, renameSync } from 'node:fs';
import { resolve } from 'node:path';

export interface TodoItem {
  id: string;
  content: string;
  status: 'pending' | 'in_progress' | 'completed' | 'cancelled';
  createdAt: string;
  updatedAt: string;
  dependencies?: string[]; // IDs of tasks this depends on
}

export interface PlanState {
  id: string;
  title: string;
  task: string;
  steps: Array<{ id: string; description: string; status: 'pending' | 'in_progress' | 'completed'; dependsOn?: string[] }>;
  status: 'draft' | 'approved' | 'executing' | 'completed' | 'rejected';
  createdAt: string;
  updatedAt: string;
}

export interface PendingApproval {
  toolName: string;
  toolArgs: Record<string, unknown>;
  toolId: string;
  createdAt: string;
}

export interface AgentTask {
  agentId: string;
  agentType: string;
  status: 'running' | 'completed' | 'failed';
  prompt: string;
  startedAt: string;
  completedAt?: string;
  result?: string;
}

export interface SessionState {
  todoList: TodoItem[];
  activePlan: PlanState | null;
  pendingApprovals: PendingApproval[];
  agentTasks: AgentTask[];
  lastCheckpointId: string | null;
  compactCount: number;
  lastActivity: string;
}

export class StateStore {
  private stateDir: string;

  constructor(baseDir = process.cwd()) {
    this.stateDir = resolve(baseDir, '.nexus', 'state');
    mkdirSync(this.stateDir, { recursive: true });
  }

  // ── Todo ────────────────────────────────────────────────

  getTodoList(): TodoItem[] {
    return this.readJSON('todos.json', []);
  }

  saveTodoList(items: TodoItem[]): void {
    // Sort: pending first, then in_progress, completed/cancelled last
    const order = { pending: 0, in_progress: 1, completed: 2, cancelled: 3 };
    items.sort((a, b) => (order[a.status] ?? 4) - (order[b.status] ?? 4));
    this.writeJSON('todos.json', items);
  }

  addTodo(content: string, dependencies?: string[]): TodoItem {
    const todos = this.getTodoList();
    const item: TodoItem = {
      id: crypto.randomUUID(),
      content,
      status: 'pending',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      dependencies,
    };
    todos.push(item);
    this.saveTodoList(todos);
    return item;
  }

  updateTodo(id: string, updates: Partial<Pick<TodoItem, 'content' | 'status'>>): TodoItem | null {
    const todos = this.getTodoList();
    const idx = todos.findIndex(t => t.id === id);
    if (idx === -1) return null;
    todos[idx] = { ...todos[idx], ...updates, updatedAt: new Date().toISOString() };
    this.saveTodoList(todos);
    return todos[idx];
  }

  // ── Plan ────────────────────────────────────────────────

  getActivePlan(): PlanState | null {
    return this.readJSON('plan.json', null);
  }

  savePlan(plan: PlanState): void {
    plan.updatedAt = new Date().toISOString();
    this.writeJSON('plan.json', plan);
    this.touchActivity();
  }

  clearPlan(): void {
    this.writeJSON('plan.json', null);
  }

  // ── Approvals ───────────────────────────────────────────

  getPendingApprovals(): PendingApproval[] {
    return this.readJSON('approvals.json', []);
  }

  addPendingApproval(approval: PendingApproval): void {
    const approvals = this.getPendingApprovals();
    approvals.push(approval);
    this.writeJSON('approvals.json', approvals);
  }

  removePendingApproval(toolId: string): void {
    const approvals = this.getPendingApprovals().filter(a => a.toolId !== toolId);
    this.writeJSON('approvals.json', approvals);
  }

  // ── Agent tasks ─────────────────────────────────────────

  getAgentTasks(): AgentTask[] {
    return this.readJSON('agents.json', []);
  }

  addAgentTask(task: AgentTask): void {
    const tasks = this.getAgentTasks();
    tasks.push(task);
    this.writeJSON('agents.json', tasks);
  }

  updateAgentTask(agentId: string, updates: Partial<AgentTask>): void {
    const tasks = this.getAgentTasks();
    const idx = tasks.findIndex(t => t.agentId === agentId);
    if (idx !== -1) {
      tasks[idx] = { ...tasks[idx], ...updates };
      this.writeJSON('agents.json', tasks);
    }
  }

  // ── Full state snapshot ─────────────────────────────────

  getFullState(): SessionState {
    return {
      todoList: this.getTodoList(),
      activePlan: this.getActivePlan(),
      pendingApprovals: this.getPendingApprovals(),
      agentTasks: this.getAgentTasks(),
      lastCheckpointId: this.readJSON<{ id?: string }>('checkpoint.json', {}).id ?? null,
      compactCount: this.readJSON<{ compactCount?: number }>('stats.json', {}).compactCount ?? 0,
      lastActivity: this.readJSON<{ lastActivity?: string }>('stats.json', {}).lastActivity ?? new Date().toISOString(),
    };
  }

  restoreFullState(state: SessionState): void {
    this.saveTodoList(state.todoList);
    if (state.activePlan) this.savePlan(state.activePlan);
    else this.clearPlan();
    this.writeJSON('approvals.json', state.pendingApprovals);
    this.writeJSON('agents.json', state.agentTasks);
    this.writeJSON('checkpoint.json', { id: state.lastCheckpointId });
    this.writeJSON('stats.json', { compactCount: state.compactCount, lastActivity: state.lastActivity });
  }

  // ── Activity tracking ───────────────────────────────────

  touchActivity(): void {
    const stats: Record<string, unknown> = this.readJSON('stats.json', {});
    stats.lastActivity = new Date().toISOString();
    this.writeJSON('stats.json', stats);
  }

  incrementCompactCount(): number {
    const stats: Record<string, unknown> = this.readJSON('stats.json', {});
    stats.compactCount = ((stats.compactCount as number) ?? 0) + 1;
    this.writeJSON('stats.json', stats);
    return stats.compactCount as number;
  }

  // ── Checkpoint tracking ─────────────────────────────────

  setLastCheckpoint(id: string): void {
    this.writeJSON('checkpoint.json', { id, ts: new Date().toISOString() });
  }

  getLastCheckpoint(): { id: string; ts: string } | null {
    return this.readJSON('checkpoint.json', null);
  }

  // ── Private helpers ─────────────────────────────────────

  private readJSON<T>(filename: string, fallback: T): T {
    try {
      const path = resolve(this.stateDir, filename);
      if (!existsSync(path)) return fallback;
      const content = readFileSync(path, 'utf-8');
      const parsed = JSON.parse(content);
      return parsed !== null ? parsed : fallback;
    } catch {
      return fallback;
    }
  }

  private writeJSON(filename: string, data: unknown): void {
    try {
      const path = resolve(this.stateDir, filename);
      if (data === null || data === undefined) {
        // Write empty array instead of null to keep files valid JSON
        writeFileSync(path, '[]', 'utf-8');
      } else {
        // Atomic write: write to temp, then rename
        const tmp = path + '.tmp';
        writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf-8');
        renameSync(tmp, path);
      }
    } catch { /* best-effort */ }
  }
}

// Module singleton
let instance: StateStore | null = null;
export function getStateStore(): StateStore {
  if (!instance) instance = new StateStore();
  return instance;
}
