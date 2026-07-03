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

export class GeminiProvider extends BaseProvider {
  readonly providerType: ProviderType = 'gemini';

  constructor(
    private config: ProviderConnection,
    private getApiKey: () => string,
  ) {
    super();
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
          'Gemini API key is not available',
          { statusCode: 401, recoverable: false },
        ),
      };
      return;
    }

    const url = `${this.config.baseUrl}/models/${request.modelId}:streamGenerateContent?alt=sse`;

    // Build Gemini contents from UnifiedMessage[]
    const contents = request.messages.map((m) => {
      let role: string;
      let text = m.content;

      if (m.role === 'assistant') {
        role = 'model';
      } else if (m.role === 'system') {
        role = 'user';
        text = `System: ${text}`;
      } else {
        role = 'user';
      }

      return {
        role,
        parts: [{ text }],
      };
    });

    // Merge consecutive messages from the same role
    const mergedContents: Array<{ role: string; parts: Array<{ text: string }> }> = [];
    for (const content of contents) {
      const last = mergedContents[mergedContents.length - 1];
      if (last && last.role === content.role) {
        last.parts[0].text += '\n' + content.parts[0].text;
      } else {
        mergedContents.push(content);
      }
    }

    const body: Record<string, unknown> = {
      contents: mergedContents,
      generationConfig: {
        ...(request.maxTokens ? { maxOutputTokens: request.maxTokens } : {}),
        ...(request.effort && request.effort !== 'off' ? { thinkingConfig: { thinkingBudget: request.effort === 'quick' ? 4096 : request.effort === 'deep' ? 16384 : 32768 } } : {}),
        ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
      },
    };

    // Send tool declarations to Gemini (functionDeclarations format)
    const tools = request.highFreqTools ?? request.tools;
    if (tools && tools.length > 0) {
      const functionDeclarations = tools.map(t => ({
        name: t.name,
        description: t.description ?? '',
        parameters: t.parameters ?? { type: 'object', properties: {} },
      }));
      body.tools = [{ functionDeclarations }];
    }

    let response: Response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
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
          `Failed to connect to Gemini: ${err instanceof Error ? err.message : String(err)}`,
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
          `Gemini API error (${response.status}): ${errorBody}`,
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
    let fullText = '';

    for await (const data of this.parseSSEStream(response)) {
      try {
        const parsed = JSON.parse(data);
        const candidate = parsed.candidates?.[0];
        if (!candidate) continue;

        const part = candidate.content?.parts?.[0];
        if (part?.text) {
          // Gemini returns cumulative text, so we track the full text and
          // yield only the delta
          const cumulative = part.text as string;
          if (cumulative.length > fullText.length) {
            const delta = cumulative.slice(fullText.length);
            fullText = cumulative;
            yield { type: 'text-delta', content: delta };
          }
        }

        // Handle functionCall (Gemini tool use). In streaming mode a functionCall
        // arrives once fully formed, not as deltas.
        if (part?.functionCall) {
          const fc = part.functionCall as { name: string; args: Record<string, unknown> };
          yield {
            type: 'tool-call-start',
            toolCall: {
              id: fc.name + '-' + crypto.randomUUID().slice(0, 8),
              name: fc.name,
              arguments: fc.args ?? {},
            },
          };
        }

        // Extract usage if present
        if (parsed.usageMetadata) {
          inputTokens = parsed.usageMetadata.promptTokenCount ?? 0;
          outputTokens = parsed.usageMetadata.candidatesTokenCount ?? 0;
        }
      } catch {
        // Skip unparseable chunks
      }
    }

    // Fallback: estimate tokens locally if API didn't provide usage
    if (inputTokens === 0 && outputTokens === 0) {
      outputTokens = estimateTokenCount(fullText);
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
        'Gemini API key is not available',
        { statusCode: 401, recoverable: false },
      );
    }

    const url = `${this.config.baseUrl}/models/${request.modelId}:generateContent`;

    const contents = request.messages.map((m) => {
      let role: string;
      let text = m.content;

      if (m.role === 'assistant') {
        role = 'model';
      } else if (m.role === 'system') {
        role = 'user';
        text = `System: ${text}`;
      } else {
        role = 'user';
      }

      return {
        role,
        parts: [{ text }],
      };
    });

    const body: Record<string, unknown> = {
      contents,
      generationConfig: {
        ...(request.maxTokens ? { maxOutputTokens: request.maxTokens } : {}),
        ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
      },
    };

    let response: Response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify(body),
        signal: request.signal,
        ...(getSharedAgent() as any ? { dispatcher: getSharedAgent() as any } : {}),
      });
    } catch (err) {
      throw new HarnessError(
        HarnessErrorCode.PROVIDER_API_ERROR,
        `Failed to connect to Gemini: ${err instanceof Error ? err.message : String(err)}`,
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
        `Gemini API error (${response.status}): ${errorBody}`,
        {
          statusCode: response.status,
          recoverable: response.status >= 500 || response.status === 429,
        },
      );
    }

    const data = (await response.json()) as Record<string, unknown>;
    const candidate = (data.candidates as Array<Record<string, unknown>>)?.[0];
    const content = candidate?.content as Record<string, unknown> | undefined;
    const parts = content?.parts as Array<{ text?: string }> | undefined;
    const textContent = parts?.map((p) => p.text ?? '').join('') ?? '';

    const usageMeta = data.usageMetadata as Record<string, number> | undefined;
    const tokenUsage: TokenUsage = {
      inputTokens: usageMeta?.promptTokenCount ?? 0,
      outputTokens: usageMeta?.candidatesTokenCount ?? 0,
      totalTokens: (usageMeta?.promptTokenCount ?? 0) + (usageMeta?.candidatesTokenCount ?? 0),
    };

    const model = this.config.models.find((m) => m.id === request.modelId);
    const { calculateCost } = await import('@nexus-ai/shared');
    const cost = model ? calculateCost(tokenUsage, model) : 0;

    return {
      id: crypto.randomUUID(),
      sessionId: request.sessionId,
      role: 'assistant',
      content: textContent,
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
    return !!(config.baseUrl && config.type === 'gemini');
  }
}
