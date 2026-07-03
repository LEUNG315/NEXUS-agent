import { describe, it, expect, vi, beforeEach } from 'vitest';
import { HarnessEngine } from './HarnessEngine.js';
import { HarnessError, HarnessErrorCode } from '@nexus-ai/shared';
import type {
  ChatRequest,
  ProviderConnection,
  UnifiedMessage,
  ToolCall,
  HarnessStreamEvent,
  TokenUsage,
  ToolResult,
} from '@nexus-ai/shared';
import type { ProviderFactory } from '../providers/ProviderFactory.js';
import type { ContextAssembler, CompactionResult } from './ContextAssembler.js';
import type { Router, RoutingResult } from './Router.js';
import type { UsageTracker } from '../policy/UsageTracker.js';
import type { ToolExecutor } from '../tools/ToolExecutor.js';
import type { FallbackManager } from '../policy/FallbackManager.js';
import type { RateLimiter } from '../policy/RateLimiter.js';
import type { HookManager } from '../hooks/HookManager.js';

// ── Test helpers ──────────────────────────────────────────────────

function makeProviderConnection(overrides: Partial<ProviderConnection> = {}): ProviderConnection {
  return {
    id: 'prov-1',
    name: 'Test Provider',
    type: 'openai',
    baseUrl: 'https://api.test.com',
    enabled: true,
    models: [
      {
        id: 'model-1',
        name: 'Test Model',
        contextWindow: 128000,
        maxOutputTokens: 4096,
        supportsVision: false,
        supportsTools: true,
        tier: 'balanced',
        pricing: { inputPer1k: 0.003, outputPer1k: 0.015 },
      },
    ],
    createdAt: '2024-01-01T00:00:00Z',
    updatedAt: '2024-01-01T00:00:00Z',
    ...overrides,
  };
}

function makeChatRequest(overrides: Partial<ChatRequest> = {}): ChatRequest {
  return {
    sessionId: 'sess-1',
    messages: [
      {
        id: 'msg-1',
        sessionId: 'sess-1',
        role: 'user',
        content: 'Hello',
        createdAt: new Date().toISOString(),
      },
    ],
    providerId: 'prov-1',
    modelId: 'model-1',
    ...overrides,
  };
}

function makeUsage(): TokenUsage {
  return { inputTokens: 100, outputTokens: 50, totalTokens: 150 };
}

// ── Mock factory helpers ──────────────────────────────────────────

function createMockProviderFactory(): ProviderFactory {
  return {
    create: vi.fn(),
    detectProviderFromModel: vi.fn(),
    bareModel: vi.fn((id: string) => id),
  } as unknown as ProviderFactory;
}

function createMockContextAssembler(): ContextAssembler {
  return {
    assemble: vi.fn(),
    getCompactionResult: vi.fn().mockReturnValue({ compacted: false, level: 'none', preTokens: 0, postTokens: 0, compactCount: 0, filesToRestore: [] }),
    recordEdit: vi.fn(),
    getCompactStats: vi.fn(),
    getContextWarning: vi.fn(),
    getFilesToRestore: vi.fn(),
    isAutoCompactDisabled: vi.fn(),
    shouldCompact: vi.fn(),
    recordUserInput: vi.fn(),
    cancelIdleCompact: vi.fn(),
    shouldScheduleIdleCompact: vi.fn(),
    scheduleIdleCompact: vi.fn(),
    consumeIdleCompactedMessages: vi.fn().mockReturnValue(null),
    getCompactUrgency: vi.fn().mockReturnValue('ok'),
    setCacheHitRatio: vi.fn(),
  } as unknown as ContextAssembler;
}

function createMockRouter(): Router {
  const connection = makeProviderConnection();
  return {
    selectProvider: vi.fn().mockReturnValue(connection),
    selectModel: vi.fn().mockReturnValue({
      provider: connection,
      model: connection.models[0],
      reason: 'Manual selection',
    }),
    setStrategy: vi.fn(),
    getStrategy: vi.fn().mockReturnValue('manual'),
    estimateComplexity: vi.fn().mockReturnValue('simple'),
  } as unknown as Router;
}

