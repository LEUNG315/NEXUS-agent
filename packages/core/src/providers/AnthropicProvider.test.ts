import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AnthropicProvider } from './AnthropicProvider.js';
import { HarnessError, HarnessErrorCode } from '@nexus-ai/shared';
import type { ProviderConnection, ChatRequest, UnifiedMessage } from '@nexus-ai/shared';

// ── Helpers ────────────────────────────────────────────────────────

function makeConfig(overrides?: Partial<ProviderConnection>): ProviderConnection {
  return {
    id: 'anthropic-1',
    name: 'Anthropic',
    type: 'anthropic',
    baseUrl: 'https://api.anthropic.com/v1',
    enabled: true,
    models: [
      {
        id: 'claude-sonnet-4-20250514',
        name: 'Claude Sonnet 4',
        contextWindow: 200000,
        maxOutputTokens: 4096,
        supportsVision: true,
        supportsTools: true,
        tier: 'balanced',
        pricing: { inputPer1k: 0.003, outputPer1k: 0.015 },
      },
    ],
    createdAt: '2025-01-01T00:00:00.000Z',
    updatedAt: '2025-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeRequest(overrides?: Partial<ChatRequest>): ChatRequest {
  return {
    sessionId: 'session-1',
    messages: [
      {
        id: 'msg-1',
        sessionId: 'session-1',
        role: 'user',
        content: 'Hello, how are you?',
        createdAt: '2025-01-01T00:00:00.000Z',
      },
    ],
    providerId: 'anthropic-1',
    modelId: 'claude-sonnet-4-20250514',
    ...overrides,
  };
}

/** Build an SSE-formatted ReadableStream from events. */
function sseStream(events: Array<{ event?: string; data: unknown }>): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  const chunks = events.map((e) => {
    let text = '';
    if (e.event) text += `event: ${e.event}\n`;
    text += `data: ${JSON.stringify(e.data)}\n\n`;
    return encoder.encode(text);
  });
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
}

/** Create a non-streaming Response with JSON body. */
function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/** Mock crypto.randomUUID for deterministic message IDs. */
const UUID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

// ── Tests ──────────────────────────────────────────────────────────

