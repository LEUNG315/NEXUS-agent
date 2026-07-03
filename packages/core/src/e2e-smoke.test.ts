import { describe, it, expect, vi, beforeEach } from 'vitest';
import type {
  ChatRequest,
  HarnessStreamEvent,
  ProviderConnection,
  UnifiedMessage,
  ModelInfo,
  ToolCall,
  TokenUsage,
} from '@nexus-ai/shared';
import { HarnessError, HarnessErrorCode } from '@nexus-ai/shared';
import { HarnessEngine } from './engine/HarnessEngine.js';
import { ProviderFactory } from './providers/ProviderFactory.js';
import { ContextAssembler } from './engine/ContextAssembler.js';
import { Router } from './engine/Router.js';
import { UsageTracker } from './policy/UsageTracker.js';
import { BaseProvider } from './providers/BaseProvider.js';
import type { ProviderType } from '@nexus-ai/shared';

// ── fixture data ────────────────────────────────────────────────

const mockModel: ModelInfo = {
  id: 'gpt-4o',
  name: 'GPT-4o',
  contextWindow: 128000,
  maxOutputTokens: 16384,
  supportsVision: true,
  supportsTools: true,
  tier: 'capable',
  pricing: { inputPer1k: 0.005, outputPer1k: 0.015 },
};

const mockConnection: ProviderConnection = {
  id: 'openai-1',
  name: 'OpenAI',
  type: 'openai',
  baseUrl: 'https://api.openai.com/v1',
  enabled: true,
  models: [mockModel],
  createdAt: '2025-01-01T00:00:00.000Z',
  updatedAt: '2025-01-01T00:00:00.000Z',
};

const emptyUsage: TokenUsage = {
  inputTokens: 100,
  outputTokens: 50,
  totalTokens: 150,
};

function makeRequest(overrides: Partial<ChatRequest> = {}): ChatRequest {
  return {
    sessionId: 'session-1',
    messages: [],
    providerId: 'openai-1',
    modelId: 'gpt-4o',
    ...overrides,
  };
}

function makeUserMsg(content: string): UnifiedMessage {
  return {
    id: crypto.randomUUID(),
    sessionId: 'session-1',
    role: 'user',
    content,
    createdAt: new Date().toISOString(),
  };
}

// ── mock provider ───────────────────────────────────────────────

/**
 * A mock provider that yields preconfigured event sequences.
 * Supports multi-turn: each call to completeStream() consumes the next
 * set of events from the `responses` array.
 */
class MockStreamingProvider extends BaseProvider {
  readonly providerType: ProviderType = 'openai';
  private callIndex = 0;

  constructor(private responses: HarnessStreamEvent[][]) {
    super();
  }

  async *completeStream(_request: ChatRequest): AsyncGenerator<HarnessStreamEvent> {
    const events =
      this.callIndex < this.responses.length
        ? this.responses[this.callIndex++]
        : this.responses[this.responses.length - 1];
    for (const event of events) {
      yield event;
    }
  }

  async complete(_request: ChatRequest): Promise<UnifiedMessage> {
    return {
      id: crypto.randomUUID(),
      sessionId: _request.sessionId,
      role: 'assistant',
      content: 'Mock complete response',
      tokenUsage: { inputTokens: 50, outputTokens: 25, totalTokens: 75 },
      createdAt: new Date().toISOString(),
    };
  }

  listModels(): ModelInfo[] {
    return [mockModel];
  }

  countTokens(_text: string): number {
    return Math.ceil(_text.length / 4);
  }

  validateConfig(_config: ProviderConnection): boolean {
    return true;
  }
}

// ── engine factory (with mocked deps) ────────────────────────────

interface EngineFixtures {
  engine: HarnessEngine;
  providerFactory: ProviderFactory;
  contextAssembler: ContextAssembler;
  router: Router;
  usageTracker: UsageTracker;
  mockProvider: MockStreamingProvider;
}

function createEngine(responses: HarnessStreamEvent[][] = []): EngineFixtures {
  const contextAssembler = new ContextAssembler();
  const router = new Router();
  const usageTracker = new UsageTracker();
  const providerFactory = new ProviderFactory();
  const mockProvider = new MockStreamingProvider(responses);

  // Register model for cost calculation
  usageTracker.registerModel('openai-1', mockModel);

  // Mock ProviderFactory.create to return our mock provider
  vi.spyOn(providerFactory, 'create').mockReturnValue(mockProvider as unknown as BaseProvider);

  // Mock Router methods
  vi.spyOn(router, 'selectProvider').mockReturnValue(mockConnection);
  vi.spyOn(router, 'selectModel').mockReturnValue({
    provider: mockConnection,
    model: mockModel,
    reason: 'test',
  });

  const engine = new HarnessEngine(
    providerFactory,
    contextAssembler,
    router,
    usageTracker,
  );

  return { engine, providerFactory, contextAssembler, router, usageTracker, mockProvider };
}

