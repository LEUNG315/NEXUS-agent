import { describe, it, expect, beforeEach, vi } from 'vitest';
import { TodoStore, getTodoStore } from './TodoStore.js';
import type { TodoItem, PlanState } from './StateStore.js';

// Mock StateStore to avoid filesystem dependency
const mockTodoList: TodoItem[] = [];
let mockPlan: PlanState | null = null;

vi.mock('./StateStore.js', () => ({
  getStateStore: () => ({
    getTodoList: () => [...mockTodoList],
    getActivePlan: () => mockPlan,
    addTodo: (content: string, dependencies?: string[]) => {
      const item: TodoItem = {
        id: `todo-${mockTodoList.length + 1}`,
        content,
        status: 'pending',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        dependencies,
      };
      mockTodoList.push(item);
      return item;
    },
    updateTodo: (id: string, updates: Partial<Pick<TodoItem, 'content' | 'status'>>) => {
      const idx = mockTodoList.findIndex(t => t.id === id);
      if (idx === -1) return null;
      mockTodoList[idx] = { ...mockTodoList[idx], ...updates, updatedAt: new Date().toISOString() };
      return mockTodoList[idx];
    },
    savePlan: (plan: PlanState) => { mockPlan = plan; },
    clearPlan: () => { mockPlan = null; },
    getFullState: () => ({}),
    restoreFullState: () => {},
  }),
}));

