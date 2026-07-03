import type {
  ChatRequest,
  HarnessStreamEvent,
  UnifiedMessage,
  ModelInfo,
  ProviderConnection,
  ProviderType,
  TokenUsage,
} from '@nexus-ai/shared';
import { HarnessError, HarnessErrorCode, estimateTokenCount } from '@nexus-ai/shared';
import { BaseProvider } from './BaseProvider.js';
import { getSharedAgent } from './SharedAgent.js';

export class OllamaProvider extends BaseProvider {
  readonly providerType: ProviderType = 'ollama';

  constructor(
    private config: ProviderConnection,
    private getApiKey: () => string,
  ) {
    super();
  }

  async *completeStream(
    request: ChatRequest,
  ): AsyncGenerator<HarnessStreamEvent> {
    // Ollama is local — no API key required, but we still call getApiKey
    // for consistency with the factory pattern

    const url = `${this.config.baseUrl}/api/chat`;
    const body: Record<string, unknown> = {
      model: request.modelId,
      messages: request.messages.map((m) => ({
        role: m.role,
        content: m.content,
      })),
      stream: true,
      options: {
        ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
        ...(request.maxTokens ? { num_predict: request.maxTokens } : {}),
      },
    };

    // Send tool declarations for models that support native tool calling
    const tools = request.highFreqTools ?? request.tools;
    if (tools && tools.length > 0) {
      body.tools = tools.map(t => ({
        type: 'function',
        function: {
          name: t.name,
          description: t.description ?? '',
          parameters: t.parameters ?? { type: 'object', properties: {} },
        },
      }));
    }

    let response: Response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
        signal: request.signal,
        ...(getSharedAgent() as any ? { dispatcher: getSharedAgent() as any } : {}),
      });
    } catch (err) {
      yield {
        type: 'error',
        error: new HarnessError(
          HarnessErrorCode.PROVIDER_API_ERROR,
          `Failed to connect to Ollama: ${err instanceof Error ? err.message : String(err)}`,
          { statusCode: 502, recoverable: true },
        ),
      };
      return;
    }

    if (!response.ok) {
      let errorBody = '';
      try {
        errorBody = await response.text();
      } catch {
        // ignore
      }
      yield {
        type: 'error',
        error: new HarnessError(
          HarnessErrorCode.PROVIDER_API_ERROR,
          `Ollama API error (${response.status}): ${errorBody}`,
          {
            statusCode: response.status,
            recoverable: response.status >= 500 || response.status === 429,
          },
        ),
      };
      return;
    }

    if (!response.body) {
      yield { type: 'done', usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 }, cost: 0 };
      return;
    }

    let inputTokens = 0;
    let outputTokens = 0;
    let collectedText = '';
    // Accumulate streaming tool calls (Ollama uses OpenAI-compatible format)
    const toolCallAcc = new Map<number, { id: string; name: string; arguments: string }>();

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed) continue;

          try {
            const parsed = JSON.parse(trimmed);

            // Handle text content
            if (parsed.message?.content) {
              const delta = parsed.message.content as string;
              if (delta) {
                collectedText += delta;
                yield { type: 'text-delta', content: delta };
              }
            }

            // Handle streaming tool calls (Ollama OpenAI-compatible format)
            if (parsed.message?.tool_calls) {
              for (const tc of parsed.message.tool_calls) {
                const idx = tc.index ?? 0;
                if (!toolCallAcc.has(idx)) {
                  toolCallAcc.set(idx, { id: '', name: '', arguments: '' });
                }
                const acc = toolCallAcc.get(idx)!;
                if (tc.id) acc.id = tc.id;
                if (tc.function?.name) acc.name = tc.function.name;
                if (tc.function?.arguments) {
                  acc.arguments += typeof tc.function.arguments === 'string'
                    ? tc.function.arguments
                    : JSON.stringify(tc.function.arguments);
                }
              }
            }

            // Handle done event
            if (parsed.done) {
              inputTokens = parsed.prompt_eval_count ?? 0;
              outputTokens = parsed.eval_count ?? 0;
              // Yield accumulated tool calls on done
              for (const [idx, acc] of [...toolCallAcc.entries()].sort(([a], [b]) => a - b)) {
                if (acc.name) {
                  const args = (() => { try { return acc.arguments ? JSON.parse(acc.arguments) : {}; } catch { return {}; } })();
                  yield { type: 'tool-call-start', toolCall: { id: acc.id || `call_${idx}`, name: acc.name, arguments: args } };
                }
              }
              toolCallAcc.clear();
            }
          } catch {
            // Skip unparseable lines
          }
        }
      }

      // Flush remaining buffer
      if (buffer.trim()) {
        try {
          const parsed = JSON.parse(buffer.trim());
          if (parsed.message?.content) {
            collectedText += parsed.message.content as string;
            yield { type: 'text-delta', content: parsed.message.content as string };
          }
          if (parsed.done) {
            inputTokens = parsed.prompt_eval_count ?? 0;
            outputTokens = parsed.eval_count ?? 0;
          }
        } catch {
          // Skip unparseable final chunk
        }
      }
    } finally {
      reader.releaseLock();
    }

    // Yield any remaining accumulated tool calls before done
    for (const [idx, acc] of [...toolCallAcc.entries()].sort(([a], [b]) => a - b)) {
      if (acc.name) {
        const args = (() => { try { return acc.arguments ? JSON.parse(acc.arguments) : {}; } catch { return {}; } })();
        yield { type: 'tool-call-start', toolCall: { id: acc.id || `call_${idx}`, name: acc.name, arguments: args } };
      }
    }

    // Fallback: estimate tokens locally if API didn't provide usage
    if (inputTokens === 0 && outputTokens === 0) {
      outputTokens = estimateTokenCount(collectedText);
      inputTokens = request.messages.reduce((sum, m) => sum + estimateTokenCount(typeof m.content === 'string' ? m.content : ''), 0);
    }

    const usage: TokenUsage = {
      inputTokens,
      outputTokens,
      totalTokens: inputTokens + outputTokens,
    };
    const model = this.config.models.find((m) => m.id === request.modelId);
    const { calculateCost } = await import('@nexus-ai/shared');
    const cost = model ? calculateCost(usage, model) : 0;

    yield { type: 'done', usage, cost };
  }

  async complete(request: ChatRequest): Promise<UnifiedMessage> {
    const url = `${this.config.baseUrl}/api/chat`;
    const body = {
      model: request.modelId,
      messages: request.messages.map((m) => ({
        role: m.role,
        content: m.content,
      })),
      stream: false,
      options: {
        ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
        ...(request.maxTokens ? { num_predict: request.maxTokens } : {}),
      },
    };

    let response: Response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
        signal: request.signal,
        ...(getSharedAgent() as any ? { dispatcher: getSharedAgent() as any } : {}),
      });
    } catch (err) {
      throw new HarnessError(
        HarnessErrorCode.PROVIDER_API_ERROR,
        `Failed to connect to Ollama: ${err instanceof Error ? err.message : String(err)}`,
        { statusCode: 502, recoverable: true },
      );
    }

    if (!response.ok) {
      let errorBody = '';
      try {
        errorBody = await response.text();
      } catch {
        // ignore
      }
      throw new HarnessError(
        HarnessErrorCode.PROVIDER_API_ERROR,
        `Ollama API error (${response.status}): ${errorBody}`,
        {
          statusCode: response.status,
          recoverable: response.status >= 500 || response.status === 429,
        },
      );
    }

    const data = (await response.json()) as Record<string, unknown>;
    const message = data.message as Record<string, unknown> | undefined;

    const tokenUsage: TokenUsage = {
      inputTokens: (data.prompt_eval_count as number) ?? 0,
      outputTokens: (data.eval_count as number) ?? 0,
      totalTokens: ((data.prompt_eval_count as number) ?? 0) + ((data.eval_count as number) ?? 0),
    };

    const model = this.config.models.find((m) => m.id === request.modelId);
    const { calculateCost } = await import('@nexus-ai/shared');
    const cost = model ? calculateCost(tokenUsage, model) : 0;

    return {
      id: crypto.randomUUID(),
      sessionId: request.sessionId,
      role: 'assistant',
      content: (message?.content as string) ?? '',
      createdAt: new Date().toISOString(),
      tokenUsage,
    };
  }

  listModels(): ModelInfo[] {
    return this.config.models;
  }

  countTokens(text: string): number {
    return estimateTokenCount(text);
  }

  validateConfig(config: ProviderConnection): boolean {
    return !!(config.baseUrl && config.type === 'ollama');
  }
}