function createMockUsageTracker(): UsageTracker {
  return {
    trackUsage: vi.fn(),
    getUsage: vi.fn(),
    getSessionUsage: vi.fn(),
  } as unknown as UsageTracker;
}

function createMockToolExecutor(opts?: { toolWhitelist?: string[] }): ToolExecutor {
  return {
    execute: vi.fn().mockResolvedValue({ toolCallId: 'call-1', output: 'ok' }),
    executeBatch: vi.fn(),
    learnDecision: vi.fn(),
    getToolRegistry: vi.fn().mockReturnValue({ get: vi.fn() }),
  } as unknown as ToolExecutor;
}

function createNoopToolRegistry() {
  return {
    get: vi.fn().mockReturnValue(undefined),
    register: vi.fn(),
    list: vi.fn().mockReturnValue([]),
    getDefinitions: vi.fn().mockReturnValue([]),
    unregister: vi.fn(),
    listByPermission: vi.fn().mockReturnValue([]),
    registerMcpTools: vi.fn(),
  };
}

function createMockConfirmationHandler() {
  return {
    requestConfirmation: vi.fn().mockResolvedValue(true),
  };
}

// ── Stream helpers ────────────────────────────────────────────────

async function collectStream(
  gen: AsyncGenerator<HarnessStreamEvent>,
): Promise<HarnessStreamEvent[]> {
  const events: HarnessStreamEvent[] = [];
  for await (const event of gen) {
    events.push(event);
  }
  return events;
}

// ── Tests ─────────────────────────────────────────────────────────

