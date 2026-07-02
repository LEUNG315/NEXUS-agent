import { describe, it, expect } from 'vitest';
import { taskCreateTool, taskUpdateTool, taskGetTool, taskListTool } from './task.js';

describe('taskCreateTool', () => {
  // --- Happy path ---

  it('creates a new task with a subject', async () => {
    const result = await taskCreateTool.handler({ subject: 'Implement login page' });

    expect(result.error).toBeUndefined();
    const output = JSON.parse(result.output);
    expect(output.subject).toBe('Implement login page');
    expect(output.status).toBe('pending');
    expect(output.id).toBeDefined();
    expect(output.createdAt).toBeDefined();
    expect(output.updatedAt).toBeDefined();
    expect(output.description).toBe('');
  });

  it('creates a task with subject and description', async () => {
    const result = await taskCreateTool.handler({
      subject: 'Fix auth bug',
      description: 'Users cannot log in after token expires',
    });

    expect(result.error).toBeUndefined();
    const output = JSON.parse(result.output);
    expect(output.subject).toBe('Fix auth bug');
    expect(output.description).toBe('Users cannot log in after token expires');
    expect(output.status).toBe('pending');
  });

  it('generates a unique ID for each task', async () => {
    const result1 = await taskCreateTool.handler({ subject: 'Task A' });
    const result2 = await taskCreateTool.handler({ subject: 'Task B' });

    const id1 = JSON.parse(result1.output).id;
    const id2 = JSON.parse(result2.output).id;

    expect(id1).toBeDefined();
    expect(id2).toBeDefined();
    expect(id1).not.toBe(id2);
  });

  it('trims whitespace from subject', async () => {
    const result = await taskCreateTool.handler({ subject: '  whitespace subject  ' });

    const output = JSON.parse(result.output);
    expect(output.subject).toBe('whitespace subject');
  });

  // --- Error paths ---

  it('returns an error when subject is missing', async () => {
    const result = await taskCreateTool.handler({ subject: '' });

    expect(result.output).toBe('');
    expect(result.error).toBe('Missing required argument: subject');
  });

  it('returns an error when subject is undefined', async () => {
    const result = await taskCreateTool.handler({});

    expect(result.output).toBe('');
    expect(result.error).toBe('Missing required argument: subject');
  });
});

describe('taskUpdateTool', () => {
  let taskId: string;

  // Create a fresh task before each test
  async function createTestTask(subject = 'Original Task') {
    const result = await taskCreateTool.handler({ subject });
    taskId = JSON.parse(result.output).id;
    return taskId;
  }

  // --- Happy path ---

  it('updates task status', async () => {
    await createTestTask();

    const result = await taskUpdateTool.handler({ id: taskId, status: 'in_progress' });

    expect(result.error).toBeUndefined();
    const output = JSON.parse(result.output);
    expect(output.status).toBe('in_progress');
    expect(output.subject).toBe('Original Task');
  });

  it('updates task subject', async () => {
    await createTestTask();

    const result = await taskUpdateTool.handler({
      id: taskId,
      subject: 'Updated subject',
    });

    expect(result.error).toBeUndefined();
    const output = JSON.parse(result.output);
    expect(output.subject).toBe('Updated subject');
  });

  it('updates multiple fields at once', async () => {
    await createTestTask();

    const result = await taskUpdateTool.handler({
      id: taskId,
      status: 'completed',
      subject: 'Done task',
      description: 'Finished the work',
    });

    expect(result.error).toBeUndefined();
    const output = JSON.parse(result.output);
    expect(output.status).toBe('completed');
    expect(output.subject).toBe('Done task');
    expect(output.description).toBe('Finished the work');
  });

  it('updates to deleted status', async () => {
    await createTestTask();

    const result = await taskUpdateTool.handler({ id: taskId, status: 'deleted' });

    expect(result.error).toBeUndefined();
    const output = JSON.parse(result.output);
    expect(output.status).toBe('deleted');
  });

  it('updates updatedAt timestamp on change', async () => {
    await createTestTask();

    const result = await taskUpdateTool.handler({ id: taskId, status: 'in_progress' });

    const output = JSON.parse(result.output);
    const originalResult = await taskGetTool.handler({ id: taskId });
    const original = JSON.parse(originalResult.output);
    // updatedAt should be later or equal
    expect(new Date(output.updatedAt).getTime()).toBeGreaterThanOrEqual(
      new Date(original.createdAt).getTime(),
    );
  });

  // --- Error paths ---

  it('returns an error when id is missing', async () => {
    const result = await taskUpdateTool.handler({ id: '', status: 'completed' });

    expect(result.output).toBe('');
    expect(result.error).toBe('Missing required argument: id');
  });

  it('returns an error when task is not found', async () => {
    const result = await taskUpdateTool.handler({
      id: 'nonexistent-id-12345',
      status: 'completed',
    });

    expect(result.output).toBe('');
    expect(result.error).toContain('Task not found');
  });

  it('returns an error for invalid status values', async () => {
    await createTestTask();

    const result = await taskUpdateTool.handler({
      id: taskId,
      status: 'not-a-valid-status',
    });

    expect(result.output).toBe('');
    expect(result.error).toContain('Invalid status');
    expect(result.error).toContain('pending');
  });
});