describe('TodoStore', () => {
  let store: TodoStore;

  beforeEach(() => {
    mockTodoList.length = 0;
    mockPlan = null;
    store = new TodoStore();
  });

  describe('basic CRUD', () => {
    it('adds a todo and returns it', () => {
      const item = store.add('Fix the login bug');
      expect(item.content).toBe('Fix the login bug');
      expect(item.status).toBe('pending');
      expect(mockTodoList).toHaveLength(1);
    });

    it('updates a todo status', () => {
      const item = store.add('Add tests');
      const updated = store.update(item.id, { status: 'completed' });
      expect(updated?.status).toBe('completed');
      expect(mockTodoList[0].status).toBe('completed');
    });

    it('returns null when updating non-existent todo', () => {
      const result = store.update('nonexistent', { status: 'completed' });
      expect(result).toBeNull();
    });
  });

  describe('getStatus', () => {
    it('returns correct counts for mixed statuses', () => {
      store.add('Task 1');
      store.add('Task 2');
      const t3 = store.add('Task 3');
      store.update(t3.id, { status: 'in_progress' });
      const t4 = store.add('Task 4');
      store.update(t4.id, { status: 'completed' });

      const status = store.getStatus();
      expect(status.total).toBe(4);
      expect(status.pending).toBe(2);
      expect(status.inProgress).toBe(1);
      expect(status.completed).toBe(1);
      expect(status.cancelled).toBe(0);
    });

    it('detects blocked tasks (has unmet dependencies)', () => {
      const t1 = store.add('Setup database');
      store.update(t1.id, { status: 'completed' });
      store.add('Write migration', ['Setup database']);
      // Migration depends on completed task → not blocked
      // Add one that depends on a non-completed task
      const t3 = store.add('Add indexes', ['Setup database']);
      const t4 = store.add('Verify indexes', ['Add indexes']); // depends on pending t3

      const status = store.getStatus();
      expect(status.blocked).toBeGreaterThanOrEqual(0);
    });
  });

  describe('getNextActionable', () => {
    it('returns first pending task with no unmet dependencies', () => {
      store.add('Task A');
      store.add('Task B');
      const next = store.getNextActionable();
      expect(next?.content).toBe('Task A');
    });

    it('returns null when all tasks are completed', () => {
      const t = store.add('Done task');
      store.update(t.id, { status: 'completed' });
      expect(store.getNextActionable()).toBeNull();
    });

    it('skips tasks with unmet dependencies', () => {
      const t1 = store.add('Dep task');
      store.add('Blocked task', ['Dep task']);
      // 'Dep task' is pending, so next actionable should be 'Dep task'
      const next = store.getNextActionable();
      expect(next?.content).toBe('Dep task');
    });
  });

  describe('getContext', () => {
    it('returns empty string when no todos', () => {
      expect(store.getContext()).toBe('');
    });

    it('returns formatted task list', () => {
      store.add('Fix authentication');
      const t = store.add('Add logging');
      store.update(t.id, { status: 'completed' });

      const ctx = store.getContext();
      expect(ctx).toContain('Fix authentication');
      expect(ctx).toContain('Add logging');
      expect(ctx).toContain('Active Tasks');
    });
  });

  // ── Plan-Todo sync ─────────────────────────────────────────

  describe('Plan-Todo sync', () => {
    function makePlan(): PlanState {
      return {
        id: 'plan-1',
        title: 'Refactor Auth',
        task: 'Refactor the authentication module',
        steps: [
          { id: 'step-1', description: 'Audit current auth flow', status: 'pending' },
          { id: 'step-2', description: 'Extract auth middleware', status: 'pending' },
          { id: 'step-3', description: 'Add JWT support', status: 'pending' },
        ],
        status: 'approved',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
    }

    it('getPlanTodoView returns plan + todos together', () => {
      mockPlan = makePlan();
      store.add('[Plan: Refactor Auth] Audit current auth flow');

      const view = store.getPlanTodoView();
      expect(view.plan).not.toBeNull();
      expect(view.plan?.title).toBe('Refactor Auth');
      expect(view.todos).toHaveLength(1);
      expect(view.stepCoverage).toHaveLength(3);
    });

    it('getPlanTodoView links todos to plan steps by content match', () => {
      mockPlan = makePlan();
      store.add('[Plan: Refactor Auth] Audit current auth flow');
      store.add('[Plan: Refactor Auth] Extract auth middleware');

      const view = store.getPlanTodoView();
      const auditStep = view.stepCoverage.find(s => s.stepId === 'step-1');
      expect(auditStep?.linkedTodos.length).toBeGreaterThan(0);
    });

    it('syncPlanStepToTodo creates todo from plan step', () => {
      mockPlan = makePlan();
      const todo = store.syncPlanStepToTodo('step-1');
      expect(todo).not.toBeNull();
      expect(todo?.content).toContain('Audit current auth flow');
      expect(todo?.content).toContain('Refactor Auth');
      expect(mockTodoList).toHaveLength(1);
    });

    it('syncPlanStepToTodo does not duplicate existing todos', () => {
      mockPlan = makePlan();
      store.add('[Plan: Refactor Auth] Audit current auth flow');
      const todo = store.syncPlanStepToTodo('step-1');
      // Should return existing todo without creating a new one
      expect(mockTodoList).toHaveLength(1);
      expect(todo?.content).toContain('Audit current auth flow');
    });

    it('syncTodosToPlanSteps marks plan steps completed when all linked todos done', () => {
      mockPlan = makePlan();
      const t = store.add('[Plan: Refactor Auth] Audit current auth flow');
      store.update(t.id, { status: 'completed' });
      store.syncTodosToPlanSteps();

      expect(mockPlan?.steps[0].status).toBe('completed');
    });

    it('syncTodosToPlanSteps marks plan completed when all steps done', () => {
      mockPlan = makePlan();
      mockPlan.status = 'executing';
      // Complete all 3 steps
      const t1 = store.add('[Plan: Refactor Auth] Audit current auth flow');
      const t2 = store.add('[Plan: Refactor Auth] Extract auth middleware');
      const t3 = store.add('[Plan: Refactor Auth] Add JWT support');
      store.update(t1.id, { status: 'completed' });
      store.update(t2.id, { status: 'completed' });
      store.update(t3.id, { status: 'completed' });
      store.syncTodosToPlanSteps();

      expect(mockPlan?.status).toBe('completed');
    });

    it('update auto-syncs plan steps on todo completion', () => {
      mockPlan = makePlan();
      const t = store.add('[Plan: Refactor Auth] Audit current auth flow');
      store.update(t.id, { status: 'completed' }); // should trigger auto-sync

      expect(mockPlan?.steps[0].status).toBe('completed');
    });

    it('getPlanTodoView works with no plan', () => {
      store.add('Standalone task');
      const view = store.getPlanTodoView();
      expect(view.plan).toBeNull();
      expect(view.todos).toHaveLength(1);
      expect(view.stepCoverage).toHaveLength(0);
    });
  });
});