/** Collect all events from an async generator into an array. */
async function collect<T>(gen: AsyncGenerator<T>): Promise<T[]> {
  const items: T[] = [];
  for await (const item of gen) {
    items.push(item);
  }
  return items;
}

// Type-narrowed accessor helpers for union-typed events
function getTextContent(e: HarnessStreamEvent): string {
  return (e as { type: 'text-delta'; content: string }).content ?? '';
}
function getToolCall(e: HarnessStreamEvent): ToolCall {
  return (e as { type: 'tool-call-start'; toolCall: ToolCall }).toolCall;
}
function getToolResult(e: HarnessStreamEvent): { toolCallId: string; output: string; error?: string } {
  return (e as { type: 'tool-result'; result: { toolCallId: string; output: string; error?: string } }).result;
}
function getError(e: HarnessStreamEvent): HarnessError {
  return (e as { type: 'error'; error: HarnessError }).error;
}
function getUsage(e: HarnessStreamEvent): TokenUsage {
  return (e as { type: 'done'; usage: TokenUsage }).usage;
}
function getCompactResult(e: HarnessStreamEvent): { level: string; preTokens: number; postTokens: number; compactCount: number } {
  return (e as { type: 'context-compacted'; result: { level: string; preTokens: number; postTokens: number; compactCount: number } }).result;
}

// ── tests ────────────────────────────────────────────────────────

