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

export class DeepSeekProvider extends BaseProvider {
  readonly providerType: ProviderType = 'deepseek';

  constructor(
    private config: ProviderConnection,
    private getApiKey: () => string,
  ) {
    super();
  }

  /** Repair orphaned tool messages before sending to DeepSeek.
   *  DeepSeek requires every tool role message to follow an assistant
   *  message with a matching tool_calls entry. Messages injected by the
   *  engine (reminders, loop detection, etc.) can break this pairing.
   *  Orphaned tool messages are converted to 'user' role to avoid 400 errors. */
  private repairToolRolePairing(messages: Array<Record<string, unknown>>): Array<Record<string, unknown>> {
    const validToolCallIds = new Set<string>();
    for (const msg of messages) {
      if (msg.role === 'assistant' && Array.isArray(msg.tool_calls)) {
        for (const tc of msg.tool_calls as Array<{ id: string }>) {
          if (tc.id) validToolCallIds.add(tc.id);
        }
      }
    }
    return messages.map((msg) => {
      if (msg.role === 'tool' && msg.tool_call_id && !validToolCallIds.has(msg.tool_call_id as string)) {
        return { ...msg, role: 'user' };
      }
      return msg;
    });
  }

  async *completeStream(
    request: ChatRequest,
  ): AsyncGenerator<HarnessStreamEvent> {
    const apiKey = this.getApiKey();
    if (!apiKey) {
      yield {
        type: 'error',
        error: new HarnessError(
          HarnessErrorCode.PROVIDER_AUTH_ERROR,
          'DeepSeek API key is not available',
          { statusCode: 401, recoverable: false },
        ),
      };
      return;
    }

    const url = `${this.config.baseUrl}/chat/completions`;
    const rawMessages = request.messages.map((m) => ({
      role: (m.toolResult?.toolCallId ? 'tool' : m.role === 'tool' ? 'user' : m.role) as string,
      content: (m.toolResult?.toolCallId ? m.toolResult.output : m.content) as string,
      ...(m.toolCalls
        ? { tool_calls: m.toolCalls.map((tc) => ({
            id: tc.id,
            type: 'function',
            function: {
              name: tc.name,
              arguments: JSON.stringify(tc.arguments),
            },
          })) }
        : {}),
      ...(m.toolResult?.toolCallId
        ? { tool_call_id: m.toolResult.toolCallId }
        : {}),
    }));
    const body = {
      model: request.modelId,
      messages: this.repairToolRolePairing(rawMessages),
      stream: true,
      ...(request.maxTokens ? { max_tokens: request.maxTokens } : {}),
      ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
      ...(request.effort && request.effort !== 'off' ? { reasoning_effort: request.effort === 'quick' ? 'low' : request.effort === 'deep' ? 'medium' : 'high' } : {}),
      ...(request.tools
        ? {
            tools: request.tools.map((t) => ({
              type: 'function',
              function: {
                name: t.name,
                description: t.description,
                parameters: t.parameters,
              },
            })),
          }
        : {}),
    };

    let response: Response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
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
          `Failed to connect to DeepSeek: ${err instanceof Error ? err.message : String(err)}`,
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
          response.status === 429
            ? HarnessErrorCode.PROVIDER_RATE_LIMIT
            : response.status === 401 || response.status === 403
              ? HarnessErrorCode.PROVIDER_AUTH_ERROR
              : HarnessErrorCode.PROVIDER_API_ERROR,
          `DeepSeek API error (${response.status}): ${errorBody}`,
          {
            statusCode: response.status,
            recoverable: response.status >= 500 || response.status === 429,
          },
        ),
      };
      return;
    }

    let inputTokens = 0;
    let outputTokens = 0;
    let collectedText = '';
    const toolCallAcc = new Map<number, { id: string; name: string; arguments: string }>();

    for await (const data of this.parseSSEStream(response)) {
      try {
        const parsed = JSON.parse(data);
        const choice = parsed.choices?.[0];
        if (!choice) continue;

        const delta = choice.delta;

        // Handle text content
        if (delta?.content) {
          collectedText += delta.content as string;
          yield { type: 'text-delta', content: delta.content as string };
        }

        // Handle tool calls
        if (delta?.tool_calls) {
          for (const tc of delta.tool_calls) {
            const idx = tc.index ?? 0;
            if (!toolCallAcc.has(idx)) {
              toolCallAcc.set(idx, { id: '', name: '', arguments: '' });
            }
            const acc = toolCallAcc.get(idx)!;
            if (tc.id) acc.id = tc.id;
            if (tc.function?.name) acc.name = tc.function.name;
            if (tc.function?.arguments) acc.arguments += tc.function.arguments;
          }
        }

        const finishReason = choice.finish_reason;
        if (finishReason === 'tool_calls' || finishReason === 'stop') {
          for (const [idx, acc] of [...toolCallAcc.entries()].sort(([a], [b]) => a - b)) {
            if (acc.name) {
              const args = (() => { try { return acc.arguments ? JSON.parse(acc.arguments) : {}; } catch { return {}; } })();
              yield { type: 'tool-call-start', toolCall: { id: acc.id || `call_${idx}`, name: acc.name, arguments: args } };
            }
          }
          toolCallAcc.clear();
        }

        // Extract usage if present
        if (parsed.usage) {
          inputTokens = parsed.usage.prompt_tokens ?? 0;
          outputTokens = parsed.usage.completion_tokens ?? 0;
        }
      } catch {
        // Skip unparseable chunks
      }
    }

    if (toolCallAcc.size > 0) {
      for (const [idx, acc] of [...toolCallAcc.entries()].sort(([a], [b]) => a - b)) {
        if (acc.name) {
          const args = (() => { try { return acc.arguments ? JSON.parse(acc.arguments) : {}; } catch { return {}; } })();
          yield { type: 'tool-call-start', toolCall: { id: acc.id || `call_${idx}`, name: acc.name, arguments: args } };
        }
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
    const apiKey = this.getApiKey();
    if (!apiKey) {
      throw new HarnessError(
        HarnessErrorCode.PROVIDER_AUTH_ERROR,
        'DeepSeek API key is not available',
        { statusCode: 401, recoverable: false },
      );
    }

    const url = `${this.config.baseUrl}/chat/completions`;
    const rawMessages = request.messages.map((m) => ({
      role: (m.toolResult?.toolCallId ? 'tool' : m.role === 'tool' ? 'user' : m.role) as string,
      content: (m.toolResult?.toolCallId ? m.toolResult.output : m.content) as string,
      ...(m.toolCalls
        ? { tool_calls: m.toolCalls.map((tc) => ({
            id: tc.id,
            type: 'function',
            function: {
              name: tc.name,
              arguments: JSON.stringify(tc.arguments),
            },
          })) }
        : {}),
      ...(m.toolResult?.toolCallId
        ? { tool_call_id: m.toolResult.toolCallId }
        : {}),
    }));
    const body = {
      model: request.modelId,
      messages: this.repairToolRolePairing(rawMessages),
      stream: false,
      ...(request.maxTokens ? { max_tokens: request.maxTokens } : {}),
      ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
      ...(request.tools
        ? {
            tools: request.tools.map((t) => ({
              type: 'function',
              function: {
                name: t.name,
                description: t.description,
                parameters: t.parameters,
              },
            })),
          }
        : {}),
    };

    let response: Response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(body),
        signal: request.signal,
        ...(getSharedAgent() as any ? { dispatcher: getSharedAgent() as any } : {}),
      });
    } catch (err) {
      throw new HarnessError(
        HarnessErrorCode.PROVIDER_API_ERROR,
        `Failed to connect to DeepSeek: ${err instanceof Error ? err.message : String(err)}`,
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
        response.status === 429
          ? HarnessErrorCode.PROVIDER_RATE_LIMIT
          : response.status === 401 || response.status === 403
            ? HarnessErrorCode.PROVIDER_AUTH_ERROR
            : HarnessErrorCode.PROVIDER_API_ERROR,
        `DeepSeek API error (${response.status}): ${errorBody}`,
        {
          statusCode: response.status,
          recoverable: response.status >= 500 || response.status === 429,
        },
      );
    }

    const data = (await response.json()) as Record<string, unknown>;
    const choice = (data.choices as Array<Record<string, unknown>>)?.[0];
    const message = choice?.message as Record<string, unknown> | undefined;
    const usage = data.usage as Record<string, number> | undefined;

    const tokenUsage: TokenUsage = {
      inputTokens: usage?.prompt_tokens ?? 0,
      outputTokens: usage?.completion_tokens ?? 0,
      totalTokens: (usage?.prompt_tokens ?? 0) + (usage?.completion_tokens ?? 0),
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
    return !!(config.baseUrl && config.type === 'deepseek');
  }
}