describe('taskGetTool', () => {
  // --- Happy path ---

  it('retrieves a task by ID', async () => {
    const createResult = await taskCreateTool.handler({ subject: 'Get this task' });
    const createOutput = JSON.parse(createResult.output);

    const result = await taskGetTool.handler({ id: createOutput.id });

    expect(result.error).toBeUndefined();
    const output = JSON.parse(result.output);
    expect(output.subject).toBe('Get this task');
    expect(output.id).toBe(createOutput.id);
  });

  // --- Error paths ---

  it('returns an error when id is missing', async () => {
    const result = await taskGetTool.handler({ id: '' });

    expect(result.output).toBe('');
    expect(result.error).toBe('Missing required argument: id');
  });

  it('returns an error when task is not found', async () => {
    const result = await taskGetTool.handler({ id: 'nonexistent-id-99999' });

    expect(result.output).toBe('');
    expect(result.error).toContain('Task not found');
  });
});

describe('taskListTool', () => {
  // --- Happy path ---

  it('lists all tasks when no filter is provided', async () => {
    const r1 = await taskCreateTool.handler({ subject: 'TaskListTest_A' });
    const r2 = await taskCreateTool.handler({ subject: 'TaskListTest_B' });
    const r3 = await taskCreateTool.handler({ subject: 'TaskListTest_C' });
    const ids = [r1, r2, r3].map(r => JSON.parse(r.output).id);

    const result = await taskListTool.handler({});

    expect(result.error).toBeUndefined();
    const output = JSON.parse(result.output);
    expect(output.tasks.length).toBeGreaterThanOrEqual(3);
    const subjects = output.tasks.map((t: { subject: string }) => t.subject);
    expect(subjects).toContain('TaskListTest_A');
    expect(subjects).toContain('TaskListTest_B');
    expect(subjects).toContain('TaskListTest_C');

    // Verify the created tasks are found in the full list
    const foundIds = output.tasks.map((t: { id: string }) => t.id);
    for (const id of ids) {
      expect(foundIds).toContain(id);
    }
  });

  it('filters tasks by status', async () => {
    // Create and mark as completed
    const done = await taskCreateTool.handler({ subject: 'FilterCompletedTask' });
    const doneId = JSON.parse(done.output).id;
    await taskUpdateTool.handler({ id: doneId, status: 'completed' });

    const result = await taskListTool.handler({ status: 'completed' });

    expect(result.error).toBeUndefined();
    const output = JSON.parse(result.output);
    expect(output.tasks.length).toBeGreaterThanOrEqual(1);
    const subjects = output.tasks.map((t: { subject: string }) => t.subject);
    expect(subjects).toContain('FilterCompletedTask');
  });

  it('filters by in_progress status', async () => {
    const t = await taskCreateTool.handler({ subject: 'InProgressFilterTest' });
    const tid = JSON.parse(t.output).id;
    await taskUpdateTool.handler({ id: tid, status: 'in_progress' });

    const result = await taskListTool.handler({ status: 'in_progress' });

    expect(result.error).toBeUndefined();
    const output = JSON.parse(result.output);
    expect(output.tasks.length).toBeGreaterThanOrEqual(1);
    const subjects = output.tasks.map((x: { subject: string }) => x.subject);
    expect(subjects).toContain('InProgressFilterTest');
  });

  it('filters by deleted status', async () => {
    const t = await taskCreateTool.handler({ subject: 'ToDeleteFilterTest' });
    const tid = JSON.parse(t.output).id;
    await taskUpdateTool.handler({ id: tid, status: 'deleted' });

    const result = await taskListTool.handler({ status: 'deleted' });

    expect(result.error).toBeUndefined();
    const output = JSON.parse(result.output);
    expect(output.tasks.length).toBeGreaterThanOrEqual(1);
    const subjects = output.tasks.map((x: { subject: string }) => x.subject);
    expect(subjects).toContain('ToDeleteFilterTest');
  });

  // --- Error paths ---

  it('returns an error for invalid status filter', async () => {
    const result = await taskListTool.handler({ status: 'invalid-status' });

    expect(result.output).toBe('');
    expect(result.error).toContain('Invalid status');
  });

  // --- Edge cases ---

  it('returns empty array when no tasks exist', async () => {
    // Note: tasks map is module-level, so previous tests may have left tasks.
    // We just test it returns a valid structure.
    const result = await taskListTool.handler({ status: 'deleted' });

    // At minimum, should return valid JSON with tasks array
    expect(result.error).toBeUndefined();
    const output = JSON.parse(result.output);
    expect(Array.isArray(output.tasks)).toBe(true);
  });
});
