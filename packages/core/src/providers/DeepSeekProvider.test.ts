import { describe, it, expect, vi, beforeEach } from 'vitest';
import { DeepSeekProvider } from './DeepSeekProvider.js';
import { HarnessError, HarnessErrorCode } from '@nexus-ai/shared';
import type { ProviderConnection, ChatRequest } from '@nexus-ai/shared';

// ── Helpers ────────────────────────────────────────────────────────

function makeConfig(overrides?: Partial<ProviderConnection>): ProviderConnection {
  return {
    id: 'deepseek-1',
    name: 'DeepSeek',
    type: 'deepseek',
    baseUrl: 'https://api.deepseek.com/v1',
    enabled: true,
    models: [
      {
        id: 'deepseek-chat',
        name: 'DeepSeek Chat',
        contextWindow: 128000,
        maxOutputTokens: 4096,
        supportsVision: false,
        supportsTools: true,
        tier: 'balanced',
        pricing: { inputPer1k: 0.00027, outputPer1k: 0.0011 },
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
    providerId: 'deepseek-1',
    modelId: 'deepseek-chat',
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

const UUID = 'dddddddd-1111-2222-3333-eeeeeeeeeeee';

// ── Tests ──────────────────────────────────────────────────────────

describe('DeepSeekProvider', () => {
  let provider: DeepSeekProvider;
  let fetchMock: ReturnType<typeof vi.fn>;
  const getApiKey = () => 'sk-deepseek-test-key';

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('crypto', { randomUUID: () => UUID });
    provider = new DeepSeekProvider(makeConfig(), getApiKey);
  });

  // ── Construction & config ──────────────────────────────────────

  it('sets providerType to "deepseek"', () => {
    expect(provider.providerType).toBe('deepseek');
  });

  it('lists models from config', () => {
    expect(provider.listModels()).toHaveLength(1);
    expect(provider.listModels()[0].id).toBe('deepseek-chat');
  });

  it('validates config for type deepseek', () => {
    expect(provider.validateConfig(makeConfig())).toBe(true);
    expect(provider.validateConfig(makeConfig({ baseUrl: '' }))).toBe(false);
    expect(provider.validateConfig(makeConfig({ type: 'openai' } as any))).toBe(false);
  });

  // ── complete() ─────────────────────────────────────────────────

  it('complete() returns a UnifiedMessage on success', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        id: 'cmpl-abc',
        object: 'chat.completion',
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: 'Hello from DeepSeek!' },
            finish_reason: 'stop',
          },
        ],
        usage: { prompt_tokens: 5, completion_tokens: 7, total_tokens: 12 },
      }),
    );

    const msg = await provider.complete(makeRequest());

    expect(msg.id).toBe(UUID);
    expect(msg.role).toBe('assistant');
    expect(msg.content).toBe('Hello from DeepSeek!');
    expect(msg.tokenUsage).toEqual({
      inputTokens: 5,
      outputTokens: 7,
      totalTokens: 12,
    });
  });

  it('complete() sends correct request body to DeepSeek endpoint', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        choices: [{ message: { content: 'OK' } }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      }),
    );

    await provider.complete(
      makeRequest({
        modelId: 'deepseek-reasoner',
        maxTokens: 8192,
        temperature: 0.1,
      }),
    );

    const [url, init] = fetchMock.mock.calls[0];
    const body = JSON.parse(init.body);

    expect(url).toBe('https://api.deepseek.com/v1/chat/completions');
    expect(init.method).toBe('POST');
    expect(init.headers['Authorization']).toBe('Bearer sk-deepseek-test-key');
    expect(body.model).toBe('deepseek-reasoner');
    expect(body.stream).toBe(false);
    expect(body.max_tokens).toBe(8192);
    expect(body.temperature).toBe(0.1);
  });

  it('complete() includes tools in request body (OpenAI-compatible)', async () => {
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
            name: 'calculator',
            description: 'Perform calculations',
            requiresConfirmation: false,
            parameters: {
              type: 'object',
              properties: { expression: { type: 'string', description: 'The expression to evaluate' } },
              required: ['expression'],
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
          name: 'calculator',
          description: 'Perform calculations',
          parameters: {
            type: 'object',
            properties: { expression: { type: 'string', description: 'The expression to evaluate' } },
            required: ['expression'],
          },
        },
      },
    ]);
  });

  it('complete() formats tool calls in messages (OpenAI-compatible)', async () => {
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
            id: 'm-1', sessionId: 's', role: 'assistant',
            content: 'Let me calculate.',
            toolCalls: [
              { id: 'call_ds1', name: 'calculator', arguments: { expression: '2+2' } },
            ],
            createdAt: '2025-01-01T00:00:00.000Z',
          },
          {
            id: 'm-2', sessionId: 's', role: 'tool',
            content: 'Result: 4',
            toolResult: { toolCallId: 'call_ds1', output: 'Result: 4' },
            createdAt: '2025-01-01T00:00:00.000Z',
          },
        ],
      }),
    );

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);

    expect(body.messages[0].tool_calls).toEqual([
      {
        id: 'call_ds1',
        type: 'function',
        function: { name: 'calculator', arguments: '{"expression":"2+2"}' },
      },
    ]);
    expect(body.messages[1]).toMatchObject({
      role: 'tool',
      content: 'Result: 4',
      tool_call_id: 'call_ds1',
    });
  });

  // ── complete() error handling ──────────────────────────────────

  it('complete() throws auth error when API key missing', async () => {
    const noKeyProvider = new DeepSeekProvider(makeConfig(), () => '');
    await expect(noKeyProvider.complete(makeRequest())).rejects.toMatchObject({
      code: HarnessErrorCode.PROVIDER_AUTH_ERROR,
      statusCode: 401,
    });
  });

  it('complete() throws rate limit error for 429', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response('{"error":{"message":"Rate limit exceeded"}}', { status: 429 }),
    );
    await expect(provider.complete(makeRequest())).rejects.toMatchObject({
      code: HarnessErrorCode.PROVIDER_RATE_LIMIT,
      statusCode: 429,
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
              id: 'cmpl-1',
              object: 'chat.completion.chunk',
              choices: [{ index: 0, delta: { content: 'Hello' } }],
            },
          },
          {
            data: {
              id: 'cmpl-1',
              choices: [{ index: 0, delta: { content: ' from DeepSeek' } }],
            },
          },
          {
            data: {
              id: 'cmpl-1',
              choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
              usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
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
    expect(textEvents[1]).toEqual({ type: 'text-delta', content: ' from DeepSeek' });

    const done = events.find((e) => e.type === 'done');
    expect(done).toBeDefined();
    expect(done!.usage.inputTokens).toBe(10);
    expect(done!.usage.outputTokens).toBe(5);
  });

  it('completeStream() yields tool-call-start events', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        sseStream([
          {
            data: {
              id: 'cmpl-1',
              choices: [
                {
                  index: 0,
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: 'call_ds_tool',
                        type: 'function',
                        function: {
                          name: 'search',
                          arguments: '{"query":"deep learning"}',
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
        id: 'call_ds_tool',
        name: 'search',
        arguments: { query: 'deep learning' },
      });
    }
  });

  it('completeStream() includes reasoning_effort when set', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        sseStream([{ data: { choices: [{ delta: { content: 'ok' } }] } }]),
        { status: 200 },
      ),
    );

    for await (const _ of provider.completeStream(makeRequest({ effort: 'research' }))) {
      /* consume */
    }

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.reasoning_effort).toBe('high');
  });

  // ── completeStream() error handling ────────────────────────────

  it('completeStream() yields error when API key missing', async () => {
    const noKeyProvider = new DeepSeekProvider(makeConfig(), () => '');
    const events = [];
    for await (const e of noKeyProvider.completeStream(makeRequest())) events.push(e);

    expect(events).toHaveLength(1);
    expect(events[0].type).toBe('error');
    expect((events[0] as any).error.code).toBe(HarnessErrorCode.PROVIDER_AUTH_ERROR);
  });

  it('completeStream() yields error for 429', async () => {
    fetchMock.mockResolvedValueOnce(new Response('Rate limited', { status: 429 }));

    const events = [];
    for await (const e of provider.completeStream(makeRequest())) events.push(e);

    expect(events[0].type).toBe('error');
    expect((events[0] as any).error.code).toBe(HarnessErrorCode.PROVIDER_RATE_LIMIT);
  });

  it('completeStream() yields error on network failure', async () => {
    fetchMock.mockRejectedValueOnce(new Error('Network down'));

    const events = [];
    for await (const e of provider.completeStream(makeRequest())) events.push(e);

    expect(events[0].type).toBe('error');
    expect((events[0] as any).error.code).toBe(HarnessErrorCode.PROVIDER_API_ERROR);
    expect((events[0] as any).error.statusCode).toBe(502);
  });

  it('completeStream() estimates tokens when usage absent', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        sseStream([{ data: { choices: [{ delta: { content: 'Response text' } }] } }]),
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
});
