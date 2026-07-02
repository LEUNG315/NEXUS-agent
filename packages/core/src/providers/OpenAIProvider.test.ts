import { describe, it, expect, vi, beforeEach } from 'vitest';
import { OpenAIProvider } from './OpenAIProvider.js';
import { HarnessError, HarnessErrorCode } from '@nexus-ai/shared';
import type { ProviderConnection, ChatRequest } from '@nexus-ai/shared';

// ── Helpers ────────────────────────────────────────────────────────

function makeConfig(overrides?: Partial<ProviderConnection>): ProviderConnection {
  return {
    id: 'openai-1',
    name: 'OpenAI',
    type: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    enabled: true,
    models: [
      {
        id: 'gpt-4o',
        name: 'GPT-4o',
        contextWindow: 128000,
        maxOutputTokens: 4096,
        supportsVision: true,
        supportsTools: true,
        tier: 'balanced',
        pricing: { inputPer1k: 0.0025, outputPer1k: 0.01 },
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
        content: 'Hello',
        createdAt: '2025-01-01T00:00:00.000Z',
      },
    ],
    providerId: 'openai-1',
    modelId: 'gpt-4o',
    ...overrides,
  };
}

function sseStream(events: Array<{ data: unknown }>): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  const chunks = events.map((e) =>
    encoder.encode(`data: ${JSON.stringify(e.data)}\n\n`),
  );
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const UUID = 'bbbbbbbb-1111-2222-3333-444444444444';

// ── Tests ──────────────────────────────────────────────────────────

