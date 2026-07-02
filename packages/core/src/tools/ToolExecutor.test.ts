import { describe, it, expect, vi, beforeEach } from 'vitest';
import { HarnessError, HarnessErrorCode } from '@nexus-ai/shared';
import { ToolExecutor } from './ToolExecutor.js';
import { ToolRegistry } from './ToolRegistry.js';
import { ToolPermissionManager } from './ToolPermissionManager.js';
import { SmartApproval } from './SmartApproval.js';
import type { ToolManifest, ToolCall, ToolResult } from '@nexus-ai/shared';

function makeToolCall(overrides: Partial<ToolCall> = {}): ToolCall {
  return {
    id: 'call-1',
    name: 'test-tool',
    arguments: {},
    ...overrides,
  };
}

function makeToolManifest(overrides: Partial<ToolManifest> = {}): ToolManifest {
  return {
    definition: {
      name: 'test-tool',
      description: 'A test tool',
      parameters: { type: 'object', properties: {}, required: [] },
      requiresConfirmation: false,
    },
    permission: 'allow',
    handler: vi.fn().mockResolvedValue({ toolCallId: 'call-1', output: 'ok' }),
    ...overrides,
  };
}

describe('ToolExecutor', () => {
  let registry: ToolRegistry;
  let permissionManager: ToolPermissionManager;
  let approval: SmartApproval;
  let executor: ToolExecutor;

  beforeEach(() => {
    registry = new ToolRegistry();
    permissionManager = new ToolPermissionManager();
    permissionManager.setMode('auto'); // auto-allow for all tests except explicit deny/whitelist tests
    approval = new SmartApproval();
    executor = new ToolExecutor(registry, permissionManager, approval);
  });

  // ── execute: valid tool ─────────────────────────────────────

  describe('execute — valid tool', () => {
    it('executes a registered tool and returns the result', async () => {
      const manifest = makeToolManifest({
        handler: vi.fn().mockResolvedValue({ toolCallId: 'call-1', output: 'hello world' }),
      });
      registry.register(manifest);

      const result = await executor.execute(makeToolCall({ name: 'test-tool' }));

      expect(result.output).toBe('hello world');
      expect(result.toolCallId).toBe('call-1');
      expect(result.error).toBeUndefined();
      expect(manifest.handler).toHaveBeenCalledWith({});
    });

    it('passes tool arguments to the handler', async () => {
      const manifest = makeToolManifest({
        handler: vi.fn().mockResolvedValue({ toolCallId: 'call-1', output: 'done' }),
      });
      registry.register(manifest);

      await executor.execute(makeToolCall({
        name: 'test-tool',
        arguments: { file: 'src/index.ts', line: 42 },
      }));

      expect(manifest.handler).toHaveBeenCalledWith({ file: 'src/index.ts', line: 42 });
    });

    it('ensures toolCallId is set on the result even if handler omits it', async () => {
      const manifest = makeToolManifest({
        handler: vi.fn().mockResolvedValue({ toolCallId: '', output: 'result' }),
      });
      registry.register(manifest);

      const result = await executor.execute(makeToolCall({ id: 'my-call-id' }));

      expect(result.toolCallId).toBe('my-call-id');
    });
  });

  // ── execute: unknown tool ───────────────────────────────────

  describe('execute — unknown tool', () => {
    it('returns error for an unregistered tool', async () => {
      const result = await executor.execute(makeToolCall({ name: 'nonexistent' }));

      expect(result.error).toContain('Tool not found');
      expect(result.output).toBe('');
    });
  });

  // ── tool whitelist enforcement ──────────────────────────────

  describe('tool whitelist enforcement', () => {
    it('blocks tools not in the whitelist', async () => {
      const whitelistExecutor = new ToolExecutor(registry, permissionManager, approval, {
        toolWhitelist: ['allowed-tool'],
      });

      const result = await whitelistExecutor.execute(makeToolCall({ name: 'blocked-tool' }));

      expect(result.error).toContain('not available in current mode');
      expect(result.output).toBe('');
    });

    it('allows tools in the whitelist', async () => {
      const manifest = makeToolManifest({
        handler: vi.fn().mockResolvedValue({ toolCallId: 'call-1', output: 'works' }),
      });
      registry.register(manifest);

      const whitelistExecutor = new ToolExecutor(registry, permissionManager, approval, {
        toolWhitelist: ['test-tool'],
      });

      const result = await whitelistExecutor.execute(makeToolCall({ name: 'test-tool' }));

      expect(result.output).toBe('works');
      expect(result.error).toBeUndefined();
    });

    it('no whitelist means all registered tools pass through', async () => {
      const manifest = makeToolManifest({
        handler: vi.fn().mockResolvedValue({ toolCallId: 'call-1', output: 'ok' }),
      });
      registry.register(manifest);

      const result = await executor.execute(makeToolCall({ name: 'test-tool' }));

      expect(result.output).toBe('ok');
    });

    it('empty whitelist array does not create a whitelist (constructor ignores empty)', async () => {
      // Empty array [] is falsy for .length > 0 check, so no whitelist is created.
      const whitelistExecutor = new ToolExecutor(registry, permissionManager, approval, {
        toolWhitelist: [],
      });
      const manifest = makeToolManifest({
        handler: vi.fn().mockResolvedValue({ toolCallId: 'call-1', output: 'ok' }),
      });
      registry.register(manifest);

      const result = await whitelistExecutor.execute(makeToolCall({ name: 'test-tool' }));
      // No whitelist = tool passes through
      expect(result.output).toBe('ok');
    });
  });

  // ── permission enforcement ──────────────────────────────────

  describe('permission enforcement', () => {
    it('denies execution when permission is deny', async () => {
      const manifest = makeToolManifest();
      registry.register(manifest);
      permissionManager.setPermission('test-tool', 'deny');

      const result = await executor.execute(makeToolCall({ name: 'test-tool' }));

      expect(result.error).toContain('denied');
    });

    it('returns needsConfirmation when permission is ask-user', async () => {
      const manifest = makeToolManifest({ permission: 'ask-user' });
      registry.register(manifest);
      permissionManager.setMode('strict');

      const result = await executor.execute(makeToolCall({ name: 'test-tool' }));

      expect(result.needsConfirmation).toBe(true);
      expect(result.error).toContain('requires user confirmation');
    });
  });

  // ── onEdit callback ─────────────────────────────────────────

  describe('onEdit callback', () => {
    it('calls onEdit callback for write tools', async () => {
      const onEdit = vi.fn();
      const editExecutor = new ToolExecutor(registry, permissionManager, approval, { onEdit });
      const manifest = makeToolManifest({
        definition: {
          name: 'write',
          description: 'Write a file',
          parameters: { type: 'object', properties: {}, required: [] },
          requiresConfirmation: false,
        },
        handler: vi.fn().mockResolvedValue({ toolCallId: 'call-1', output: 'written' }),
      });
      registry.register(manifest);

      await editExecutor.execute(makeToolCall({
        name: 'write',
        arguments: { file_path: '/tmp/test.txt' },
      }));

      expect(onEdit).toHaveBeenCalledWith('/tmp/test.txt');
    });

    it('calls onEdit for edit tool with filePath arg', async () => {
      const onEdit = vi.fn();
      const editExecutor = new ToolExecutor(registry, permissionManager, approval, { onEdit });
      const manifest = makeToolManifest({
        definition: {
          name: 'edit',
          description: 'Edit a file',
          parameters: { type: 'object', properties: {}, required: [] },
          requiresConfirmation: false,
        },
        handler: vi.fn().mockResolvedValue({ toolCallId: 'call-1', output: 'edited' }),
      });
      registry.register(manifest);

      await editExecutor.execute(makeToolCall({
        name: 'edit',
        arguments: { filePath: '/tmp/other.txt' },
      }));

      expect(onEdit).toHaveBeenCalledWith('/tmp/other.txt');
    });

    it('does not call onEdit for non-write tools', async () => {
      const onEdit = vi.fn();
      const editExecutor = new ToolExecutor(registry, permissionManager, approval, { onEdit });
      const manifest = makeToolManifest({
        definition: {
          name: 'read',
          description: 'Read a file',
          parameters: { type: 'object', properties: {}, required: [] },
          requiresConfirmation: false,
        },
        handler: vi.fn().mockResolvedValue({ toolCallId: 'call-1', output: 'read' }),
      });
      registry.register(manifest);

      await editExecutor.execute(makeToolCall({ name: 'read', arguments: { file_path: '/tmp/test.txt' } }));

      expect(onEdit).not.toHaveBeenCalled();
    });

    it('does not call onEdit when handler returns error', async () => {
      const onEdit = vi.fn();
      const editExecutor = new ToolExecutor(registry, permissionManager, approval, { onEdit });
      const manifest = makeToolManifest({
        definition: {
          name: 'write',
          description: 'Write a file',
          parameters: { type: 'object', properties: {}, required: [] },
          requiresConfirmation: false,
        },
        handler: vi.fn().mockResolvedValue({ toolCallId: 'call-1', output: '', error: 'fail' }),
      });
      registry.register(manifest);

      await editExecutor.execute(makeToolCall({
        name: 'write',
        arguments: { file_path: '/tmp/test.txt' },
      }));

      expect(onEdit).not.toHaveBeenCalled();
    });
  });

  // ── timeout handling ────────────────────────────────────────

  describe('timeout handling', () => {
    it('returns timeout error when tool exceeds its timeout', async () => {
      vi.useFakeTimers();

      const manifest = makeToolManifest({
        definition: {
          name: 'slow-tool',
          description: 'slow',
          parameters: { type: 'object', properties: {}, required: [] },
          requiresConfirmation: false,
          timeout: 1000, // 1 second timeout
        },
        handler: vi.fn().mockImplementation(() => new Promise(() => {
          // never resolves
        })),
      });
      registry.register(manifest);

      const resultPromise = executor.execute(makeToolCall({ name: 'slow-tool' }));

      // Fast-forward past the timeout
      await vi.advanceTimersByTimeAsync(1100);

      const result = await resultPromise;

      expect(result.error).toContain('timed out');
      expect(result.error).toContain('slow-tool');

      vi.useRealTimers();
    });

    it('completes successfully under the timeout limit', async () => {
      const manifest = makeToolManifest({
        definition: {
          name: 'fast-tool',
          description: 'fast',
          parameters: { type: 'object', properties: {}, required: [] },
          requiresConfirmation: false,
          timeout: 5000,
        },
        handler: vi.fn().mockResolvedValue({ toolCallId: 'call-1', output: 'done fast' }),
      });
      registry.register(manifest);

      const result = await executor.execute(makeToolCall({ name: 'fast-tool' }));

      expect(result.output).toBe('done fast');
      expect(result.error).toBeUndefined();
    });

    it('wraps handler errors without double-wrapping HarnessError', async () => {
      const harnessErr = new HarnessError(
        HarnessErrorCode.TOOL_EXECUTION_FAILED,
        'Something went wrong',
        { recoverable: true },
      );
      const manifest = makeToolManifest({
        handler: vi.fn().mockRejectedValue(harnessErr),
      });
      registry.register(manifest);

      const result = await executor.execute(makeToolCall({ name: 'test-tool' }));

      expect(result.error).toBe('Something went wrong');
    });

    it('wraps non-Error throws', async () => {
      const manifest = makeToolManifest({
        handler: vi.fn().mockRejectedValue('raw string error'),
      });
      registry.register(manifest);

      const result = await executor.execute(makeToolCall({ name: 'test-tool' }));

      expect(result.error).toContain('Tool execution failed');
      expect(result.error).toContain('raw string error');
    });
  });

  // ── executeBatch ────────────────────────────────────────────

  describe('executeBatch', () => {
    it('executes multiple tool calls in parallel', async () => {
      const manifest = makeToolManifest({
        handler: vi.fn()
          .mockResolvedValueOnce({ toolCallId: 'call-1', output: 'a' })
          .mockResolvedValueOnce({ toolCallId: 'call-2', output: 'b' })
          .mockResolvedValueOnce({ toolCallId: 'call-3', output: 'c' }),
      });
      registry.register(manifest);

      const results = await executor.executeBatch([
        makeToolCall({ id: 'call-1', name: 'test-tool' }),
        makeToolCall({ id: 'call-2', name: 'test-tool' }),
        makeToolCall({ id: 'call-3', name: 'test-tool' }),
      ]);

      expect(results).toHaveLength(3);
      expect(results.map(r => r.output)).toEqual(['a', 'b', 'c']);
    });
  });

  // ── learnDecision ───────────────────────────────────────────

  describe('learnDecision', () => {
    it('learns an allow decision and updates approval', () => {
      executor.learnDecision('bash', { command: 'ls' }, 'allow');
      // learnDecision updates SmartApproval, not ToolPermissionManager
      expect(approval.check('bash', { command: 'ls' })).toBe('allow');
    });

    it('learns a deny decision and updates approval', () => {
      executor.learnDecision('bash', { command: 'rm -rf /' }, 'deny');
      expect(approval.check('bash', { command: 'rm -rf /' })).toBe('deny');
    });

    it('learned decisions are consulted in subsequent execute calls', async () => {
      // First learn to allow
      executor.learnDecision('bash', { command: 'ls' }, 'allow');

      const manifest = makeToolManifest({
        definition: {
          name: 'bash',
          description: 'Run a bash command',
          parameters: { type: 'object', properties: {}, required: [] },
          requiresConfirmation: false,
        },
        handler: vi.fn().mockResolvedValue({ toolCallId: 'call-1', output: 'ok' }),
      });
      registry.register(manifest);

      const result = await executor.execute(makeToolCall({ name: 'bash', arguments: { command: 'ls' } }));

      // Since we learned to allow (and permission is auto), it should execute
      expect(result.output).toBe('ok');
    });
  });

  // ── getToolRegistry ─────────────────────────────────────────

  describe('getToolRegistry', () => {
    it('returns the registry instance', () => {
      expect(executor.getToolRegistry()).toBe(registry);
    });
  });
});