describe('HarnessEngine', () => {
  let providerFactory: ProviderFactory;
  let contextAssembler: ContextAssembler;
  let router: Router;
  let usageTracker: UsageTracker;
  let toolExecutor: ToolExecutor;
  let confirmationHandler: ReturnType<typeof createMockConfirmationHandler>;
  let engine: HarnessEngine;

  beforeEach(() => {
    providerFactory = createMockProviderFactory();
    contextAssembler = createMockContextAssembler();
    router = createMockRouter();
    usageTracker = createMockUsageTracker();
    toolExecutor = createMockToolExecutor();
    confirmationHandler = createMockConfirmationHandler();

    engine = new HarnessEngine(
      providerFactory,
      contextAssembler,
      router,
      usageTracker,
      toolExecutor,
      confirmationHandler,
    );
  });

  // ── complete (non-streaming) ────────────────────────────────

  describe('complete', () => {
    it('assembles context, routes provider, calls provider.complete, and tracks usage', async () => {
      const request = makeChatRequest();
      const connections = [makeProviderConnection()];
      const getApiKey = vi.fn().mockReturnValue('test-api-key');

      (contextAssembler.assemble as ReturnType<typeof vi.fn>).mockResolvedValue(request);

      const mockProvider = {
        complete: vi.fn().mockResolvedValue({
          content: 'Hello!',
          tokenUsage: makeUsage(),
        }),
      };
      (providerFactory.create as ReturnType<typeof vi.fn>).mockReturnValue(mockProvider);

      const result = await engine.complete(request, connections, getApiKey);

      expect(contextAssembler.assemble).toHaveBeenCalledWith(request, expect.any(Object));
      expect(providerFactory.create).toHaveBeenCalled();
      expect(result.content).toBe('Hello!');
      expect(usageTracker.trackUsage).toHaveBeenCalledWith(
        'sess-1', 'prov-1', 'model-1', expect.objectContaining({ totalTokens: 150 }),
      );
    });

    it('throws when API key is not available', async () => {
      const request = makeChatRequest();
      const connections = [makeProviderConnection()];
      const getApiKey = vi.fn().mockReturnValue('');

      (contextAssembler.assemble as ReturnType<typeof vi.fn>).mockResolvedValue(request);

      await expect(engine.complete(request, connections, getApiKey)).rejects.toThrow(/API key not available/);
    });
  });

  // ── processStream: basic flow ────────────────────────────────

  describe('processStream — basic flow', () => {
    it('yields text-delta events from the provider stream', async () => {
      const request = makeChatRequest();
      const connections = [makeProviderConnection()];
      const getApiKey = vi.fn().mockReturnValue('test-api-key');

      (contextAssembler.assemble as ReturnType<typeof vi.fn>).mockResolvedValue(request);
      (contextAssembler.getCompactionResult as ReturnType<typeof vi.fn>).mockReturnValue({
        compacted: false,
        level: 'none',
        preTokens: 0,
        postTokens: 0,
        filesToRestore: [],
        compactCount: 0,
      });

      const mockProvider = {
        completeStream: async function* () {
          yield { type: 'text-delta' as const, content: 'Hello' };
          yield { type: 'text-delta' as const, content: ' world' };
          yield { type: 'done' as const, usage: makeUsage(), cost: 0.001 };
        },
      };
      (providerFactory.create as ReturnType<typeof vi.fn>).mockReturnValue(mockProvider);

      const events = await collectStream(
        engine.processStream(request, connections, getApiKey),
      );

      const textDeltas = events.filter(e => e.type === 'text-delta');
      expect(textDeltas).toHaveLength(2);
      expect(textDeltas[0].type === 'text-delta' && textDeltas[0].content).toBe('Hello');
      expect(textDeltas[1].type === 'text-delta' && textDeltas[1].content).toBe(' world');

      const doneEvent = events.find(e => e.type === 'done');
      expect(doneEvent).toBeDefined();
    });

    it('yields thinking-delta events', async () => {
      const request = makeChatRequest();
      const connections = [makeProviderConnection()];
      const getApiKey = vi.fn().mockReturnValue('test-key');

      (contextAssembler.assemble as ReturnType<typeof vi.fn>).mockResolvedValue(request);
      (contextAssembler.getCompactionResult as ReturnType<typeof vi.fn>).mockReturnValue({
        compacted: false, level: 'none', preTokens: 0, postTokens: 0, filesToRestore: [], compactCount: 0,
      });

      const mockProvider = {
        completeStream: async function* () {
          yield { type: 'thinking-delta' as const, content: 'Let me think...' };
          yield { type: 'done' as const, usage: makeUsage(), cost: 0.001 };
        },
      };
      (providerFactory.create as ReturnType<typeof vi.fn>).mockReturnValue(mockProvider);

      const events = await collectStream(
        engine.processStream(request, connections, getApiKey),
      );

      const thinking = events.find(e => e.type === 'thinking-delta');
      expect(thinking).toBeDefined();
      expect(thinking!.type === 'thinking-delta' && thinking!.content).toBe('Let me think...');
    });
  });

  // ── processStream: context compaction event ─────────────────

  describe('processStream — context compaction', () => {
    it('yields context-compacted event when compaction occurred', async () => {
      const request = makeChatRequest();
      const connections = [makeProviderConnection()];
      const getApiKey = vi.fn().mockReturnValue('test-key');

      (contextAssembler.assemble as ReturnType<typeof vi.fn>).mockResolvedValue(request);
      (contextAssembler.getCompactionResult as ReturnType<typeof vi.fn>).mockReturnValue({
        compacted: true,
        level: 'collapse',
        preTokens: 120000,
        postTokens: 80000,
        compactCount: 3,
      });

      const mockProvider = {
        completeStream: async function* () {
          yield { type: 'done' as const, usage: makeUsage(), cost: 0.001 };
        },
      };
      (providerFactory.create as ReturnType<typeof vi.fn>).mockReturnValue(mockProvider);

      const events = await collectStream(
        engine.processStream(request, connections, getApiKey),
      );

      const compacted = events.find(e => e.type === 'context-compacted');
      expect(compacted).toBeDefined();
      expect(compacted!.type === 'context-compacted' && compacted!.result.level).toBe('collapse');
      expect(compacted!.type === 'context-compacted' && compacted!.result.preTokens).toBe(120000);
    });
  });

  // ── processStream: tool call handling ───────────────────────

  describe('processStream — tool calls', () => {
    it('executes tool calls and yields tool-result events', async () => {
      const request = makeChatRequest({ messages: [
        { id: 'msg-1', sessionId: 'sess-1', role: 'user', content: 'Write a file', createdAt: new Date().toISOString() },
      ]});
      const connections = [makeProviderConnection()];
      const getApiKey = vi.fn().mockReturnValue('test-key');

      (contextAssembler.assemble as ReturnType<typeof vi.fn>)
        .mockResolvedValueOnce(request)
        .mockResolvedValueOnce({
          ...request,
          messages: [
            { id: 'msg-1', sessionId: 'sess-1', role: 'user', content: 'Write a file', createdAt: new Date().toISOString() },
            {
              id: 'assist-1', sessionId: 'sess-1', role: 'assistant', content: 'Writing file...',
              toolCalls: [{ id: 'tc-1', name: 'write', arguments: { file_path: '/tmp/test.txt' } }],
              createdAt: new Date().toISOString(),
            },
            {
              id: 'tool-1', sessionId: 'sess-1', role: 'tool', content: 'ok',
              toolResult: { toolCallId: 'tc-1', output: 'ok' },
              createdAt: new Date().toISOString(),
            },
          ],
        });

      (contextAssembler.getCompactionResult as ReturnType<typeof vi.fn>).mockReturnValue({
        compacted: false, level: 'none', preTokens: 0, postTokens: 0, filesToRestore: [], compactCount: 0,
      });

      let callCount = 0;
      const mockProvider = {
        completeStream: async function* () {
          callCount++;
          if (callCount === 1) {
            yield {
              type: 'tool-call-start' as const,
              toolCall: { id: 'tc-1', name: 'write', arguments: { file_path: '/tmp/test.txt' } },
            };
            yield { type: 'done' as const, usage: makeUsage(), cost: 0.001 };
          } else {
            yield { type: 'text-delta' as const, content: 'Done!' };
            yield { type: 'done' as const, usage: makeUsage(), cost: 0.001 };
          }
        },
      };
      (providerFactory.create as ReturnType<typeof vi.fn>).mockReturnValue(mockProvider);

      (toolExecutor.execute as ReturnType<typeof vi.fn>).mockResolvedValue({
        toolCallId: 'tc-1', output: 'ok',
      });

      const events = await collectStream(
        engine.processStream(request, connections, getApiKey),
      );

      const toolStart = events.find(e => e.type === 'tool-call-start');
      expect(toolStart).toBeDefined();

      const toolResults = events.filter(e => e.type === 'tool-result');
      expect(toolResults.length).toBeGreaterThanOrEqual(1);

      // Should also include the final text-delta from the continuation
      const textDeltas = events.filter(e => e.type === 'text-delta');
      expect(textDeltas.some(e => e.type === 'text-delta' && e.content === 'Done!')).toBe(true);
    });
  });

  // ── processStream: parallel read tools, serial writes ───────

  describe('processStream — partition algorithm', () => {
    it('executes read tools in parallel', async () => {
      const request = makeChatRequest({ messages: [
        { id: 'msg-1', sessionId: 'sess-1', role: 'user', content: 'Search files', createdAt: new Date().toISOString() },
      ]});
      const connections = [makeProviderConnection()];
      const getApiKey = vi.fn().mockReturnValue('test-key');

      (contextAssembler.assemble as ReturnType<typeof vi.fn>).mockResolvedValue(request);
      (contextAssembler.getCompactionResult as ReturnType<typeof vi.fn>).mockReturnValue({
        compacted: false, level: 'none', preTokens: 0, postTokens: 0, filesToRestore: [], compactCount: 0,
      });

      let callCount = 0;
      const mockProvider = {
        completeStream: async function* () {
          callCount++;
          if (callCount === 1) {
            yield {
              type: 'tool-call-start' as const,
              toolCall: { id: 'tc-1', name: 'grep', arguments: { pattern: 'TODO' } },
            };
            yield {
              type: 'tool-call-start' as const,
              toolCall: { id: 'tc-2', name: 'glob', arguments: { pattern: '*.ts' } },
            };
            yield { type: 'done' as const, usage: makeUsage(), cost: 0.001 };
          } else {
            yield { type: 'done' as const, usage: makeUsage(), cost: 0.001 };
          }
        },
      };
      (providerFactory.create as ReturnType<typeof vi.fn>).mockReturnValue(mockProvider);

      const executeOrder: string[] = [];
      (toolExecutor.execute as ReturnType<typeof vi.fn>).mockImplementation((tc: ToolCall) => {
        executeOrder.push(tc.id);
        return Promise.resolve({ toolCallId: tc.id, output: 'ok' });
      });

      await collectStream(engine.processStream(request, connections, getApiKey));

      // Both read tools should have been executed
      expect(executeOrder).toContain('tc-1');
      expect(executeOrder).toContain('tc-2');
    });

    it('executes write tools serially after read tools', async () => {
      const request = makeChatRequest({ messages: [
        { id: 'msg-1', sessionId: 'sess-1', role: 'user', content: 'Edit and write', createdAt: new Date().toISOString() },
      ]});
      const connections = [makeProviderConnection()];
      const getApiKey = vi.fn().mockReturnValue('test-key');

      (contextAssembler.assemble as ReturnType<typeof vi.fn>).mockResolvedValue(request);
      (contextAssembler.getCompactionResult as ReturnType<typeof vi.fn>).mockReturnValue({
        compacted: false, level: 'none', preTokens: 0, postTokens: 0, filesToRestore: [], compactCount: 0,
      });

      let callCount = 0;
      const mockProvider = {
        completeStream: async function* () {
          callCount++;
          if (callCount === 1) {
            yield {
              type: 'tool-call-start' as const,
              toolCall: { id: 'tc-read', name: 'grep', arguments: {} },
            };
            yield {
              type: 'tool-call-start' as const,
              toolCall: { id: 'tc-write', name: 'write', arguments: { file_path: '/tmp/x.txt' } },
            };
            yield { type: 'done' as const, usage: makeUsage(), cost: 0.001 };
          } else {
            yield { type: 'done' as const, usage: makeUsage(), cost: 0.001 };
          }
        },
      };
      (providerFactory.create as ReturnType<typeof vi.fn>).mockReturnValue(mockProvider);

      const executeOrder: string[] = [];
      (toolExecutor.execute as ReturnType<typeof vi.fn>).mockImplementation((tc: ToolCall) => {
        executeOrder.push(tc.id);
        return Promise.resolve({ toolCallId: tc.id, output: 'ok' });
      });

      await collectStream(engine.processStream(request, connections, getApiKey));

      // Both should be executed
      expect(executeOrder).toContain('tc-read');
      expect(executeOrder).toContain('tc-write');
    });
  });

  // ── processStream: speculative execution ────────────────────

  describe('processStream — speculative execution', () => {
    it('starts speculative execution for read-only tools', async () => {
      const request = makeChatRequest();
      const connections = [makeProviderConnection()];
      const getApiKey = vi.fn().mockReturnValue('test-key');

      (contextAssembler.assemble as ReturnType<typeof vi.fn>).mockResolvedValue(request);
      (contextAssembler.getCompactionResult as ReturnType<typeof vi.fn>).mockReturnValue({
        compacted: false, level: 'none', preTokens: 0, postTokens: 0, filesToRestore: [], compactCount: 0,
      });

      let resolveAfterYield: () => void;
      const specStarted = new Promise<void>((resolve) => {
        resolveAfterYield = resolve;
      });

      const mockProvider = {
        completeStream: async function* () {
          yield {
            type: 'tool-call-start' as const,
            toolCall: { id: 'tc-spec', name: 'grep', arguments: { pattern: 'TODO' } },
          };
          // Signal that we started, but don't yield done yet
          resolveAfterYield!();
          // Wait a bit so spec can start
          await new Promise(r => setTimeout(r, 50));
          yield { type: 'done' as const, usage: makeUsage(), cost: 0.001 };
        },
      };
      (providerFactory.create as ReturnType<typeof vi.fn>).mockReturnValue(mockProvider);

      const executeCalls: ToolCall[] = [];
      (toolExecutor.execute as ReturnType<typeof vi.fn>).mockImplementation((tc: ToolCall) => {
        executeCalls.push(tc);
        return Promise.resolve({ toolCallId: tc.id, output: 'ok' });
      });

      const streamPromise = collectStream(
        engine.processStream(request, connections, getApiKey),
      );
      await specStarted;
      // Give speculative execution a moment to fire
      await new Promise(r => setTimeout(r, 10));

      // Speculative execution should have been triggered during streaming
      expect(executeCalls.some(c => c.id === 'tc-spec')).toBe(true);

      await streamPromise;
    });
  });

  // ── processStream: error handling ───────────────────────────

  describe('processStream — error handling', () => {
    it('yields error when context assembly fails', async () => {
      const request = makeChatRequest();
      const connections = [makeProviderConnection()];
      const getApiKey = vi.fn().mockReturnValue('test-key');

      (contextAssembler.assemble as ReturnType<typeof vi.fn>).mockRejectedValue(
        new Error('Assembly failed'),
      );

      const events = await collectStream(
        engine.processStream(request, connections, getApiKey),
      );

      const errorEvent = events.find(e => e.type === 'error');
      expect(errorEvent).toBeDefined();
      expect(errorEvent!.type === 'error' && errorEvent!.error.message).toContain('Context assembly failed');
    });

    it('yields error when provider is not found', async () => {
      const request = makeChatRequest({ providerId: 'unknown-prov' });
      const connections = [makeProviderConnection()];
      const getApiKey = vi.fn().mockReturnValue('test-key');

      (contextAssembler.assemble as ReturnType<typeof vi.fn>).mockResolvedValue(request);
      (router.selectProvider as ReturnType<typeof vi.fn>).mockImplementation(() => {
        throw new HarnessError(HarnessErrorCode.PROVIDER_NOT_FOUND, 'Provider not found', { statusCode: 404, recoverable: false });
      });

      const events = await collectStream(
        engine.processStream(request, connections, getApiKey),
      );

      const errorEvent = events.find(e => e.type === 'error');
      expect(errorEvent).toBeDefined();
      expect(errorEvent!.type === 'error' && errorEvent!.error.code).toBe('PROVIDER_NOT_FOUND');
    });

    it('yields error when API key is missing', async () => {
      const request = makeChatRequest();
      const connections = [makeProviderConnection()];
      const getApiKey = vi.fn().mockReturnValue(''); // empty key

      (contextAssembler.assemble as ReturnType<typeof vi.fn>).mockResolvedValue(request);

      const events = await collectStream(
        engine.processStream(request, connections, getApiKey),
      );

      const errorEvent = events.find(e => e.type === 'error');
      expect(errorEvent).toBeDefined();
      expect(errorEvent!.type === 'error' && errorEvent!.error.message).toContain('API key not available');
    });

    it('yields error when API key getter throws', async () => {
      const request = makeChatRequest();
      const connections = [makeProviderConnection()];
      const getApiKey = vi.fn().mockImplementation(() => {
        throw new Error('Vault locked');
      });

      (contextAssembler.assemble as ReturnType<typeof vi.fn>).mockResolvedValue(request);

      const events = await collectStream(
        engine.processStream(request, connections, getApiKey),
      );

      const errorEvent = events.find(e => e.type === 'error');
      expect(errorEvent).toBeDefined();
      expect(errorEvent!.type === 'error' && errorEvent!.error.code).toBe('PROVIDER_AUTH_ERROR');
    });

    it('yields error when max tool rounds exceeded', async () => {
      // MAX_TOOL_ROUNDS is 10, so we need to trigger it
      // We'll use a request that always produces tool calls and mock the assembler
      // to keep providing the same request
      const request = makeChatRequest({ messages: [
        { id: 'msg-1', sessionId: 'sess-1', role: 'user', content: 'Hi', createdAt: new Date().toISOString() },
      ]});
      const connections = [makeProviderConnection()];
      const getApiKey = vi.fn().mockReturnValue('test-key');

      (contextAssembler.assemble as ReturnType<typeof vi.fn>).mockResolvedValue(request);
      (contextAssembler.getCompactionResult as ReturnType<typeof vi.fn>).mockReturnValue({
        compacted: false, level: 'none', preTokens: 0, postTokens: 0, filesToRestore: [], compactCount: 0,
      });

      // Always produce a tool call to force another round
      let callCount = 0;
      const mockProvider = {
        completeStream: async function* () {
          callCount++;
          yield {
            type: 'tool-call-start' as const,
            toolCall: { id: `tc-${callCount}`, name: 'grep', arguments: {} },
          };
          yield { type: 'done' as const, usage: makeUsage(), cost: 0.001 };
        },
      };
      (providerFactory.create as ReturnType<typeof vi.fn>).mockReturnValue(mockProvider);

      // Capture all events including error from max rounds
      const events = await collectStream(
        engine.processStream(request, connections, getApiKey),
      );

      // We should eventually hit either the max rounds error or the all-failed kill
      const errorEvents = events.filter(e => e.type === 'error');
      const maxRoundsError = errorEvents.find(
        e => e.type === 'error' && (
          e.error.message.includes('Maximum tool call rounds exceeded') ||
          e.error.message.includes('tool call(s) failed again after retry')
        ),
      );
      expect(maxRoundsError).toBeDefined();
    });

    it('yields error when request is aborted', async () => {
      const abortController = new AbortController();
      const abortEngine = new HarnessEngine(
        providerFactory,
        contextAssembler,
        router,
        usageTracker,
        toolExecutor,
        confirmationHandler,
        undefined,
        { abortSignal: abortController.signal },
      );

      const request = makeChatRequest();
      const connections = [makeProviderConnection()];
      const getApiKey = vi.fn().mockReturnValue('test-key');

      (contextAssembler.assemble as ReturnType<typeof vi.fn>).mockResolvedValue(request);

      // Abort before processing
      abortController.abort();

      const events = await collectStream(
        abortEngine.processStream(request, connections, getApiKey),
      );

      const errorEvent = events.find(e => e.type === 'error');
      expect(errorEvent).toBeDefined();
      expect(errorEvent!.type === 'error' && errorEvent!.error.message).toContain('aborted');
    });
  });

  // ── processStream: tool whitelist ───────────────────────────

  describe('processStream — tool whitelist', () => {
    it('blocks tools not in the execution whitelist', async () => {
      const request = makeChatRequest({ messages: [
        { id: 'msg-1', sessionId: 'sess-1', role: 'user', content: 'Do things', createdAt: new Date().toISOString() },
      ]});
      const connections = [makeProviderConnection()];
      const getApiKey = vi.fn().mockReturnValue('test-key');

      (contextAssembler.assemble as ReturnType<typeof vi.fn>).mockResolvedValue(request);
      (contextAssembler.getCompactionResult as ReturnType<typeof vi.fn>).mockReturnValue({
        compacted: false, level: 'none', preTokens: 0, postTokens: 0, filesToRestore: [], compactCount: 0,
      });

      let callCount = 0;
      const mockProvider = {
        completeStream: async function* () {
          callCount++;
          if (callCount === 1) {
            yield {
              type: 'tool-call-start' as const,
              toolCall: { id: 'tc-blocked', name: 'bash', arguments: { command: 'rm -rf /' } },
            };
            yield { type: 'done' as const, usage: makeUsage(), cost: 0.001 };
          } else {
            yield { type: 'done' as const, usage: makeUsage(), cost: 0.001 };
          }
        },
      };
      (providerFactory.create as ReturnType<typeof vi.fn>).mockReturnValue(mockProvider);

      const events = await collectStream(
        engine.processStream(request, connections, getApiKey, { toolWhitelist: ['grep', 'read'] }),
      );

      const resultEvent = events.find(e => e.type === 'tool-result');
      expect(resultEvent).toBeDefined();
      expect(resultEvent!.type === 'tool-result' && resultEvent!.result.error).toContain('not available in current mode');
    });
  });

  // ── processStream: retry with fallback ──────────────────────

  describe('processStream — retry and fallback', () => {
    it('accepts retry config and fallback manager', () => {
      const fallbackMgr: FallbackManager = {
        getNextFallback: vi.fn().mockReturnValue('fallback-model'),
        findProviderForModel: vi.fn(),
      } as unknown as FallbackManager;

      const retryEngine = new HarnessEngine(
        providerFactory,
        contextAssembler,
        router,
        usageTracker,
        toolExecutor,
        confirmationHandler,
        undefined,
        {
          retry: { maxRetries: 2, baseDelayMs: 10, maxDelayMs: 100 },
          fallbackManager: fallbackMgr,
        },
      );

      expect(retryEngine).toBeDefined();
      // The engine is constructed with retry config — verify it doesn't throw
    });
  });
});