describe('OpenAIProvider', () => {
  let provider: OpenAIProvider;
  let fetchMock: ReturnType<typeof vi.fn>;
  const getApiKey = () => 'sk-openai-test-key';

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('crypto', { randomUUID: () => UUID });
    provider = new OpenAIProvider(makeConfig(), getApiKey);
  });

  // ── Construction & config ──────────────────────────────────────

  it('sets providerType to "openai"', () => {
    expect(provider.providerType).toBe('openai');
  });

  it('lists models from config', () => {
    expect(provider.listModels()).toHaveLength(1);
    expect(provider.listModels()[0].id).toBe('gpt-4o');
  });

  it('validates config for type openai', () => {
    expect(provider.validateConfig(makeConfig())).toBe(true);
    expect(provider.validateConfig(makeConfig({ baseUrl: '' }))).toBe(false);
    expect(provider.validateConfig(makeConfig({ type: 'anthropic' } as any))).toBe(false);
  });

  // ── complete() ─────────────────────────────────────────────────

  it('complete() returns a UnifiedMessage on success', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        id: 'chatcmpl-123',
        object: 'chat.completion',
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: 'Hello! How can I help?' },
            finish_reason: 'stop',
          },
        ],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      }),
    );

    const msg = await provider.complete(makeRequest());

    expect(msg.id).toBe(UUID);
    expect(msg.role).toBe('assistant');
    expect(msg.content).toBe('Hello! How can I help?');
    expect(msg.tokenUsage).toEqual({
      inputTokens: 10,
      outputTokens: 5,
      totalTokens: 15,
    });
  });

  it('complete() sends correct request body', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        choices: [{ message: { content: 'OK' } }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      }),
    );

    await provider.complete(
      makeRequest({
        modelId: 'gpt-4o-mini',
        maxTokens: 1024,
        temperature: 0.5,
      }),
    );

    const [url, init] = fetchMock.mock.calls[0];
    const body = JSON.parse(init.body);

    expect(url).toBe('https://api.openai.com/v1/chat/completions');
    expect(init.method).toBe('POST');
    expect(init.headers['Authorization']).toBe('Bearer sk-openai-test-key');
    expect(body.model).toBe('gpt-4o-mini');
    expect(body.stream).toBe(false);
    expect(body.max_tokens).toBe(1024);
    expect(body.temperature).toBe(0.5);
  });

  it('complete() includes tools in request body', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        choices: [{ message: { content: 'OK' } }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      }),
    );

    await provider.complete(
      makeRequest({
        tools: [
          {
            name: 'web_search',
            description: 'Search the web',
            requiresConfirmation: false,
            parameters: {
              type: 'object',
              properties: { query: { type: 'string', description: 'The search query' } },
              required: ['query'],
            },
          },
        ],
      }),
    );

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.tools).toEqual([
      {
        type: 'function',
        function: {
          name: 'web_search',
          description: 'Search the web',
          parameters: {
            type: 'object',
            properties: { query: { type: 'string', description: 'The search query' } },
            required: ['query'],
          },
        },
      },
    ]);
  });

  it('complete() includes tool_calls in messages', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        choices: [{ message: { content: 'OK' } }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      }),
    );

    await provider.complete(
      makeRequest({
        messages: [
          {
            id: 'msg-1',
            sessionId: 's',
            role: 'assistant',
            content: 'Let me search.',
            toolCalls: [
              { id: 'call_1', name: 'search', arguments: { q: 'test' } },
            ],
            createdAt: '2025-01-01T00:00:00.000Z',
          },
        ],
      }),
    );

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.messages[0].tool_calls).toEqual([
      {
        id: 'call_1',
        type: 'function',
        function: { name: 'search', arguments: '{"q":"test"}' },
      },
    ]);
  });

  it('complete() includes tool_result in messages', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        choices: [{ message: { content: 'OK' } }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      }),
    );

    await provider.complete(
      makeRequest({
        messages: [
          {
            id: 'msg-1',
            sessionId: 's',
            role: 'tool',
            content: 'Result data',
            toolResult: { toolCallId: 'call_1', output: 'Result data' },
            createdAt: '2025-01-01T00:00:00.000Z',
          },
        ],
      }),
    );

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.messages[0]).toMatchObject({
      role: 'tool',
      content: 'Result data',
      tool_call_id: 'call_1',
    });
  });

  // ── complete() error handling ──────────────────────────────────

  it('complete() throws auth error when API key missing', async () => {
    const noKeyProvider = new OpenAIProvider(makeConfig(), () => '');
    await expect(noKeyProvider.complete(makeRequest())).rejects.toMatchObject({
      code: HarnessErrorCode.PROVIDER_AUTH_ERROR,
      statusCode: 401,
    });
  });

  it('complete() throws rate limit error for 429', async () => {
    fetchMock.mockResolvedValueOnce(new Response('Rate limited', { status: 429 }));
    await expect(provider.complete(makeRequest())).rejects.toMatchObject({
      code: HarnessErrorCode.PROVIDER_RATE_LIMIT,
      statusCode: 429,
    });
  });

  it('complete() throws auth error for 401', async () => {
    fetchMock.mockResolvedValueOnce(new Response('Unauthorized', { status: 401 }));
    await expect(provider.complete(makeRequest())).rejects.toMatchObject({
      code: HarnessErrorCode.PROVIDER_AUTH_ERROR,
      statusCode: 401,
    });
  });

  it('complete() throws recoverable error for 503', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response('Service Unavailable', { status: 503 }),
    );
    await expect(provider.complete(makeRequest())).rejects.toMatchObject({
      code: HarnessErrorCode.PROVIDER_API_ERROR,
      statusCode: 503,
      recoverable: true,
    });
  });

  it('complete() throws for fetch network failure', async () => {
    fetchMock.mockRejectedValueOnce(new Error('ECONNREFUSED'));
    await expect(provider.complete(makeRequest())).rejects.toMatchObject({
      code: HarnessErrorCode.PROVIDER_API_ERROR,
      statusCode: 502,
      recoverable: true,
    });
  });

  // ── completeStream() ───────────────────────────────────────────

  it('completeStream() yields text-delta events from SSE', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        sseStream([
          {
            data: {
              id: 'chatcmpl-1',
              object: 'chat.completion.chunk',
              choices: [{ index: 0, delta: { content: 'Hello' } }],
            },
          },
          {
            data: {
              id: 'chatcmpl-1',
              choices: [{ index: 0, delta: { content: ' world' } }],
            },
          },
          {
            data: {
              id: 'chatcmpl-1',
              choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
              usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 },
            },
          },
        ]),
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
      ),
    );

    const events = [];
    for await (const e of provider.completeStream(makeRequest())) events.push(e);

    const textEvents = events.filter((e) => e.type === 'text-delta');
    expect(textEvents).toHaveLength(2);
    expect(textEvents[0]).toEqual({ type: 'text-delta', content: 'Hello' });
    expect(textEvents[1]).toEqual({ type: 'text-delta', content: ' world' });

    const done = events.find((e) => e.type === 'done');
    expect(done).toBeDefined();
    expect(done!.usage.inputTokens).toBe(5);
    expect(done!.usage.outputTokens).toBe(3);
  });

  it('completeStream() handles tool_calls in delta', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        sseStream([
          {
            data: {
              id: 'chatcmpl-1',
              choices: [
                {
                  index: 0,
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: 'call_abc123',
                        type: 'function',
                        function: {
                          name: 'get_weather',
                          arguments: '{"location":"NYC"}',
                        },
                      },
                    ],
                  },
                },
              ],
            },
          },
        ]),
        { status: 200 },
      ),
    );

    const events = [];
    for await (const e of provider.completeStream(makeRequest())) events.push(e);

    const toolEvent = events.find((e) => e.type === 'tool-call-start');
    expect(toolEvent).toBeDefined();
    if (toolEvent && toolEvent.type === 'tool-call-start') {
      expect(toolEvent.toolCall).toEqual({
        id: 'call_abc123',
        name: 'get_weather',
        arguments: { location: 'NYC' },
      });
    }
  });

  it('completeStream() handles malformed tool call arguments', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        sseStream([
          {
            data: {
              id: 'chatcmpl-1',
              choices: [
                {
                  index: 0,
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: 'call_bad',
                        function: {
                          name: 'bad_func',
                          arguments: '{invalid json',
                        },
                      },
                    ],
                  },
                },
              ],
            },
          },
        ]),
        { status: 200 },
      ),
    );

    const events = [];
    for await (const e of provider.completeStream(makeRequest())) events.push(e);

    const toolEvent = events.find((e) => e.type === 'tool-call-start');
    expect(toolEvent).toBeDefined();
    if (toolEvent && toolEvent.type === 'tool-call-start') {
      // Should fall back to empty object on parse failure
      expect(toolEvent.toolCall.arguments).toEqual({});
    }
  });

  it('completeStream() estimates tokens when usage absent', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        sseStream([
          { data: { choices: [{ delta: { content: 'Some response' } }] } },
        ]),
        { status: 200 },
      ),
    );

    const events = [];
    for await (const e of provider.completeStream(makeRequest())) events.push(e);

    const done = events.find((e) => e.type === 'done');
    expect(done).toBeDefined();
    expect(done!.usage.outputTokens).toBeGreaterThan(0);
    expect(done!.usage.inputTokens).toBeGreaterThan(0);
  });

  // ── completeStream() error handling ────────────────────────────

  it('completeStream() yields error when API key missing', async () => {
    const noKeyProvider = new OpenAIProvider(makeConfig(), () => '');
    const events = [];
    for await (const e of noKeyProvider.completeStream(makeRequest())) events.push(e);

    expect(events).toHaveLength(1);
    expect(events[0].type).toBe('error');
    expect((events[0] as any).error.code).toBe(HarnessErrorCode.PROVIDER_AUTH_ERROR);
  });

  it('completeStream() yields rate limit error for 429', async () => {
    fetchMock.mockResolvedValueOnce(new Response('Rate limited', { status: 429 }));

    const events = [];
    for await (const e of provider.completeStream(makeRequest())) events.push(e);

    expect(events).toHaveLength(1);
    expect(events[0].type).toBe('error');
    expect((events[0] as any).error.code).toBe(HarnessErrorCode.PROVIDER_RATE_LIMIT);
  });

  it('completeStream() yields error on fetch rejection', async () => {
    fetchMock.mockRejectedValueOnce(new Error('Network down'));

    const events = [];
    for await (const e of provider.completeStream(makeRequest())) events.push(e);

    expect(events[0].type).toBe('error');
    expect((events[0] as any).error.code).toBe(HarnessErrorCode.PROVIDER_API_ERROR);
    expect((events[0] as any).error.statusCode).toBe(502);
    expect((events[0] as any).error.recoverable).toBe(true);
  });

  // ── reasoning_effort mapping ───────────────────────────────────

  it('completeStream() includes reasoning_effort when effort is set', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        sseStream([{ data: { choices: [{ delta: { content: 'ok' } }] } }]),
        { status: 200 },
      ),
    );

    for await (const _ of provider.completeStream(makeRequest({ effort: 'deep' }))) {
      /* consume */
    }

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.reasoning_effort).toBe('medium');
  });

  it('completeStream() maps quick→low, deep→medium, research→high', async () => {
    const testCases = [
      { effort: 'quick' as const, expected: 'low' },
      { effort: 'deep' as const, expected: 'medium' },
      { effort: 'research' as const, expected: 'high' },
    ];

    for (const { effort, expected } of testCases) {
      fetchMock.mockResolvedValueOnce(
        new Response(
          sseStream([{ data: { choices: [{ delta: { content: 'ok' } }] } }]),
          { status: 200 },
        ),
      );

      for await (const _ of provider.completeStream(makeRequest({ effort }))) {
        /* consume */
      }

      const body = JSON.parse(
        fetchMock.mock.calls[fetchMock.mock.calls.length - 1][1].body,
      );
      expect(body.reasoning_effort).toBe(expected);
    }
  });
});