describe('HarnessEngine e2e smoke', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  // ── 1. User message → assistant response ──────────────────

  describe('simple user -> assistant flow', () => {
    it('yields text-delta and done events for a simple response', async () => {
      const responses: HarnessStreamEvent[][] = [
        [
          { type: 'text-delta', content: 'Hello' },
          { type: 'text-delta', content: ' world!' },
          { type: 'done', usage: emptyUsage, cost: 0.001 },
        ],
      ];

      const { engine } = createEngine(responses);
      const request = makeRequest({ messages: [makeUserMsg('Hi!')] });
      const getApiKey = () => 'sk-test-key';

      const events = await collect(engine.processStream(request, [mockConnection], getApiKey));

      // Should have text-delta events and a final done event
      const textEvents = events.filter((e) => e.type === 'text-delta');
      const doneEvent = events.find((e) => e.type === 'done');

      expect(textEvents.length).toBeGreaterThanOrEqual(1);
      const fullText = textEvents.map((e) => getTextContent(e)).join('');
      expect(fullText).toContain('Hello');
      expect(doneEvent).toBeDefined();
      expect(getUsage(doneEvent!)).toEqual(emptyUsage);
    });

    it('yields thinking-delta events when provider sends them', async () => {
      const responses: HarnessStreamEvent[][] = [
        [
          { type: 'thinking-delta', content: 'Let me think...' },
          { type: 'text-delta', content: 'The answer is 42.' },
          { type: 'done', usage: emptyUsage, cost: 0.001 },
        ],
      ];

      const { engine } = createEngine(responses);
      const request = makeRequest({ messages: [makeUserMsg('What is the answer?')] });
      const getApiKey = () => 'sk-test-key';

      const events = await collect(engine.processStream(request, [mockConnection], getApiKey));

      const thinkingEvents = events.filter((e) => e.type === 'thinking-delta');
      expect(thinkingEvents.length).toBeGreaterThanOrEqual(1);
      const finalDone = events.find((e) => e.type === 'done');
      expect(finalDone).toBeDefined();
    });

    it('forwards error events from the provider', async () => {
      const err = new HarnessError(
        HarnessErrorCode.PROVIDER_API_ERROR,
        'API overloaded',
        { statusCode: 500, recoverable: false },
      );
      const responses: HarnessStreamEvent[][] = [
        [{ type: 'error', error: err }],
      ];

      const { engine } = createEngine(responses);
      const request = makeRequest({ messages: [makeUserMsg('test')] });
      const getApiKey = () => 'sk-test-key';

      const events = await collect(engine.processStream(request, [mockConnection], getApiKey));

      const errorEvent = events.find((e) => e.type === 'error');
      expect(errorEvent).toBeDefined();
      expect(getError(errorEvent!).message).toBe('API overloaded');
    });
  });

  // ── 2. Tool call -> tool result -> assistant response ──────

  describe('tool call round-trip', () => {
    function makeToolExecutorMock() {
      return {
        execute: vi.fn().mockResolvedValue({
          toolCallId: 'tc-1',
          output: '/home/user/project/index.ts',
          error: undefined,
        } satisfies { toolCallId: string; output: string; error?: string }),
        getToolRegistry: vi.fn().mockReturnValue({
          get: () => ({
            definition: { name: 'file-read', description: '', parameters: { type: 'object' as const, properties: {}, required: [] }, requiresConfirmation: false },
            permission: 'allow' as const,
            handler: async () => ({ toolCallId: '', output: '' }),
          }),
        } as any),
      } as any;
    }

    it('executes a single tool call and continues to assistant response', async () => {
      const toolExecutor = makeToolExecutorMock();

      const toolCall: ToolCall = { id: 'tc-1', name: 'file-read', arguments: { path: 'index.ts' } };

      const responses: HarnessStreamEvent[][] = [
        // Turn 1: provider returns a tool call
        [
          { type: 'tool-call-start', toolCall },
          { type: 'done', usage: emptyUsage, cost: 0.001 },
        ],
        // Turn 2: after tool result, provider returns final text
        [
          { type: 'text-delta', content: 'The file contains: export const x = 1;' },
          { type: 'done', usage: { inputTokens: 200, outputTokens: 100, totalTokens: 300 }, cost: 0.002 },
        ],
      ];

      const { contextAssembler, router, usageTracker, providerFactory } = createEngine(responses);

      const engine = new HarnessEngine(
        providerFactory,
        contextAssembler,
        router,
        usageTracker,
        toolExecutor,
      );

      const request = makeRequest({ messages: [makeUserMsg('Read index.ts')] });
      const getApiKey = () => 'sk-test-key';

      const events = await collect(engine.processStream(request, [mockConnection], getApiKey));

      const toolStartEvents = events.filter((e) => e.type === 'tool-call-start');
      const toolResultEvents = events.filter((e) => e.type === 'tool-result');
      const textEvents = events.filter((e) => e.type === 'text-delta');
      const doneEvent = events.find((e) => e.type === 'done');

      expect(toolStartEvents.length).toBe(1);
      expect(toolResultEvents.length).toBe(1);
      expect(getToolResult(toolResultEvents[0]).toolCallId).toBe('tc-1');
      expect(textEvents.length).toBeGreaterThanOrEqual(1);
      expect(doneEvent).toBeDefined();
    });

    it('executes multiple parallel read tool calls', async () => {
      const toolExecutor = {
        execute: vi.fn().mockImplementation(async (tc: any) => ({
          toolCallId: tc.id,
          output: `content of ${tc.arguments.path}`,
          error: undefined,
        })),
        getToolRegistry: vi.fn().mockReturnValue({
          get: () => ({
            definition: { name: 'file-read', description: '', parameters: { type: 'object' as const, properties: {}, required: [] }, requiresConfirmation: false },
            permission: 'allow' as const,
            handler: async () => ({ toolCallId: '', output: '' }),
          }),
        } as any),
      } as any;
      const execSpy = toolExecutor.execute;

      const toolCall1: ToolCall = { id: 'tc-1', name: 'file-read', arguments: { path: 'a.ts' } };
      const toolCall2: ToolCall = { id: 'tc-2', name: 'file-read', arguments: { path: 'b.ts' } };
      const toolCall3: ToolCall = { id: 'tc-3', name: 'grep', arguments: { pattern: 'TODO' } };

      const responses: HarnessStreamEvent[][] = [
        [
          { type: 'tool-call-start', toolCall: toolCall1 },
          { type: 'tool-call-start', toolCall: toolCall2 },
          { type: 'tool-call-start', toolCall: toolCall3 },
          { type: 'done', usage: emptyUsage, cost: 0.001 },
        ],
        [
          { type: 'text-delta', content: 'All files checked.' },
          { type: 'done', usage: { inputTokens: 300, outputTokens: 200, totalTokens: 500 }, cost: 0.003 },
        ],
      ];

      const { contextAssembler, router, usageTracker, providerFactory } = createEngine(responses);
      const engine = new HarnessEngine(providerFactory, contextAssembler, router, usageTracker, toolExecutor);

      const request = makeRequest({ messages: [makeUserMsg('Read a.ts and b.ts, grep for TODO')] });
      const getApiKey = () => 'sk-test-key';

      const events = await collect(engine.processStream(request, [mockConnection], getApiKey));

      const toolStartEvents = events.filter((e) => e.type === 'tool-call-start');
      const toolResultEvents = events.filter((e) => e.type === 'tool-result');
      const doneEvent = events.find((e) => e.type === 'done');

      expect(toolStartEvents.length).toBe(3);
      expect(toolResultEvents.length).toBe(3);
      // All three reads should have been executed
      expect(execSpy).toHaveBeenCalledTimes(3);
      expect(doneEvent).toBeDefined();
    });

    it('handles tool whitelist enforcement', async () => {
      const toolExecutor = {
        execute: vi.fn().mockResolvedValue({
          toolCallId: 'tc-1',
          output: 'file content',
          error: undefined,
        }),
        getToolRegistry: vi.fn().mockReturnValue({
          get: () => ({
            definition: { name: 'file-read', description: '', parameters: { type: 'object' as const, properties: {}, required: [] }, requiresConfirmation: false },
            permission: 'allow' as const,
            handler: async () => ({ toolCallId: '', output: '' }),
          }),
        } as any),
      } as any;

      const allowedTool: ToolCall = { id: 'tc-read', name: 'file-read', arguments: { path: 'x.ts' } };
      const blockedTool: ToolCall = { id: 'tc-edit', name: 'file-edit', arguments: { path: 'x.ts', content: 'new' } };

      const responses: HarnessStreamEvent[][] = [
        [
          { type: 'tool-call-start', toolCall: allowedTool },
          { type: 'tool-call-start', toolCall: blockedTool },
          { type: 'done', usage: emptyUsage, cost: 0.001 },
        ],
        [
          { type: 'text-delta', content: 'Done.' },
          { type: 'done', usage: { inputTokens: 100, outputTokens: 50, totalTokens: 150 }, cost: 0.001 },
        ],
      ];

      const { contextAssembler, router, usageTracker, providerFactory } = createEngine(responses);
      const engine = new HarnessEngine(providerFactory, contextAssembler, router, usageTracker, toolExecutor);

      const request = makeRequest({ messages: [makeUserMsg('Read and edit x.ts')] });
      const getApiKey = () => 'sk-test-key';

      const events = await collect(
        engine.processStream(request, [mockConnection], getApiKey, {
          toolWhitelist: ['file-read'],
        }),
      );

      const toolResultEvents = events.filter((e) => e.type === 'tool-result');
      expect(toolResultEvents.length).toBe(2);

      const results = toolResultEvents.map((e) => getToolResult(e));
      const blockedResult = results.find((r) => r.toolCallId === 'tc-edit');
      expect(blockedResult).toBeDefined();
      expect(blockedResult!.error).toContain('not available');
    });
  });

  // ── 3. Streaming response handling ────────────────────────

  describe('streaming response handling', () => {
    it('accumulates text-delta content across multiple events', async () => {
      const htmlResponse = '<html><body><h1>Hello World</h1></body></html>';
      const chunks: HarnessStreamEvent[][] = [
        [
          ...htmlResponse.match(/.{1,5}/g)!.map((chunk) => ({
            type: 'text-delta' as const,
            content: chunk,
          })),
          { type: 'done', usage: emptyUsage, cost: 0.001 },
        ],
      ];

      const { engine } = createEngine(chunks);
      const request = makeRequest({ messages: [makeUserMsg('Show HTML')] });
      const getApiKey = () => 'sk-test-key';

      const events = await collect(engine.processStream(request, [mockConnection], getApiKey));

      const accumulatedText = events
        .filter((e) => e.type === 'text-delta')
        .map((e) => getTextContent(e))
        .join('');
      expect(accumulatedText).toBe(htmlResponse);
    });

    it('handles empty provider response gracefully', async () => {
      const responses: HarnessStreamEvent[][] = [
        [{ type: 'done', usage: emptyUsage, cost: 0 }],
      ];

      const { engine } = createEngine(responses);
      const request = makeRequest({ messages: [makeUserMsg('')] });
      const getApiKey = () => 'sk-test-key';

      const events = await collect(engine.processStream(request, [mockConnection], getApiKey));

      const doneEvent = events.find((e) => e.type === 'done');
      expect(doneEvent).toBeDefined();
      // No tool calls, so the stream should end with 'done'
      expect(events[events.length - 1].type).toBe('done');
    });
  });

  // ── 4. Context compaction cycle ───────────────────────────

  describe('context compaction cycle', () => {
    it('yields context-compacted event when ContextAssembler compacts', async () => {
      // Build enough messages to trigger L1 snip compaction
      const manyMessages = Array.from({ length: 60 }, (_, i) =>
        makeUserMsg(`Message number ${i} `.repeat(10000)),
      );

      const responses: HarnessStreamEvent[][] = [
        [{ type: 'text-delta', content: 'Got it.' }, { type: 'done', usage: emptyUsage, cost: 0.001 }],
      ];

      const { contextAssembler, router, usageTracker, providerFactory } = createEngine(responses);

      // Use the real ContextAssembler, not mocked
      const engine = new HarnessEngine(
        providerFactory,
        contextAssembler,
        router,
        usageTracker,
      );

      const request = makeRequest({ messages: manyMessages });
      const getApiKey = () => 'sk-test-key';

      const events = await collect(engine.processStream(request, [mockConnection], getApiKey));

      const compactedEvent = events.find((e) => e.type === 'context-compacted');
      expect(compactedEvent).toBeDefined();
      const result = getCompactResult(compactedEvent!);
      expect(result.level).toBeDefined();
      expect(result.preTokens).toBeGreaterThan(0);
      expect(result.postTokens).toBeGreaterThan(0);
    });
  });

  // ── 5. Max tool rounds guard ──────────────────────────────

  describe('max tool rounds guard', () => {
    it('yields error when maximum tool rounds exceeded', async () => {
      const toolExecutor = {
        execute: vi.fn().mockResolvedValue({
          toolCallId: 'tc-1',
          output: 'result',
          error: undefined,
        }),
        getToolRegistry: vi.fn().mockReturnValue({
          get: () => ({
            definition: { name: 'bash', description: '', parameters: { type: 'object' as const, properties: {}, required: [] }, requiresConfirmation: false },
            permission: 'allow' as const,
            handler: async () => ({ toolCallId: '', output: '' }),
          }),
        } as any),
      } as any;

      // Each turn returns a tool call, causing an infinite loop until MAX_TOOL_ROUNDS=10
      const toolCall: ToolCall = { id: 'tc-loop', name: 'bash', arguments: { command: 'echo loop' } };
      const turnResponse: HarnessStreamEvent[] = [
        { type: 'tool-call-start', toolCall },
        { type: 'done', usage: emptyUsage, cost: 0.001 },
      ];
      // Provide enough responses for all 10 rounds
      const responses: HarnessStreamEvent[][] = Array.from({ length: 15 }, () => turnResponse);

      const { contextAssembler, router, usageTracker, providerFactory } = createEngine(responses);
      const engine = new HarnessEngine(providerFactory, contextAssembler, router, usageTracker, toolExecutor);

      const request = makeRequest({ messages: [makeUserMsg('Loop forever')] });
      const getApiKey = () => 'sk-test-key';

      const events = await collect(engine.processStream(request, [mockConnection], getApiKey));

      const errorEvent = events.find((e) => e.type === 'error');
      expect(errorEvent).toBeDefined();
      expect(getError(errorEvent!).message).toContain('tool call(s) failed again after retry');
    });
  });

  // ── 6. Provider not found error ───────────────────────────

  describe('provider selection error', () => {
    it('yields error when provider is not found', async () => {
      const { engine, router } = createEngine();
      // Override: make selectProvider throw
      vi.spyOn(router, 'selectProvider').mockImplementation(() => {
        throw new HarnessError(
          HarnessErrorCode.PROVIDER_NOT_FOUND,
          'Provider not found or disabled: bad-id',
          { statusCode: 404, recoverable: false },
        );
      });

      const request = makeRequest({ providerId: 'bad-id' });
      const getApiKey = () => 'sk-test-key';

      const events = await collect(engine.processStream(request, [mockConnection], getApiKey));

      const errorEvent = events.find((e) => e.type === 'error');
      expect(errorEvent).toBeDefined();
      expect(getError(errorEvent!).message).toContain('not found');
    });
  });

  // ── 7. complete (non-streaming) method ────────────────────

  describe('complete method', () => {
    it('returns assistant message with token usage tracked', async () => {
      const responses: HarnessStreamEvent[][] = [];
      const { engine, usageTracker } = createEngine(responses);

      const request = makeRequest({ messages: [makeUserMsg('Hello')] });
      const getApiKey = () => 'sk-test-key';

      const result = await engine.complete(request, [mockConnection], getApiKey);

      expect(result.role).toBe('assistant');
      expect(result.content).toBeDefined();

      // Usage should have been tracked
      const sessionUsage = usageTracker.getSessionUsage('session-1');
      expect(sessionUsage).toBeDefined();
      expect(sessionUsage!.tokens).toBeGreaterThan(0);
    });
  });
});
