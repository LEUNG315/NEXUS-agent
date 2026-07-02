import { describe, it, expect, vi, beforeEach } from 'vitest';
import { OllamaProvider } from './OllamaProvider.js';
import { HarnessError, HarnessErrorCode } from '@nexus-ai/shared';
import type { ProviderConnection, ChatRequest } from '@nexus-ai/shared';

// ── Helpers ────────────────────────────────────────────────────────

function makeConfig(overrides?: Partial<ProviderConnection>): ProviderConnection {
  return {
    id: 'ollama-1',
    name: 'Ollama Local',
    type: 'ollama',
    baseUrl: 'http://localhost:11434',
    enabled: true,
    models: [
      {
        id: 'llama3.2',
        name: 'Llama 3.2',
        contextWindow: 128000,
        maxOutputTokens: 4096,
        supportsVision: false,
        supportsTools: true,
        tier: 'fast',
        pricing: { inputPer1k: 0, outputPer1k: 0 },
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
    providerId: 'ollama-1',
    modelId: 'llama3.2',
    ...overrides,
  };
}

/**
 * Creates a ReadableStream with newline-delimited JSON chunks (Ollama NDJSON protocol).
 * Each item is serialized as a JSON line followed by a newline.
 */
function ndjsonStream(items: Array<Record<string, unknown>>): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  const text = items.map((item) => JSON.stringify(item)).join('\n') + '\n';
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

const UUID = 'eeeeeeee-1111-2222-3333-ffffffffffff';

// ── Tests ──────────────────────────────────────────────────────────

describe('OllamaProvider', () => {
  let provider: OllamaProvider;
  let fetchMock: ReturnType<typeof vi.fn>;
  // Ollama is local — no API key needed, but the constructor still expects a getter
  const getApiKey = () => 'unused-key';

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('crypto', { randomUUID: () => UUID });
    provider = new OllamaProvider(makeConfig(), getApiKey);
  });

  // ── Construction & config ──────────────────────────────────────

  it('sets providerType to "ollama"', () => {
    expect(provider.providerType).toBe('ollama');
  });

  it('lists models from config', () => {
    expect(provider.listModels()).toHaveLength(1);
    expect(provider.listModels()[0].id).toBe('llama3.2');
  });

  it('validates config for type ollama', () => {
    expect(provider.validateConfig(makeConfig())).toBe(true);
    expect(provider.validateConfig(makeConfig({ baseUrl: '' }))).toBe(false);
    expect(provider.validateConfig(makeConfig({ type: 'openai' } as any))).toBe(false);
  });

  // ── complete() ─────────────────────────────────────────────────

  it('complete() returns a UnifiedMessage on success', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        model: 'llama3.2',
        created_at: '2025-01-01T00:00:00Z',
        message: {
          role: 'assistant',
          content: 'Hello! I am a local Llama model.',
        },
        done: true,
        prompt_eval_count: 5,
        eval_count: 10,
      }),
    );

    const msg = await provider.complete(makeRequest());

    expect(msg.id).toBe(UUID);
    expect(msg.role).toBe('assistant');
    expect(msg.content).toBe('Hello! I am a local Llama model.');
    expect(msg.tokenUsage).toEqual({
      inputTokens: 5,
      outputTokens: 10,
      totalTokens: 15,
    });
  });

  it('complete() sends correct request body to Ollama endpoint', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        message: { role: 'assistant', content: 'OK' },
        prompt_eval_count: 1,
        eval_count: 1,
      }),
    );

    await provider.complete(
      makeRequest({
        modelId: 'mistral',
        maxTokens: 512,
        temperature: 0.8,
      }),
    );

    const [url, init] = fetchMock.mock.calls[0];
    const body = JSON.parse(init.body);

    expect(url).toBe('http://localhost:11434/api/chat');
    expect(init.method).toBe('POST');
    expect(init.headers['Content-Type']).toBe('application/json');
    // Ollama does NOT send an Authorization header
    expect(init.headers['Authorization']).toBeUndefined();
    expect(body.model).toBe('mistral');
    expect(body.stream).toBe(false);
    expect(body.options.temperature).toBe(0.8);
    expect(body.options.num_predict).toBe(512);
  });

  it('complete() maps messages with correct roles', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        message: { role: 'assistant', content: 'OK' },
        prompt_eval_count: 1,
        eval_count: 1,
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
          {
            id: 'm-3', sessionId: 's', role: 'assistant', content: 'Hello!',
            createdAt: '2025-01-01T00:00:00.000Z',
          },
        ],
      }),
    );

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.messages).toHaveLength(3);
    expect(body.messages[0]).toEqual({ role: 'system', content: 'You are helpful.' });
    expect(body.messages[1]).toEqual({ role: 'user', content: 'Hi' });
    expect(body.messages[2]).toEqual({ role: 'assistant', content: 'Hello!' });
  });

  it('complete() handles missing token counts', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        message: { role: 'assistant', content: 'Response without token counts' },
        done: true,
      }),
    );

    const msg = await provider.complete(makeRequest());
    expect(msg.content).toBe('Response without token counts');
    expect(msg.tokenUsage).toEqual({
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
    });
  });

  // ── complete() error handling ──────────────────────────────────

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

  it('complete() throws API error for 400', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response('{"error":"Bad request"}', { status: 400 }),
    );
    await expect(provider.complete(makeRequest())).rejects.toMatchObject({
      code: HarnessErrorCode.PROVIDER_API_ERROR,
      statusCode: 400,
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

  it('completeStream() yields text-delta events from NDJSON stream', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        ndjsonStream([
          { model: 'llama3.2', message: { role: 'assistant', content: 'Hello' } },
          { model: 'llama3.2', message: { role: 'assistant', content: ' world' } },
          {
            model: 'llama3.2',
            message: { role: 'assistant', content: '' },
            done: true,
            prompt_eval_count: 5,
            eval_count: 3,
          },
        ]),
        { status: 200, headers: { 'Content-Type': 'application/x-ndjson' } },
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

  it('completeStream() sends correct streaming request body', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        ndjsonStream([
          {
            message: { content: 'ok' },
            done: true,
            prompt_eval_count: 1,
            eval_count: 1,
          },
        ]),
        { status: 200 },
      ),
    );

    const gen = provider.completeStream(
      makeRequest({
        modelId: 'codellama',
        maxTokens: 1024,
        temperature: 0.2,
      }),
    );
    for await (const _ of gen) { /* consume */ }

    const [url, init] = fetchMock.mock.calls[0];
    const body = JSON.parse(init.body);

    expect(url).toBe('http://localhost:11434/api/chat');
    expect(body.stream).toBe(true);
    expect(body.model).toBe('codellama');
    expect(body.options).toEqual({
      temperature: 0.2,
      num_predict: 1024,
    });
  });

  it('completeStream() handles multiple text chunks in sequence', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        ndjsonStream([
          { message: { content: 'The' } },
          { message: { content: ' quick' } },
          { message: { content: ' brown' } },
          { message: { content: ' fox' } },
          {
            done: true,
            prompt_eval_count: 3,
            eval_count: 4,
          },
        ]),
        { status: 200 },
      ),
    );

    const events = [];
    for await (const e of provider.completeStream(makeRequest())) events.push(e);

    const textEvents = events.filter((e) => e.type === 'text-delta');
    expect(textEvents).toHaveLength(4);
    expect(textEvents.map((e) => (e as any).content).join('')).toBe('The quick brown fox');
  });

  it('completeStream() estimates tokens when eval counts absent', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        ndjsonStream([
          { message: { content: 'Some response text here' } },
          { message: { content: '' }, done: true },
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

  it('completeStream() handles empty response body gracefully', async () => {
    // Response with no body and no reader
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 200 }));

    const events = [];
    for await (const e of provider.completeStream(makeRequest())) events.push(e);

    const done = events.find((e) => e.type === 'done');
    expect(done).toBeDefined();
    expect(done!.usage).toEqual({ inputTokens: 0, outputTokens: 0, totalTokens: 0 });
  });

  // ── completeStream() error handling ────────────────────────────

  it('completeStream() yields error for HTTP 500', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response('Internal Server Error', { status: 500 }),
    );

    const events = [];
    for await (const e of provider.completeStream(makeRequest())) events.push(e);

    expect(events).toHaveLength(1);
    expect(events[0].type).toBe('error');
    expect((events[0] as any).error.code).toBe(HarnessErrorCode.PROVIDER_API_ERROR);
    expect((events[0] as any).error.statusCode).toBe(500);
    expect((events[0] as any).error.recoverable).toBe(true);
  });

  it('completeStream() yields error on network failure', async () => {
    fetchMock.mockRejectedValueOnce(new Error('Connection refused'));

    const events = [];
    for await (const e of provider.completeStream(makeRequest())) events.push(e);

    expect(events).toHaveLength(1);
    expect(events[0].type).toBe('error');
    expect((events[0] as any).error.code).toBe(HarnessErrorCode.PROVIDER_API_ERROR);
    expect((events[0] as any).error.statusCode).toBe(502);
    expect((events[0] as any).error.recoverable).toBe(true);
  });

  it('completeStream() yields error for 429', async () => {
    fetchMock.mockResolvedValueOnce(new Response('Too Many Requests', { status: 429 }));

    const events = [];
    for await (const e of provider.completeStream(makeRequest())) events.push(e);

    expect(events[0].type).toBe('error');
    expect((events[0] as any).error.code).toBe(HarnessErrorCode.PROVIDER_API_ERROR);
    // Ollama doesn't distinguish rate limits specially — all non-ok responses are API_ERROR
  });

  it('completeStream() does not require an API key (local server)', async () => {
    // Verify that completeStream works even with an empty key getter
    const localProvider = new OllamaProvider(makeConfig(), () => '');
    fetchMock.mockResolvedValueOnce(
      new Response(
        ndjsonStream([
          {
            message: { content: 'Local response' },
            done: true,
            prompt_eval_count: 2,
            eval_count: 2,
          },
        ]),
        { status: 200 },
      ),
    );

    const events = [];
    for await (const e of localProvider.completeStream(makeRequest())) events.push(e);

    const done = events.find((e) => e.type === 'done');
    expect(done).toBeDefined();
    // Ollama completeStream does NOT check for API key — it's local
  });
});