describe('AnthropicProvider', () => {
  let provider: AnthropicProvider;
  let fetchMock: ReturnType<typeof vi.fn>;
  const getApiKey = () => 'sk-ant-test-key';

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('crypto', { randomUUID: () => UUID });
    provider = new AnthropicProvider(makeConfig(), getApiKey);
  });

  // ── Construction & config ──────────────────────────────────────

  it('sets providerType to "anthropic"', () => {
    expect(provider.providerType).toBe('anthropic');
  });

  it('lists models from config', () => {
    const models = provider.listModels();
    expect(models).toHaveLength(1);
    expect(models[0].id).toBe('claude-sonnet-4-20250514');
  });

  it('counts tokens via estimateTokenCount', () => {
    const count = provider.countTokens('hello world');
    expect(typeof count).toBe('number');
    expect(count).toBeGreaterThan(0);
  });

  it('validates config with baseUrl and correct type', () => {
    expect(provider.validateConfig(makeConfig())).toBe(true);
    expect(provider.validateConfig(makeConfig({ baseUrl: '' }))).toBe(false);
    expect(provider.validateConfig(makeConfig({ type: 'openai' } as any))).toBe(false);
  });

  // ── complete() ─────────────────────────────────────────────────

  it('complete() returns a UnifiedMessage for a successful API call', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        id: 'msg_resp_1',
        type: 'message',
        role: 'assistant',
        content: [{ type: 'text', text: 'Hello! I am Claude.' }],
        model: 'claude-sonnet-4-20250514',
        usage: { input_tokens: 5, output_tokens: 7 },
      }),
    );

    const msg = await provider.complete(makeRequest());

    expect(msg.id).toBe(UUID);
    expect(msg.role).toBe('assistant');
    expect(msg.content).toBe('Hello! I am Claude.');
    expect(msg.tokenUsage).toEqual({
      inputTokens: 5,
      outputTokens: 7,
      totalTokens: 12,
    });
  });

  it('complete() sends correct request body', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        content: [{ type: 'text', text: 'OK' }],
        usage: { input_tokens: 1, output_tokens: 1 },
      }),
    );

    await provider.complete(
      makeRequest({
        modelId: 'claude-opus-4-20250514',
        maxTokens: 2048,
        temperature: 0.7,
      }),
    );

    const url = fetchMock.mock.calls[0][0];
    const init = fetchMock.mock.calls[0][1];
    const body = JSON.parse(init.body);

    expect(url).toBe('https://api.anthropic.com/v1/messages');
    expect(init.method).toBe('POST');
    expect(init.headers['Content-Type']).toBe('application/json');
    expect(init.headers['x-api-key']).toBe('sk-ant-test-key');
    expect(init.headers['anthropic-version']).toBe('2023-06-01');
    expect(body.model).toBe('claude-opus-4-20250514');
    expect(body.stream).toBe(false);
    expect(body.max_tokens).toBe(2048);
    expect(body.temperature).toBe(0.7);
  });

  it('complete() includes system prompt in body', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        content: [{ type: 'text', text: 'OK' }],
        usage: { input_tokens: 1, output_tokens: 1 },
      }),
    );

    await provider.complete(
      makeRequest({ systemPrompt: 'You are a coding assistant.' }),
    );

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.system).toBe('You are a coding assistant.');
  });

  it('complete() caches long system prompts', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        content: [{ type: 'text', text: 'OK' }],
        usage: { input_tokens: 1, output_tokens: 1 },
      }),
    );

    const longPrompt = 'x'.repeat(300);
    await provider.complete(makeRequest({ systemPrompt: longPrompt }));

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(Array.isArray(body.system)).toBe(true);
    expect(body.system[0]).toEqual({
      type: 'text',
      text: longPrompt,
      cache_control: { type: 'ephemeral' },
    });
  });

  it('complete() sends system message content as system prompt', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        content: [{ type: 'text', text: 'OK' }],
        usage: { input_tokens: 1, output_tokens: 1 },
      }),
    );

    await provider.complete(
      makeRequest({
        systemPrompt: undefined,
        messages: [
          {
            id: 'sys-1',
            sessionId: 'session-1',
            role: 'system',
            content: 'You are helpful.',
            createdAt: '2025-01-01T00:00:00.000Z',
          },
          {
            id: 'msg-1',
            sessionId: 'session-1',
            role: 'user',
            content: 'Hi',
            createdAt: '2025-01-01T00:00:00.000Z',
          },
        ],
      }),
    );

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.system).toBe('You are helpful.');
    // system message should be filtered from messages
    expect(body.messages).toHaveLength(1);
    expect(body.messages[0].role).toBe('user');
  });

  // ── complete() error handling ──────────────────────────────────

  it('complete() throws auth error when API key is missing', async () => {
    const noKeyProvider = new AnthropicProvider(makeConfig(), () => '');
    await expect(noKeyProvider.complete(makeRequest())).rejects.toThrow(HarnessError);
    await expect(noKeyProvider.complete(makeRequest())).rejects.toMatchObject({
      code: HarnessErrorCode.PROVIDER_AUTH_ERROR,
      statusCode: 401,
    });
  });

  it('complete() throws rate limit error for 429', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response('{"error":{"message":"Rate limited"}}', { status: 429 }),
    );

    const err = await provider.complete(makeRequest()).catch((e) => e);
    expect(err).toBeInstanceOf(HarnessError);
    expect(err.code).toBe(HarnessErrorCode.PROVIDER_RATE_LIMIT);
    expect(err.statusCode).toBe(429);
  });

  it('complete() throws auth error for 401', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response('Unauthorized', { status: 401 }),
    );

    await expect(provider.complete(makeRequest())).rejects.toMatchObject({
      code: HarnessErrorCode.PROVIDER_AUTH_ERROR,
      statusCode: 401,
    });
  });

  it('complete() throws API error for 503', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response('Service Unavailable', { status: 503 }),
    );

    await expect(provider.complete(makeRequest())).rejects.toMatchObject({
      code: HarnessErrorCode.PROVIDER_API_ERROR,
      statusCode: 503,
      recoverable: true,
    });
  });

  it('complete() throws API error when fetch itself fails', async () => {
    fetchMock.mockRejectedValueOnce(new Error('Connection refused'));

    await expect(provider.complete(makeRequest())).rejects.toMatchObject({
      code: HarnessErrorCode.PROVIDER_API_ERROR,
      statusCode: 502,
      recoverable: true,
    });
  });

  // ── complete() tool messages ───────────────────────────────────

  it('complete() formats tool_use blocks for assistant tool calls', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        content: [{ type: 'text', text: 'OK' }],
        usage: { input_tokens: 1, output_tokens: 1 },
      }),
    );

    await provider.complete(
      makeRequest({
        messages: [
          {
            id: 'msg-1',
            sessionId: 'session-1',
            role: 'user',
            content: 'Search for cats',
            createdAt: '2025-01-01T00:00:00.000Z',
          },
          {
            id: 'msg-2',
            sessionId: 'session-1',
            role: 'assistant',
            content: 'Let me search for that.',
            toolCalls: [
              { id: 'toolu_001', name: 'web_search', arguments: { query: 'cats' } },
            ],
            createdAt: '2025-01-01T00:00:00.000Z',
          },
          {
            id: 'msg-3',
            sessionId: 'session-1',
            role: 'tool',
            content: 'Found 10 results about cats.',
            toolResult: { toolCallId: 'toolu_001', output: 'Found 10 results about cats.' },
            createdAt: '2025-01-01T00:00:00.000Z',
          },
          {
            id: 'msg-4',
            sessionId: 'session-1',
            role: 'user',
            content: 'Thanks!',
            createdAt: '2025-01-01T00:00:00.000Z',
          },
        ],
      }),
    );

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    const messages = body.messages;

    // User message stays as plain text
    expect(messages[0].role).toBe('user');
    expect(messages[0].content).toBe('Search for cats');

    // Assistant message with tool_calls → array with text + tool_use blocks
    expect(messages[1].role).toBe('assistant');
    expect(Array.isArray(messages[1].content)).toBe(true);
    expect(messages[1].content[0]).toEqual({ type: 'text', text: 'Let me search for that.' });
    expect(messages[1].content[1]).toEqual({
      type: 'tool_use',
      id: 'toolu_001',
      name: 'web_search',
      input: { query: 'cats' },
    });

    // Tool result message → tool_result block
    expect(messages[2].role).toBe('user');
    expect(messages[2].content).toEqual([
      { type: 'tool_result', tool_use_id: 'toolu_001', content: 'Found 10 results about cats.' },
    ]);

    // Plain user message
    expect(messages[3].role).toBe('user');
    expect(messages[3].content).toBe('Thanks!');
  });

  it('complete() formats assistant tool_calls without preceding text', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        content: [{ type: 'text', text: 'OK' }],
        usage: { input_tokens: 1, output_tokens: 1 },
      }),
    );

    await provider.complete(
      makeRequest({
        messages: [
          {
            id: 'msg-1',
            sessionId: 'session-1',
            role: 'user',
            content: 'Search cats',
            createdAt: '2025-01-01T00:00:00.000Z',
          },
          {
            id: 'msg-2',
            sessionId: 'session-1',
            role: 'assistant',
            content: '',
            toolCalls: [
              { id: 'toolu_002', name: 'web_search', arguments: { query: 'cats' } },
            ],
            createdAt: '2025-01-01T00:00:00.000Z',
          },
        ],
      }),
    );

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    const assistantMsg = body.messages[1];
    // When content is empty string (falsy), no text block is pushed
    // Only the tool_use block is present
    expect(assistantMsg.content).toHaveLength(1);
    expect(assistantMsg.content[0]).toEqual({
      type: 'tool_use',
      id: 'toolu_002',
      name: 'web_search',
      input: { query: 'cats' },
    });
  });

  it('complete() formats tool_result with error', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        content: [{ type: 'text', text: 'OK' }],
        usage: { input_tokens: 1, output_tokens: 1 },
      }),
    );

    await provider.complete(
      makeRequest({
        messages: [
          {
            id: 'msg-1',
            sessionId: 'session-1',
            role: 'user',
            content: 'Search cats',
            createdAt: '2025-01-01T00:00:00.000Z',
          },
          {
            id: 'msg-2',
            sessionId: 'session-1',
            role: 'tool',
            content: '',
            toolResult: {
              toolCallId: 'toolu_err',
              output: '',
              error: 'Connection timeout',
            },
            createdAt: '2025-01-01T00:00:00.000Z',
          },
        ],
      }),
    );

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    const toolMsg = body.messages[1];
    expect(toolMsg.content).toEqual([
      {
        type: 'tool_result',
        tool_use_id: 'toolu_err',
        content: 'Error: Connection timeout\n',
      },
    ]);
  });

  // ── buildCachedMessages (tested via completeStream fetch body) ──

  it('places cache_control on messages beyond the 2 most recent', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        sseStream([{ data: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'ok' } } }]),
        { status: 200 },
      ),
    );

    const longContent = 'x'.repeat(250); // above MIN_CACHE_CHARS (200)
    const gen = provider.completeStream(
      makeRequest({
        messages: [
          {
            id: 'm-0', sessionId: 's', role: 'user', content: longContent,
            createdAt: '2025-01-01T00:00:00.000Z',
          },
          {
            id: 'm-1', sessionId: 's', role: 'assistant', content: longContent,
            createdAt: '2025-01-01T00:00:00.000Z',
          },
          {
            id: 'm-2', sessionId: 's', role: 'user', content: longContent,
            createdAt: '2025-01-01T00:00:00.000Z',
          },
          {
            id: 'm-3', sessionId: 's', role: 'assistant', content: longContent,
            createdAt: '2025-01-01T00:00:00.000Z',
          },
          {
            id: 'm-4', sessionId: 's', role: 'user', content: 'hi', // last
            createdAt: '2025-01-01T00:00:00.000Z',
          },
        ],
      }),
    );
    for await (const _ of gen) { /* consume */ }

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    const messages = body.messages;

    // First 3 messages (0,1,2) should have cache_control on content blocks
    // m-0: string content → wrapped in array with cache_control
    expect(Array.isArray(messages[0].content)).toBe(true);
    expect(messages[0].content[0]).toEqual({
      type: 'text',
      text: longContent,
      cache_control: { type: 'ephemeral' },
    });

    // m-1: also cached
    expect(Array.isArray(messages[1].content)).toBe(true);
    expect(messages[1].content[0].cache_control).toEqual({ type: 'ephemeral' });

    // m-2: also cached (3rd from end, with 5 messages, 2 uncached → index 2 < 5-2=3 → cached)
    expect(Array.isArray(messages[2].content)).toBe(true);
    expect(messages[2].content[0].cache_control).toEqual({ type: 'ephemeral' });

    // m-3 (4th message): within last 2, NOT cached — string content unchanged
    expect(typeof messages[3].content).toBe('string');

    // m-4 (5th message): last message, NOT cached
    expect(messages[4].content).toBe('hi');
  });

  it('skips caching for short messages (via completeStream)', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        sseStream([{ data: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'ok' } } }]),
        { status: 200 },
      ),
    );

    const gen = provider.completeStream(
      makeRequest({
        messages: [
          { id: 'm-0', sessionId: 's', role: 'user', content: 'short',
            createdAt: '2025-01-01T00:00:00.000Z' },
          { id: 'm-1', sessionId: 's', role: 'assistant', content: 'short',
            createdAt: '2025-01-01T00:00:00.000Z' },
          { id: 'm-2', sessionId: 's', role: 'user', content: 'last one',
            createdAt: '2025-01-01T00:00:00.000Z' },
        ],
      }),
    );
    for await (const _ of gen) { /* consume */ }

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    // Message 0 is short (< 200 chars), should NOT be cached — remains a string
    expect(typeof body.messages[0].content).toBe('string');
  });

  it('adds cache_control to last content block for array-content messages (via completeStream)', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        sseStream([{ data: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'ok' } } }]),
        { status: 200 },
      ),
    );

    // Use a tool call history with array content that's old enough to cache
    // Need enough preceding messages so the tool messages aren't in the "recent 2"
    const gen = provider.completeStream(
      makeRequest({
        messages: [
          {
            id: 'm-pre1', sessionId: 's', role: 'user',
            content: 'First question' + 'x'.repeat(200),
            createdAt: '2025-01-01T00:00:00.000Z',
          },
          {
            id: 'm-pre2', sessionId: 's', role: 'assistant',
            content: 'First answer' + 'x'.repeat(200),
            createdAt: '2025-01-01T00:00:00.000Z',
          },
          {
            id: 'm-0', sessionId: 's', role: 'user',
            content: 'Search for cats' + 'x'.repeat(200),
            createdAt: '2025-01-01T00:00:00.000Z',
          },
          {
            id: 'm-1', sessionId: 's', role: 'assistant',
            content: 'Let me search.',
            toolCalls: [{ id: 'tc1', name: 'search', arguments: { q: 'cats' } }],
            createdAt: '2025-01-01T00:00:00.000Z',
          },
          {
            id: 'm-2', sessionId: 's', role: 'tool',
            content: 'results...' + 'x'.repeat(200),
            toolResult: { toolCallId: 'tc1', output: 'results...' + 'x'.repeat(200) },
            createdAt: '2025-01-01T00:00:00.000Z',
          },
          {
            id: 'm-3', sessionId: 's', role: 'user',
            content: 'Latest message',
            createdAt: '2025-01-01T00:00:00.000Z',
          },
          {
            id: 'm-4', sessionId: 's', role: 'assistant',
            content: 'Latest reply',
            createdAt: '2025-01-01T00:00:00.000Z',
          },
        ],
      }),
    );
    for await (const _ of gen) { /* consume */ }

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    const messages = body.messages;

    // 7 msgs total, UNCACHED_RECENT_MESSAGES=2 → indices 0-4 cached, 5-6 not
    // m-pre1 (index 0): cached — long string → wrapped with cache_control
    expect(Array.isArray(messages[0].content)).toBe(true);

    // Find the cached assistant message with tool_use (it has array content)
    // The last block is tool_use, which does NOT get cache_control
    const assistantWithTools = messages.find(
      (m: any) => Array.isArray(m.content) && m.content.some((b: any) => b.type === 'tool_use'),
    );
    expect(assistantWithTools).toBeDefined();
    const toolUseLast = assistantWithTools.content[assistantWithTools.content.length - 1];
    expect(toolUseLast.type).toBe('tool_use');
    expect(toolUseLast.cache_control).toBeUndefined();

    // Find the cached tool_result message (it has array content with tool_result block)
    // tool_result blocks DO get cache_control when cached
    const toolResult = messages.find(
      (m: any) => Array.isArray(m.content) && m.content.some((b: any) => b.type === 'tool_result'),
    );
    expect(toolResult).toBeDefined();
    const resultLast = toolResult.content[toolResult.content.length - 1];
    expect(resultLast.type).toBe('tool_result');
    // Check whether this msg is cached: if its index < messages.length - 2, it gets cache_control
    const resultIndex = messages.indexOf(toolResult);
    if (resultIndex < messages.length - 2) {
      expect(resultLast.cache_control).toEqual({ type: 'ephemeral' });
    }

    // Last 2 messages should NOT be cached — plain strings
    expect(typeof messages[messages.length - 1].content).toBe('string');
    expect(typeof messages[messages.length - 2].content).toBe('string');
  });

  // ── completeStream() ───────────────────────────────────────────

  it('completeStream() yields text-delta events from SSE', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        sseStream([
          {
            event: 'message_start',
            data: {
              type: 'message_start',
              message: { usage: { input_tokens: 10, output_tokens: 0 } },
            },
          },
          {
            event: 'content_block_delta',
            data: {
              type: 'content_block_delta',
              index: 0,
              delta: { type: 'text_delta', text: 'Hello' },
            },
          },
          {
            event: 'content_block_delta',
            data: {
              type: 'content_block_delta',
              index: 0,
              delta: { type: 'text_delta', text: ' world' },
            },
          },
          {
            event: 'message_delta',
            data: {
              type: 'message_delta',
              usage: { output_tokens: 5 },
            },
          },
        ]),
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
      ),
    );

    const events = [];
    const gen = provider.completeStream(makeRequest());
    for await (const e of gen) events.push(e);

    // Should have text-delta events and a final done event
    const textEvents = events.filter((e) => e.type === 'text-delta');
    expect(textEvents).toHaveLength(2);
    expect(textEvents[0]).toEqual({ type: 'text-delta', content: 'Hello' });
    expect(textEvents[1]).toEqual({ type: 'text-delta', content: ' world' });

    const doneEvent = events.find((e) => e.type === 'done');
    expect(doneEvent).toBeDefined();
    expect(doneEvent!.usage.inputTokens).toBe(10);
    expect(doneEvent!.usage.outputTokens).toBe(5); // message_delta accumulates
  });

  it('completeStream() accumulates output tokens from message_delta', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        sseStream([
          {
            event: 'message_start',
            data: {
              type: 'message_start',
              message: {
                usage: {
                  input_tokens: 20,
                  output_tokens: 3,
                  cache_read_input_tokens: 50,
                  cache_creation_input_tokens: 10,
                },
              },
            },
          },
          {
            event: 'message_delta',
            data: { type: 'message_delta', usage: { output_tokens: 7 } },
          },
        ]),
        { status: 200 },
      ),
    );

    const events = [];
    for await (const e of provider.completeStream(makeRequest())) events.push(e);

    const done = events.find((e) => e.type === 'done');
    expect(done!.usage.inputTokens).toBe(20);
    expect(done!.usage.outputTokens).toBe(10); // 3 + 7
    expect(done!.usage.cacheReadTokens).toBe(50);
    expect(done!.usage.cacheCreationTokens).toBe(10);
  });

  it('completeStream() estimates tokens when no usage provided', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        sseStream([
          {
            data: {
              type: 'content_block_delta',
              delta: { type: 'text_delta', text: 'Some response text here' },
            },
          },
        ]),
        { status: 200 },
      ),
    );

    const events = [];
    for await (const e of provider.completeStream(makeRequest())) events.push(e);

    const done = events.find((e) => e.type === 'done');
    expect(done).toBeDefined();
    // Should have estimated tokens (non-zero)
    expect(done!.usage.outputTokens).toBeGreaterThan(0);
    expect(done!.usage.inputTokens).toBeGreaterThan(0);
  });

  // ── completeStream() error handling ────────────────────────────

  it('completeStream() yields error when API key missing', async () => {
    const noKeyProvider = new AnthropicProvider(makeConfig(), () => '');

    const events = [];
    for await (const e of noKeyProvider.completeStream(makeRequest())) events.push(e);

    expect(events).toHaveLength(1);
    expect(events[0].type).toBe('error');
    expect((events[0] as any).error).toBeInstanceOf(HarnessError);
    expect((events[0] as any).error.code).toBe(HarnessErrorCode.PROVIDER_AUTH_ERROR);
  });

  it('completeStream() yields rate limit error for 429', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response('{"error":{"message":"Rate limited"}}', { status: 429 }),
    );

    const events = [];
    for await (const e of provider.completeStream(makeRequest())) events.push(e);

    expect(events).toHaveLength(1);
    expect(events[0].type).toBe('error');
    expect((events[0] as any).error.code).toBe(HarnessErrorCode.PROVIDER_RATE_LIMIT);
    expect((events[0] as any).error.statusCode).toBe(429);
  });

  it('completeStream() yields 503 server error', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response('Service Unavailable', { status: 503 }),
    );

    const events = [];
    for await (const e of provider.completeStream(makeRequest())) events.push(e);

    expect(events[0].type).toBe('error');
    expect((events[0] as any).error.code).toBe(HarnessErrorCode.PROVIDER_API_ERROR);
    expect((events[0] as any).error.recoverable).toBe(true);
  });

  it('completeStream() yields error on fetch rejection', async () => {
    fetchMock.mockRejectedValueOnce(new Error('NetworkError'));

    const events = [];
    for await (const e of provider.completeStream(makeRequest())) events.push(e);

    expect(events).toHaveLength(1);
    expect(events[0].type).toBe('error');
    expect((events[0] as any).error.code).toBe(HarnessErrorCode.PROVIDER_API_ERROR);
    expect((events[0] as any).error.statusCode).toBe(502);
  });

  // ── completeStream() system blocks ─────────────────────────────

  it('completeStream() builds system blocks with cache breakpoint', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        sseStream([
          {
            data: {
              type: 'content_block_delta',
              delta: { type: 'text_delta', text: 'ok' },
            },
          },
        ]),
        { status: 200 },
      ),
    );

    const longSystemPrompt = 'A'.repeat(500) + '||BREAK||' + 'B'.repeat(100);
    await provider.completeStream(
      makeRequest({
        systemPrompt: longSystemPrompt,
        cacheBreakpoint: 500,
      }),
    );

    // Collect all events to trigger the generator
    const gen = provider.completeStream(
      makeRequest({ systemPrompt: longSystemPrompt, cacheBreakpoint: 500 }),
    );
    for await (const _ of gen) {
      /* consume */
    }

    // Check that system blocks were built correctly
    // The prefix (first 500 chars) should have cache_control
    // The suffix (last 100 chars) should NOT
    // We need to inspect the fetch call
    const body = JSON.parse(fetchMock.mock.calls[1]?.[1]?.body || fetchMock.mock.calls[0]?.[1]?.body);
    expect(Array.isArray(body.system)).toBe(true);
    expect(body.system).toHaveLength(2);
    expect(body.system[0]).toEqual({
      type: 'text',
      text: 'A'.repeat(500),
      cache_control: { type: 'ephemeral' },
    });
    expect(body.system[1]).toEqual({
      type: 'text',
      text: '||BREAK||' + 'B'.repeat(100),
    });
  });

  it('completeStream() caches whole system prompt when long enough and no breakpoint', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        sseStream([{ data: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'ok' } } }]),
        { status: 200 },
      ),
    );

    const longPrompt = 'X'.repeat(300);
    const gen = provider.completeStream(makeRequest({ systemPrompt: longPrompt }));
    for await (const _ of gen) { /* consume */ }

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(Array.isArray(body.system)).toBe(true);
    expect(body.system[0]).toEqual({
      type: 'text',
      text: longPrompt,
      cache_control: { type: 'ephemeral' },
    });
  });

  it('completeStream() returns plain system block for short prompts', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        sseStream([{ data: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'ok' } } }]),
        { status: 200 },
      ),
    );

    const gen = provider.completeStream(makeRequest({ systemPrompt: 'Short prompt' }));
    for await (const _ of gen) { /* consume */ }

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    // Short prompt (< 200 chars) with no breakpoint → plain text block in array (no cache_control)
    expect(body.system).toEqual([{ type: 'text', text: 'Short prompt' }]);
  });

  // ── thinking budget ────────────────────────────────────────────

  it('completeStream() includes thinking budget when effort is set', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        sseStream([{ data: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'ok' } } }]),
        { status: 200 },
      ),
    );

    const gen = provider.completeStream(makeRequest({ effort: 'deep' }));
    for await (const _ of gen) { /* consume */ }

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.thinking).toEqual({ type: 'enabled', budget_tokens: 16384 });
    // max_tokens should be increased to accommodate thinking budget
    expect(body.max_tokens).toBe(16384 + 16384); // budget + 16384
  });

  it('completeStream() does not include thinking when effort is off', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        sseStream([{ data: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'ok' } } }]),
        { status: 200 },
      ),
    );

    const gen = provider.completeStream(makeRequest({ effort: 'off' }));
    for await (const _ of gen) { /* consume */ }

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.thinking).toBeUndefined();
  });
});
