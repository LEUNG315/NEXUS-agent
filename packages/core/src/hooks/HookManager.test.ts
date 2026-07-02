import { describe, it, expect, vi, beforeEach } from 'vitest';
import { HookManager } from './HookManager.js';
import type { HookDefinition, HookEvent } from './HookTypes.js';

// Mock child_process spawn
const mockSpawn = vi.fn();
vi.mock('node:child_process', () => ({
  execSync: vi.fn(),
  spawn: (...args: unknown[]) => mockSpawn(...args),
}));

// Mock fs — vitest hoists the factory, so we define mocks inline
vi.mock('node:fs');

import { existsSync, readFileSync } from 'node:fs';

describe('HookManager', () => {
  let hookManager: HookManager;

  beforeEach(() => {
    vi.clearAllMocks();
    hookManager = new HookManager();
    // Suppress crypto.randomUUID for deterministic IDs
    vi.spyOn(crypto, 'randomUUID').mockReturnValue('aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee');
  });

  // ── Register / Unregister / List ──────────────────────────────

  describe('register', () => {
    it('registers a hook and assigns an auto-generated ID', () => {
      const hook: HookDefinition = {
        id: '',
        event: 'SessionStart',
        enabled: true,
        type: 'command',
        command: 'echo hello',
      };

      hookManager.register(hook);
      expect(hook.id).toBe('hook-aaaaaaaa');

      const list = hookManager.listHooks();
      expect(list).toHaveLength(1);
      expect(list[0].command).toBe('echo hello');
    });

    it('preserves an existing hook ID', () => {
      const hook: HookDefinition = {
        id: 'my-custom-id',
        event: 'PreToolUse',
        enabled: true,
        type: 'command',
        command: 'echo test',
      };

      hookManager.register(hook);
      expect(hook.id).toBe('my-custom-id');
    });

    it('assigns a default timeout if none is provided', () => {
      const hook: HookDefinition = {
        id: 'h1',
        event: 'PostToolUse',
        enabled: true,
        type: 'command',
        command: 'echo ok',
      };

      hookManager.register(hook);
      expect(hook.timeout).toBe(30_000);
    });

    it('registers multiple hooks', () => {
      for (let i = 0; i < 5; i++) {
        hookManager.register({
          id: `hook-${i}`,
          event: 'PreToolUse',
          enabled: true,
          type: 'command',
          command: `echo ${i}`,
        });
      }
      expect(hookManager.listHooks()).toHaveLength(5);
    });
  });

  describe('unregister', () => {
    it('removes a hook by ID', () => {
      hookManager.register({
        id: 'to-remove',
        event: 'SessionStart',
        enabled: true,
        type: 'command',
        command: 'echo x',
      });

      const removed = hookManager.unregister('to-remove');
      expect(removed).toBe(true);
      expect(hookManager.listHooks()).toHaveLength(0);
    });

    it('returns false when hook ID is not found', () => {
      const removed = hookManager.unregister('nonexistent');
      expect(removed).toBe(false);
    });
  });

  describe('listHooks', () => {
    it('returns an empty list when no hooks are registered', () => {
      expect(hookManager.listHooks()).toEqual([]);
    });

    it('returns a copy, not a reference', () => {
      hookManager.register({
        id: 'h1',
        event: 'SessionStart',
        enabled: true,
        type: 'command',
        command: 'echo x',
      });

      const list = hookManager.listHooks();
      list.pop();
      expect(hookManager.listHooks()).toHaveLength(1);
    });
  });

  // ── getHooksForEvent ──────────────────────────────────────────

  describe('getHooksForEvent', () => {
    it('returns only hooks matching the given event', () => {
      hookManager.register({
        id: 'h1', event: 'PreToolUse', enabled: true, type: 'command', command: 'echo pre',
      });
      hookManager.register({
        id: 'h2', event: 'PostToolUse', enabled: true, type: 'command', command: 'echo post',
      });
      hookManager.register({
        id: 'h3', event: 'SessionStart', enabled: true, type: 'command', command: 'echo start',
      });

      const preHooks = hookManager.getHooksForEvent('PreToolUse');
      expect(preHooks).toHaveLength(1);
      expect(preHooks[0].id).toBe('h1');
    });

    it('excludes disabled hooks', () => {
      hookManager.register({
        id: 'disabled-hook',
        event: 'PreToolUse',
        enabled: false,
        type: 'command',
        command: 'echo nope',
      });

      const hooks = hookManager.getHooksForEvent('PreToolUse');
      expect(hooks).toHaveLength(0);
    });

    it('returns an empty array for an event with no hooks', () => {
      expect(hookManager.getHooksForEvent('Idle')).toEqual([]);
    });
  });

  // ── fireEvent — command hooks ──────────────────────────────────

  describe('fireEvent', () => {
    it('fires matching command hooks and returns execution results', async () => {
      const onClose = vi.fn();
      const stdoutOn = vi.fn();
      const stderrOn = vi.fn();

      mockSpawn.mockReturnValue({
        stdout: { on: stdoutOn },
        stderr: { on: stderrOn },
        on: onClose,
      });

      // Arrange: trigger close with exit code 0
      onClose.mockImplementation((event: string, cb: (code: number) => void) => {
        if (event === 'close') cb(0);
      });

      hookManager.register({
        id: 'cmd-hook',
        event: 'PreToolUse',
        enabled: true,
        type: 'command',
        command: 'echo "hello world"',
      });

      const results = await hookManager.fireEvent('PreToolUse', {
        toolName: 'Bash',
        toolArgs: { command: 'npm test' },
      });

      expect(results).toHaveLength(1);
      expect(results[0].hookId).toBe('cmd-hook');
      expect(results[0].exitCode).toBe(0);
      expect(results[0].blocked).toBe(false);
      expect(mockSpawn).toHaveBeenCalledTimes(1);
    });

    it('sets blocked=true when exit code is 2', async () => {
      const onClose = vi.fn();
      mockSpawn.mockReturnValue({
        stdout: { on: vi.fn() },
        stderr: { on: vi.fn() },
        on: onClose,
      });

      onClose.mockImplementation((event: string, cb: (code: number) => void) => {
        if (event === 'close') cb(2);
      });

      hookManager.register({
        id: 'block-hook',
        event: 'PreToolUse',
        enabled: true,
        type: 'command',
        command: 'exit 2',
      });

      const results = await hookManager.fireEvent('PreToolUse', { toolName: 'Bash' });
      expect(results[0].blocked).toBe(true);
      expect(results[0].exitCode).toBe(2);
    });

    it('stops processing when a PreToolUse hook blocks', async () => {
      const onClose = vi.fn();
      mockSpawn.mockReturnValue({
        stdout: { on: vi.fn() },
        stderr: { on: vi.fn() },
        on: onClose,
      });

      onClose.mockImplementation((event: string, cb: (code: number) => void) => {
        if (event === 'close') cb(2);
      });

      // Register two hooks — second should not execute
      hookManager.register({
        id: 'blocker',
        event: 'PreToolUse',
        enabled: true,
        type: 'command',
        command: 'exit 2',
      });
      hookManager.register({
        id: 'never-runs',
        event: 'PreToolUse',
        enabled: true,
        type: 'command',
        command: 'echo never',
      });

      const results = await hookManager.fireEvent('PreToolUse', { toolName: 'Bash' });
      expect(results).toHaveLength(1);
      expect(results[0].hookId).toBe('blocker');
      expect(mockSpawn).toHaveBeenCalledTimes(1);
    });

    it('continues processing when exit code is 1 (non-blocking error)', async () => {
      const onClose = vi.fn();
      mockSpawn.mockReturnValue({
        stdout: { on: vi.fn() },
        stderr: { on: vi.fn() },
        on: onClose,
      });

      let callCount = 0;
      onClose.mockImplementation((event: string, cb: (code: number) => void) => {
        if (event === 'close') {
          callCount++;
          cb(callCount === 1 ? 1 : 0);
        }
      });

      hookManager.register({
        id: 'err-hook',
        event: 'UserPromptSubmit',
        enabled: true,
        type: 'command',
        command: 'exit 1',
      });
      hookManager.register({
        id: 'success-hook',
        event: 'UserPromptSubmit',
        enabled: true,
        type: 'command',
        command: 'exit 0',
      });

      const results = await hookManager.fireEvent('UserPromptSubmit', { userPrompt: 'test' });
      expect(results).toHaveLength(2);
      expect(mockSpawn).toHaveBeenCalledTimes(2);
    });

    it('passes context env vars to spawned process', async () => {
      const onClose = vi.fn();
      mockSpawn.mockReturnValue({
        stdout: { on: vi.fn() },
        stderr: { on: vi.fn() },
        on: onClose,
      });

      onClose.mockImplementation((event: string, cb: (code: number) => void) => {
        if (event === 'close') cb(0);
      });

      hookManager.register({
        id: 'env-hook',
        event: 'PreToolUse',
        enabled: true,
        type: 'command',
        command: 'echo test',
      });

      await hookManager.fireEvent('PreToolUse', {
        toolName: 'Bash',
        toolArgs: { command: 'ls -la', flag: '--color' },
        sessionId: 'session-123',
      });

      const spawnArgs = mockSpawn.mock.calls[0];
      const env = spawnArgs[2].env;
      expect(env.NEXUS_EVENT).toBe('PreToolUse');
      expect(env.NEXUS_TOOL_NAME).toBe('Bash');
      expect(env.NEXUS_SESSION_ID).toBe('session-123');
      expect(env.NEXUS_ARG_COMMAND).toBe('ls -la');
      expect(env.NEXUS_ARG_FLAG).toBe('--color');
    });
  });

  // ── fireEvent — prompt hooks ───────────────────────────────────

  describe('fireEvent with prompt hooks', () => {
    it('returns prompt text in stdout', async () => {
      hookManager.register({
        id: 'prompt-hook',
        event: 'PreMessageSend',
        enabled: true,
        type: 'prompt',
        prompt: 'Injected context: remember to be concise.',
      });

      const results = await hookManager.fireEvent('PreMessageSend', {});
      expect(results).toHaveLength(1);
      expect(results[0].stdout).toBe('Injected context: remember to be concise.');
      expect(results[0].exitCode).toBe(0);
      expect(results[0].blocked).toBe(false);
    });
  });

  // ── Matcher filtering ──────────────────────────────────────────

  describe('hook matcher filtering', () => {
    it('skips hooks whose matcher does not match the tool', async () => {
      const onClose = vi.fn();
      mockSpawn.mockReturnValue({
        stdout: { on: vi.fn() },
        stderr: { on: vi.fn() },
        on: onClose,
      });
      onClose.mockImplementation((event: string, cb: (code: number) => void) => {
        if (event === 'close') cb(0);
      });

      hookManager.register({
        id: 'bash-only',
        event: 'PreToolUse',
        enabled: true,
        type: 'command',
        command: 'echo bash',
        matcher: 'Bash',
      });
      hookManager.register({
        id: 'write-only',
        event: 'PreToolUse',
        enabled: true,
        type: 'command',
        command: 'echo write',
        matcher: 'Write',
      });

      // Fire with toolName = 'Write' — only write-only hook should execute
      const results = await hookManager.fireEvent('PreToolUse', { toolName: 'Write' });
      expect(results).toHaveLength(1);
      expect(results[0].hookId).toBe('write-only');
    });

    it('fires hooks with no matcher for all tools', async () => {
      const onClose = vi.fn();
      mockSpawn.mockReturnValue({
        stdout: { on: vi.fn() },
        stderr: { on: vi.fn() },
        on: onClose,
      });
      onClose.mockImplementation((event: string, cb: (code: number) => void) => {
        if (event === 'close') cb(0);
      });

      hookManager.register({
        id: 'catch-all',
        event: 'PostToolUse',
        enabled: true,
        type: 'command',
        command: 'echo catch',
        // no matcher
      });

      const results = await hookManager.fireEvent('PostToolUse', { toolName: 'Bash' });
      expect(results).toHaveLength(1);
    });

    it('supports glob matchers', async () => {
      const onClose = vi.fn();
      mockSpawn.mockReturnValue({
        stdout: { on: vi.fn() },
        stderr: { on: vi.fn() },
        on: onClose,
      });
      onClose.mockImplementation((event: string, cb: (code: number) => void) => {
        if (event === 'close') cb(0);
      });

      hookManager.register({
        id: 'glob-hook',
        event: 'PreToolUse',
        enabled: true,
        type: 'command',
        command: 'echo glob',
        matcher: 'Bash(npm *)',
      });

      const results = await hookManager.fireEvent('PreToolUse', {
        toolName: 'Bash',
        toolArgs: { command: 'npm run build' },
      });
      expect(results).toHaveLength(1);
    });
  });

  // ── Config loading ─────────────────────────────────────────────

  describe('loadConfig', () => {
    it('loads hooks from a JSON config file', () => {
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue(JSON.stringify({
        hooks: [
          { id: 'cfg-1', event: 'SessionStart', enabled: true, type: 'command', command: 'echo a' },
          { id: 'cfg-2', event: 'SessionEnd', enabled: true, type: 'prompt', prompt: 'goodbye' },
        ],
      }));

      hookManager.loadConfig('/fake/path/hooks.json');
      expect(hookManager.listHooks()).toHaveLength(2);
    });

    it('handles missing config file gracefully', () => {
      vi.mocked(existsSync).mockReturnValue(false);

      expect(() => hookManager.loadConfig('/nonexistent/hooks.json')).not.toThrow();
      expect(hookManager.listHooks()).toHaveLength(0);
    });

    it('handles invalid JSON gracefully', () => {
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFileSync).mockReturnValue('not valid json {{{');

      expect(() => hookManager.loadConfig('/bad/hooks.json')).not.toThrow();
      expect(hookManager.listHooks()).toHaveLength(0);
    });
  });

  // ── checkPreToolUse ────────────────────────────────────────────

  describe('checkPreToolUse', () => {
    it('returns null when no hooks block', async () => {
      const onClose = vi.fn();
      mockSpawn.mockReturnValue({
        stdout: { on: vi.fn() },
        stderr: { on: vi.fn() },
        on: onClose,
      });
      onClose.mockImplementation((event: string, cb: (code: number) => void) => {
        if (event === 'close') cb(0);
      });

      hookManager.register({
        id: 'allow-hook',
        event: 'PreToolUse',
        enabled: true,
        type: 'command',
        command: 'exit 0',
      });

      const result = await hookManager.checkPreToolUse('Bash', { command: 'ls' });
      expect(result).toBeNull();
    });

    it('returns the blocking result when a hook blocks', async () => {
      const onClose = vi.fn();
      mockSpawn.mockReturnValue({
        stdout: { on: vi.fn() },
        stderr: { on: vi.fn() },
        on: onClose,
      });
      onClose.mockImplementation((event: string, cb: (code: number) => void) => {
        if (event === 'close') cb(2);
      });

      hookManager.register({
        id: 'block-hook',
        event: 'PreToolUse',
        enabled: true,
        type: 'command',
        command: 'exit 2',
      });

      const result = await hookManager.checkPreToolUse('Bash', { command: 'rm -rf /' });
      expect(result).not.toBeNull();
      expect(result!.blocked).toBe(true);
    });
  });

  // ── getPromptInjections ────────────────────────────────────────

  describe('getPromptInjections', () => {
    it('returns prompt texts for matching event and type', () => {
      hookManager.register({
        id: 'inj-1',
        event: 'UserPromptSubmit',
        enabled: true,
        type: 'prompt',
        prompt: 'Injected A',
      });
      hookManager.register({
        id: 'inj-2',
        event: 'UserPromptSubmit',
        enabled: true,
        type: 'command',
        command: 'echo x',
      });

      const injections = hookManager.getPromptInjections('UserPromptSubmit');
      expect(injections).toEqual(['Injected A']);
    });

    it('returns empty array when no prompt hooks exist', () => {
      expect(hookManager.getPromptInjections('SessionStart')).toEqual([]);
    });

    it('filters out empty prompt strings', () => {
      hookManager.register({
        id: 'empty-prompt',
        event: 'UserPromptSubmit',
        enabled: true,
        type: 'prompt',
        prompt: '',
      });

      const injections = hookManager.getPromptInjections('UserPromptSubmit');
      expect(injections).toEqual([]);
    });
  });

  // ── exitCodeMeaning ────────────────────────────────────────────

  describe('exitCodeMeaning', () => {
    it('returns "success" for exit code 0', () => {
      expect(HookManager.exitCodeMeaning(0)).toBe('success');
    });

    it('returns "error (non-blocking)" for exit code 1', () => {
      expect(HookManager.exitCodeMeaning(1)).toBe('error (non-blocking)');
    });

    it('returns "blocked" for exit code 2', () => {
      expect(HookManager.exitCodeMeaning(2)).toBe('blocked');
    });

    it('returns "unknown" for other exit codes', () => {
      expect(HookManager.exitCodeMeaning(137)).toBe('unknown (137)');
      expect(HookManager.exitCodeMeaning(-1)).toBe('unknown (-1)');
    });
  });

  // ── Error handling ─────────────────────────────────────────────

  describe('error handling', () => {
    it('handles spawn errors gracefully', async () => {
      mockSpawn.mockReturnValue({
        stdout: { on: vi.fn() },
        stderr: { on: vi.fn() },
        on: vi.fn((event: string, cb: (err: Error) => void) => {
          if (event === 'error') cb(new Error('spawn ENOENT'));
        }),
      });

      hookManager.register({
        id: 'err-hook',
        event: 'SessionStart',
        enabled: true,
        type: 'command',
        command: 'nonexistent-binary',
      });

      const results = await hookManager.fireEvent('SessionStart', {});
      expect(results).toHaveLength(1);
      expect(results[0].exitCode).toBe(-1);
      expect(results[0].stderr).toContain('spawn ENOENT');
      expect(results[0].blocked).toBe(false);
    });

    it('handles unknown hook type gracefully', async () => {
      hookManager.register({
        id: 'bad-type',
        event: 'SessionStart',
        enabled: true,
        type: 'command',
        command: 'echo hi',
      });
      // Override the type to simulate unknown
      const hooks = hookManager.listHooks();
      (hooks[0] as unknown as Record<string, unknown>).type = 'unknown_type';

      // Directly fire — the executeHook handles unknown type
      const results = await hookManager.fireEvent('SessionStart', {});
      expect(results).toHaveLength(1);
      expect(results[0].exitCode).toBe(-1);
      expect(results[0].stderr).toContain('Unknown hook type');
      expect(results[0].blocked).toBe(false);
    });
  });

  // ── Middleware chain tests ──────────────────────────────

  describe('middleware chain', () => {
    it('registers and runs middleware for PreToolUse', async () => {
      const hookManager = new HookManager();
      const calls: string[] = [];
      hookManager.registerMiddleware('PreToolUse', async (ctx) => {
        calls.push('mw1');
        return ctx;
      });
      hookManager.registerMiddleware('PreToolUse', async (ctx) => {
        calls.push('mw2');
        return ctx;
      });

      const result = await hookManager.preToolUse('bash', { cmd: 'ls' });
      expect(result).not.toBeNull();
      expect(calls).toEqual(['mw1', 'mw2']);
    });

    it('blocks when middleware returns null', async () => {
      const hookManager = new HookManager();
      hookManager.registerMiddleware('PreToolUse', async (ctx) => {
        return null; // block
      });

      const result = await hookManager.preToolUse('write', { file_path: '/etc/passwd' });
      expect(result).toBeNull();
    });

    it('passes modified context through chain', async () => {
      const hookManager = new HookManager();
      hookManager.registerMiddleware('PreToolUse', async (ctx) => ({
        ...ctx,
        toolArgs: { ...ctx.toolArgs, sanitized: true },
      }));

      const result = await hookManager.preToolUse('edit', { file_path: 'test.ts' });
      expect(result?.toolArgs?.sanitized).toBe(true);
      expect(result?.toolArgs?.file_path).toBe('test.ts');
    });

    it('continues chain on middleware error', async () => {
      const hookManager = new HookManager();
      const calls: string[] = [];
      hookManager.registerMiddleware('PreToolUse', async () => {
        throw new Error('boom');
      });
      hookManager.registerMiddleware('PreToolUse', async (ctx) => {
        calls.push('after-error');
        return ctx;
      });

      const result = await hookManager.preToolUse('bash', {});
      expect(result).not.toBeNull();
      expect(calls).toContain('after-error');
    });

    it('skips middleware when none registered', async () => {
      const hookManager = new HookManager();
      const result = await hookManager.preToolUse('read', { file_path: 'test.txt' });
      expect(result).not.toBeNull();
      expect(result?.toolName).toBe('read');
    });

    it('postToolUse does not throw', async () => {
      const hookManager = new HookManager();
      hookManager.registerMiddleware('PostToolUse', async (ctx) => ctx);
      await expect(hookManager.postToolUse('bash', {}, 'output')).resolves.toBeUndefined();
    });

    it('onError does not throw', async () => {
      const hookManager = new HookManager();
      await expect(hookManager.onError(new Error('test'))).resolves.toBeUndefined();
    });

    it('clearMiddleware removes all registered middleware', async () => {
      const hookManager = new HookManager();
      hookManager.registerMiddleware('PreToolUse', async () => null);
      hookManager.clearMiddleware('PreToolUse');

      const result = await hookManager.preToolUse('write', {});
      expect(result).not.toBeNull(); // no middleware to block
    });
  });
});
