import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile, readdir, stat } from 'node:fs/promises';
import { resolve } from 'node:path';

vi.mock('node:crypto', () => ({
  randomUUID: vi.fn(() => 'ffffffff-ffff-ffff-ffff-ffffffffffff'),
}));

vi.mock('node:fs/promises', () => ({
  mkdir: vi.fn(),
  readFile: vi.fn(),
  writeFile: vi.fn(),
  readdir: vi.fn(),
  stat: vi.fn(),
}));

vi.mock('node:path', async () => {
  const actual = await vi.importActual<typeof import('node:path')>('node:path');
  return {
    ...actual,
    resolve: vi.fn((...args: string[]) => args.join('/')),
    basename: actual.basename,
  };
});

// Import after mocks are set up
import { enterPlanModeTool, exitPlanModeTool } from './plan.js';

const PLANS_DIR = resolve(process.cwd(), '.nexus', 'plans');

describe('plan mode tools', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // ── enterPlanModeTool ──────────────────────────────────────

  describe('enterPlanModeTool', () => {
    it('has expected definition', () => {
      expect(enterPlanModeTool.definition.name).toBe('enter-plan-mode');
      expect(enterPlanModeTool.definition.requiresConfirmation).toBe(false);
      expect(enterPlanModeTool.permission).toBe('allow');
      expect(enterPlanModeTool.definition.parameters.required).toEqual(['task']);
    });

    it('creates a plan file and returns plan JSON', async () => {
      const task = 'Implement user authentication with JWT';
      const result = await enterPlanModeTool.handler({ task });

      expect(mkdir).toHaveBeenCalledWith(PLANS_DIR, { recursive: true });
      expect(writeFile).toHaveBeenCalledWith(
        expect.stringContaining('.md'),
        expect.stringContaining('Implement user authentication with JWT'),
        'utf-8',
      );

      const plan = JSON.parse(result.output);
      expect(plan.title).toBe(task);
      expect(plan.task).toBe(task);
      expect(plan.status).toBe('draft');
      expect(plan.steps).toHaveLength(1);
      expect(plan.steps[0].description).toBe(task);
      expect(plan.steps[0].status).toBe('pending');
      expect(result.error).toBeUndefined();
    });

    it('truncates long titles to 60 characters', async () => {
      const task = 'This is a very long task description that should be truncated at sixty characters';
      const result = await enterPlanModeTool.handler({ task });

      const plan = JSON.parse(result.output);
      expect(plan.title.length).toBeLessThanOrEqual(63); // 60 + '...'
      expect(plan.title.endsWith('...')).toBe(true);
    });

    it('includes files argument in the plan step', async () => {
      const task = 'Fix the login bug';
      const files = ['src/auth.ts', 'src/login.ts'];

      const result = await enterPlanModeTool.handler({ task, files });

      const plan = JSON.parse(result.output);
      expect(plan.steps[0].files).toEqual(files);
    });

    it('returns error when task is missing', async () => {
      const result = await enterPlanModeTool.handler({});
      expect(result.error).toContain('Missing required argument: task');
    });

    it('returns error when task is empty', async () => {
      const result = await enterPlanModeTool.handler({ task: '   ' });
      expect(result.error).toContain('Missing required argument: task');
    });

    it('handles file system write error', async () => {
      (writeFile as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('Disk full'));

      const result = await enterPlanModeTool.handler({ task: 'Do something' });

      expect(result.error).toContain('Failed to write plan');
      expect(result.error).toContain('Disk full');
    });

    it('converts file args to strings', async () => {
      const result = await enterPlanModeTool.handler({
        task: 'Refactor',
        files: [123, true, 'src/main.ts'],
      });

      const plan = JSON.parse(result.output);
      expect(plan.steps[0].files).toEqual(['123', 'true', 'src/main.ts']);
    });

    it('slugifies the task for the plan filename', async () => {
      const task = 'Build AI Assistant with GPT-4 & Claude!!!';
      await enterPlanModeTool.handler({ task });

      const callArg = (writeFile as ReturnType<typeof vi.fn>).mock.calls[0][0] as string;
      // Should end with a slugified name derived from the task
      expect(callArg).toContain('build-ai-assistant');
      expect(callArg).toContain('gpt-4');
      expect(callArg).toContain('claude');
      expect(callArg).toMatch(/\.md$/);
    });
  });

  // ── exitPlanModeTool ───────────────────────────────────────

  describe('exitPlanModeTool', () => {
    it('has expected definition', () => {
      expect(exitPlanModeTool.definition.name).toBe('exit-plan-mode');
      expect(exitPlanModeTool.definition.requiresConfirmation).toBe(false);
      expect(exitPlanModeTool.permission).toBe('allow');
    });

    it('returns "no active plan" when no plan files exist', async () => {
      (readdir as ReturnType<typeof vi.fn>).mockResolvedValue([]);

      const result = await exitPlanModeTool.handler({});

      const output = JSON.parse(result.output);
      expect(output.status).toBe('no active plan');
    });

    it('returns "no active plan" when plan file cannot be parsed', async () => {
      (readdir as ReturnType<typeof vi.fn>).mockResolvedValue(['my-plan.md']);
      (readFile as ReturnType<typeof vi.fn>).mockResolvedValue('not valid markdown');

      const result = await exitPlanModeTool.handler({});

      const output = JSON.parse(result.output);
      expect(output.status).toBe('no active plan');
    });

    it('returns plan status when a valid plan file exists', async () => {
      const planMd = `# Plan: My Plan
## Task
Do something important
## Steps
1. [ ] First step
2. [x] Second step
## Status: executing
`;
      (readdir as ReturnType<typeof vi.fn>).mockResolvedValue(['my-plan.md']);
      (readFile as ReturnType<typeof vi.fn>).mockResolvedValue(planMd);

      const result = await exitPlanModeTool.handler({});

      const output = JSON.parse(result.output);
      expect(output.id).toBe('my-plan');
      expect(output.status).toBe('executing');
      expect(output.title).toBe('My Plan');
      expect(output.steps).toHaveLength(2);
      expect(output.steps[0].status).toBe('pending');
      expect(output.steps[1].status).toBe('completed');
    });

    it('handles file system errors gracefully', async () => {
      (readdir as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('Permission denied'));

      const result = await exitPlanModeTool.handler({});

      const output = JSON.parse(result.output);
      expect(output.status).toBe('no active plan');
    });

    it('skips non-.md files when finding the plan', async () => {
      (readdir as ReturnType<typeof vi.fn>).mockResolvedValue([
        { name: 'config.json', isFile: () => true, isDirectory: () => false },
        { name: 'notes.txt', isFile: () => true, isDirectory: () => false },
      ] as unknown as import('node:fs').Dirent[]);

      const result = await exitPlanModeTool.handler({});

      const output = JSON.parse(result.output);
      expect(output.status).toBe('no active plan');
    });
  });
});
