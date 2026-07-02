import { describe, it, expect, vi, beforeEach } from 'vitest';
import { GeminiProvider } from './GeminiProvider.js';
import { HarnessError, HarnessErrorCode } from '@nexus-ai/shared';
import type { ProviderConnection, ChatRequest } from '@nexus-ai/shared';

// ── Helpers ────────────────────────────────────────────────────────

function makeConfig(overrides?: Partial<ProviderConnection>): ProviderConnection {
  return {
    id: 'gemini-1',
    name: 'Gemini',
    type: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    enabled: true,
    models: [
      {
        id: 'gemini-2.5-flash',
        name: 'Gemini 2.5 Flash',
        contextWindow: 1048576,
        maxOutputTokens: 8192,
        supportsVision: true,
        supportsTools: true,
        tier: 'balanced',
        pricing: { inputPer1k: 0.00015, outputPer1k: 0.0006 },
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
    providerId: 'gemini-1',
    modelId: 'gemini-2.5-flash',
    ...overrides,
  };
}

function sseStream(lines: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  const text = lines.join('\n');
  return new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(text));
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

const UUID = 'cccccccc-aaaa-bbbb-cccc-dddddddddddd';

// ── Tests ──────────────────────────────────────────────────────────

describe('GeminiProvider', () => {
  let provider: GeminiProvider;
  let fetchMock: ReturnType<typeof vi.fn>;
  const getApiKey = () => 'test-gemini-api-key';

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('crypto', { randomUUID: () => UUID });
    provider = new GeminiProvider(makeConfig(), getApiKey);
  });

  // ── Construction & config ──────────────────────────────────────

  it('sets providerType to "gemini"', () => {
    expect(provider.providerType).toBe('gemini');
  });

  it('lists models from config', () => {
    expect(provider.listModels()).toHaveLength(1);
    expect(provider.listModels()[0].id).toBe('gemini-2.5-flash');
  });

  it('validates config for type gemini', () => {
    expect(provider.validateConfig(makeConfig())).toBe(true);
    expect(provider.validateConfig(makeConfig({ baseUrl: '' }))).toBe(false);
    expect(provider.validateConfig(makeConfig({ type: 'openai' } as any))).toBe(false);
  });

  // ── complete() ─────────────────────────────────────────────────

  it('complete() returns a UnifiedMessage on success', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        candidates: [
          {
            content: {
              role: 'model',
              parts: [{ text: 'Hello! I am Gemini.' }],
            },
            finishReason: 'STOP',
          },
        ],
        usageMetadata: {
          promptTokenCount: 5,
          candidatesTokenCount: 8,
          totalTokenCount: 13,
        },
      }),
    );

    const msg = await provider.complete(makeRequest());

    expect(msg.id).toBe(UUID);
    expect(msg.role).toBe('assistant');
    expect(msg.content).toBe('Hello! I am Gemini.');
    expect(msg.tokenUsage).toEqual({
      inputTokens: 5,
      outputTokens: 8,
      totalTokens: 13,
    });
  });

  it('complete() sends correct request body with Gemini format', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        candidates: [{ content: { parts: [{ text: 'OK' }] } }],
        usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 },
      }),
    );

    await provider.complete(
      makeRequest({
        modelId: 'gemini-2.5-pro',
        maxTokens: 2048,
        temperature: 0.3,
      }),
    );

    const [url, init] = fetchMock.mock.calls[0];
    const body = JSON.parse(init.body);

    expect(url).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro:generateContent',
    );
    expect(init.method).toBe('POST');
    expect(init.headers['x-goog-api-key']).toBe('test-gemini-api-key');

    // Check Gemini content format
    expect(body.contents).toHaveLength(1);
    expect(body.contents[0]).toEqual({
      role: 'user',
      parts: [{ text: 'Hello' }],
    });
    expect(body.generationConfig).toMatchObject({
      maxOutputTokens: 2048,
      temperature: 0.3,
    });
  });

  // ── Gemini format conversion ───────────────────────────────────

  it('maps assistant role to "model" role', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        candidates: [{ content: { parts: [{ text: 'OK' }] } }],
        usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 },
      }),
    );

    await provider.complete(
      makeRequest({
        messages: [
          {
            id: 'm-1', sessionId: 's', role: 'assistant', content: 'I am a model',
            createdAt: '2025-01-01T00:00:00.000Z',
          },
        ],
      }),
    );

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.contents[0].role).toBe('model');
    expect(body.contents[0].parts[0].text).toBe('I am a model');
  });

  it('maps system role to user with "System:" prefix', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        candidates: [{ content: { parts: [{ text: 'OK' }] } }],
        usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 },
      }),
    );

    await provider.complete(
      makeRequest({
        messages: [
          {
            id: 'm-1', sessionId: 's', role: 'system', content: 'You are helpful.',
            createdAt: '2025-01-01T00:00:00.000Z',
          },
          {
            id: 'm-2', sessionId: 's', role: 'user', content: 'Hi',
            createdAt: '2025-01-01T00:00:00.000Z',
          },
        ],
      }),
    );

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    // System message: role='user', text='System: You are helpful.'
    expect(body.contents[0].role).toBe('user');
    expect(body.contents[0].parts[0].text).toBe('System: You are helpful.');
    // User message follows
    expect(body.contents[1].role).toBe('user');
    expect(body.contents[1].parts[0].text).toBe('Hi');
  });

  // ── complete() error handling ──────────────────────────────────

  it('complete() throws auth error when API key missing', async () => {
    const noKeyProvider = new GeminiProvider(makeConfig(), () => '');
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

  it('complete() throws recoverable error for 500', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response('Internal Server Error', { status: 500 }),
    );
    await expect(provider.complete(makeRequest())).rejects.toMatchObject({
      code: HarnessErrorCode.PROVIDER_API_ERROR,
      statusCode: 500,
      recoverable: true,
    });
  });

  it('complete() throws for network failure', async () => {
    fetchMock.mockRejectedValueOnce(new Error('Connection refused'));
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
          'data: {"candidates":[{"content":{"role":"model","parts":[{"text":"Hello"}]}}],"usageMetadata":{"promptTokenCount":5,"candidatesTokenCount":0}}',
          '',
          'data: {"candidates":[{"content":{"role":"model","parts":[{"text":"Hello world"}]}}],"usageMetadata":{"promptTokenCount":5,"candidatesTokenCount":3}}',
          '',
        ]),
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
      ),
    );

    const events = [];
    for await (const e of provider.completeStream(makeRequest())) events.push(e);

    const textEvents = events.filter((e) => e.type === 'text-delta');
    expect(textEvents).toHaveLength(2);
    // Gemini returns cumulative text, so we yield only the delta
    expect(textEvents[0]).toEqual({ type: 'text-delta', content: 'Hello' });
    expect(textEvents[1]).toEqual({ type: 'text-delta', content: ' world' });

    const done = events.find((e) => e.type === 'done');
    expect(done).toBeDefined();
    expect(done!.usage.inputTokens).toBe(5);
    expect(done!.usage.outputTokens).toBe(3);
  });

  it('completeStream() sends contents with correct format', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        sseStream([
          'data: {"candidates":[{"content":{"parts":[{"text":"ok"}]}}]}',
          '',
        ]),
        { status: 200 },
      ),
    );

    const gen = provider.completeStream(makeRequest());
    for await (const _ of gen) { /* consume */ }

    const [url, init] = fetchMock.mock.calls[0];
    const body = JSON.parse(init.body);

    expect(url).toContain(':streamGenerateContent?alt=sse');
    expect(body.contents).toHaveLength(1);
    expect(body.generationConfig).toBeDefined();
  });

  it('completeStream() merges consecutive same-role messages', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        sseStream([
          'data: {"candidates":[{"content":{"parts":[{"text":"ok"}]}}]}',
          '',
        ]),
        { status: 200 },
      ),
    );

    const gen = provider.completeStream(
      makeRequest({
        messages: [
          {
            id: 'm1', sessionId: 's', role: 'user', content: 'First message.',
            createdAt: '2025-01-01T00:00:00.000Z',
          },
          {
            id: 'm2', sessionId: 's', role: 'user', content: 'Second message.',
            createdAt: '2025-01-01T00:00:00.000Z',
          },
          {
            id: 'm3', sessionId: 's', role: 'user', content: 'Third message.',
            createdAt: '2025-01-01T00:00:00.000Z',
          },
          {
            id: 'm4', sessionId: 's', role: 'assistant', content: 'Response.',
            createdAt: '2025-01-01T00:00:00.000Z',
          },
        ],
      }),
    );
    for await (const _ of gen) { /* consume */ }

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);

    // 3 consecutive user messages merged into 1, then 1 assistant
    expect(body.contents).toHaveLength(2);
    expect(body.contents[0].role).toBe('user');
    expect(body.contents[0].parts[0].text).toBe(
      'First message.\nSecond message.\nThird message.',
    );
    expect(body.contents[1].role).toBe('model');
    expect(body.contents[1].parts[0].text).toBe('Response.');
  });

  it('completeStream() includes thinking budget in generationConfig', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        sseStream([
          'data: {"candidates":[{"content":{"parts":[{"text":"ok"}]}}]}',
          '',
        ]),
        { status: 200 },
      ),
    );

    const gen = provider.completeStream(makeRequest({ effort: 'deep' }));
    for await (const _ of gen) { /* consume */ }

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.generationConfig.thinkingConfig).toEqual({
      thinkingBudget: 16384,
    });
  });

  it('completeStream() estimates tokens when no usageMetadata', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        sseStream([
          'data: {"candidates":[{"content":{"parts":[{"text":"Some response text"}]}}]}',
          '',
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
    const noKeyProvider = new GeminiProvider(makeConfig(), () => '');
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
    fetchMock.mockRejectedValueOnce(new Error('Network error'));

    const events = [];
    for await (const e of provider.completeStream(makeRequest())) events.push(e);

    expect(events[0].type).toBe('error');
    expect((events[0] as any).error.code).toBe(HarnessErrorCode.PROVIDER_API_ERROR);
    expect((events[0] as any).error.statusCode).toBe(502);
  });

  it('complete() handles empty candidates gracefully', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        candidates: [],
        usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 0, totalTokenCount: 1 },
      }),
    );

    const msg = await provider.complete(makeRequest());
    expect(msg.content).toBe('');
    expect(msg.tokenUsage?.outputTokens).toBe(0);
  });

  it('complete() handles missing usageMetadata', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        candidates: [{ content: { parts: [{ text: 'Response' }] } }],
      }),
    );

    const msg = await provider.complete(makeRequest());
    expect(msg.content).toBe('Response');
    expect(msg.tokenUsage).toEqual({
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
    });
  });
});
