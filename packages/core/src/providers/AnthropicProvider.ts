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

// ── Cache constants ──────────────────────────────────────────────

/** Minimum characters for a content block to be worth caching. */
const MIN_CACHE_CHARS = 200;
/** Number of most recent messages to exclude from caching (they change each request). */
const UNCACHED_RECENT_MESSAGES = 2;
/** Maximum content blocks before inserting intermediate cache breakpoints.
 *  Anthropic API cache walks backward at most 20 blocks per breakpoint.
 *  CC places intermediate breakpoints every ~15 blocks. */
const MAX_BLOCKS_PER_BREAKPOINT = 15;

/**
 * Split a system prompt at the cache breakpoint for prefix-preserving caching.
 * The prefix (L0+L1+L2) is static across requests within a project → cached.
 * The suffix (L3+L4+L5+L6) varies per request → not cached.
 */
function buildSystemBlocks(
  systemText: string,
  cacheBreakpoint?: number,
): Array<{ type: 'text'; text: string; cache_control?: { type: 'ephemeral' } }> {
  const blocks: Array<{ type: 'text'; text: string; cache_control?: { type: 'ephemeral' } }> = [];

  if (!systemText) return blocks;

  // If we have a cache breakpoint, split into cached prefix + uncached suffix
  if (cacheBreakpoint && cacheBreakpoint > 0 && cacheBreakpoint < systemText.length) {
    const prefix = systemText.slice(0, cacheBreakpoint);
    const suffix = systemText.slice(cacheBreakpoint);

    if (prefix.length >= MIN_CACHE_CHARS) {
      blocks.push({ type: 'text', text: prefix, cache_control: { type: 'ephemeral' } });
    } else {
      blocks.push({ type: 'text', text: prefix });
    }

    if (suffix.trim()) {
      blocks.push({ type: 'text', text: suffix });
    }
  } else {
    // No breakpoint — cache the whole thing if it's long enough
    if (systemText.length >= MIN_CACHE_CHARS) {
      blocks.push({ type: 'text', text: systemText, cache_control: { type: 'ephemeral' } });
    } else {
      blocks.push({ type: 'text', text: systemText });
    }
  }

  return blocks;
}

/**
 * Apply cache_control to historical messages for prompt caching.
 * Only messages before the last N are cached (they don't change between requests).
 * Handles both string content and content blocks arrays.
 */
function buildCachedMessages(
  messages: Array<{ role: string; content: unknown }>,
): Array<{ role: string; content: unknown }> {
  const msgCount = messages.length;
  return messages.map((m, i) => {
    // Don't cache the most recent messages — they change each turn
    if (i >= msgCount - UNCACHED_RECENT_MESSAGES) return m;
    // Don't cache short messages — not worth the overhead
    const content = m.content;
    if (typeof content === 'string') {
      if (content.length < MIN_CACHE_CHARS) return m;
      return {
        ...m,
        content: [{ type: 'text', text: content, cache_control: { type: 'ephemeral' } }],
      };
    }
    if (Array.isArray(content)) {
      // Add cache_control to the last block + intermediate breakpoints every ~15 blocks.
      // The Anthropic API cache walks backward at most 20 blocks per breakpoint,
      // so agentic loops with many tool_use/tool_result blocks need intermediate markers.
      const totalBlocks = content.length;
      const cached = content.map((block, bi) => {
        const isLast = bi === totalBlocks - 1;
        const isIntermediate = totalBlocks > MAX_BLOCKS_PER_BREAKPOINT
          && bi > 0
          && bi % MAX_BLOCKS_PER_BREAKPOINT === 0;
        if ((isLast || isIntermediate) && typeof block === 'object' && block !== null) {
          const b = block as Record<string, unknown>;
          if (b.type === 'text' || b.type === 'tool_result') {
            return { ...b, cache_control: { type: 'ephemeral' as const } };
          }
        }
        return block;
      });
      return { ...m, content: cached };
    }
    return m;
  });
}

/**
 * Convert a UnifiedMessage to Anthropic API message format.
 * Tool calls become tool_use blocks; tool results become tool_result blocks.
 */
function convertToAnthropicMessage(m: { role: string; content: string; toolCalls?: Array<{ id: string; name: string; arguments: Record<string, unknown> }>; toolResult?: { toolCallId: string; output: string; error?: string } }): { role: string; content: unknown } {
  const role = m.role === 'assistant' ? 'assistant' : 'user';

  // Assistant message with tool_calls → text + tool_use blocks
  if (m.role === 'assistant' && m.toolCalls && m.toolCalls.length > 0) {
    const blocks: Array<Record<string, unknown>> = [];
    if (m.content) {
      blocks.push({ type: 'text', text: m.content });
    }
    for (const tc of m.toolCalls) {
      blocks.push({ type: 'tool_use', id: tc.id, name: tc.name, input: tc.arguments });
    }
    return { role, content: blocks };
  }

  // Tool result message → tool_result block
  if (m.role === 'tool' && m.toolResult) {
    const content = m.toolResult.error
      ? `Error: ${m.toolResult.error}\n${m.content ?? ''}`
      : (m.content ?? m.toolResult.output);
    return {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: m.toolResult.toolCallId, content }],
    };
  }

  // Plain text message
  return { role, content: m.content };
}

// ═══════════════════════════════════════════════════════════════════

export class AnthropicProvider extends BaseProvider {
  readonly providerType: ProviderType = 'anthropic';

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
          'Anthropic API key is not available',
          { statusCode: 401, recoverable: false },
        ),
      };
      return;
    }

    const url = `${this.config.baseUrl}/messages`;

    // Build Anthropic messages from UnifiedMessage[]
    const messages = request.messages
      .filter((m) => m.role !== 'system')
      .map(convertToAnthropicMessage);

    // Extract system prompt — either from request.systemPrompt or from the system message
    const systemMessage = request.messages.find((m) => m.role === 'system');
    const systemText = request.systemPrompt ?? (systemMessage?.content as string | undefined);

    // Build system blocks with prefix-preserving cache breakpoint (set by ContextAssembler)
    const cacheBreakpoint = request.cacheBreakpoint;
    const systemBlocks = buildSystemBlocks(systemText ?? '', cacheBreakpoint);

    const body: Record<string, unknown> = {
      model: request.modelId,
      messages: buildCachedMessages(messages),
      stream: true,
      max_tokens: request.maxTokens ?? 4096,
      ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
    };

    if (systemBlocks.length > 0) {
      body.system = systemBlocks;
    }

    // Thinking effort → budget_tokens mapping (CC-compatible)
    if (request.effort && request.effort !== 'off') {
      const budgetMap: Record<string, number> = { quick: 4096, deep: 16384, research: 32768 };
      const budget = request.thinkingBudget ?? budgetMap[request.effort] ?? 4096;
      body.thinking = { type: 'enabled' as const, budget_tokens: budget };
      const currentMax = (body.max_tokens as number) || 4096;
      if (currentMax < budget + 4096) body.max_tokens = budget + 16384;
    }

    let response: Response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': apiKey,
          'anthropic-version': '2023-06-01',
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
          `Failed to connect to Anthropic: ${err instanceof Error ? err.message : String(err)}`,
          { statusCode: 502, recoverable: true },
        ),
      };
      return;
    }

    if (!response.ok) {
      let errorBody = '';
      try { errorBody = await response.text(); } catch { /* ignore */ }
      yield {
        type: 'error',
        error: new HarnessError(
          response.status === 429
            ? HarnessErrorCode.PROVIDER_RATE_LIMIT
            : response.status === 401 || response.status === 403
              ? HarnessErrorCode.PROVIDER_AUTH_ERROR
              : HarnessErrorCode.PROVIDER_API_ERROR,
          `Anthropic API error (${response.status}): ${errorBody}`,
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
    let cacheReadTokens = 0;
    let cacheCreationTokens = 0;
    let collectedText = '';
    // Accumulate streaming tool_use blocks. content_block_start carries name+id,
    // content_block_delta carries input_json_delta fragments.
    const toolAcc = new Map<number, { id: string; name: string; input_json: string }>();

    for await (const data of this.parseSSEStream(response)) {
      try {
        const parsed = JSON.parse(data);

        switch (parsed.type) {
          case 'content_block_start': {
            const block = parsed.content_block;
            if (block?.type === 'tool_use') {
              const idx = parsed.index ?? 0;
              toolAcc.set(idx, { id: block.id ?? '', name: block.name ?? '', input_json: '' });
            }
            break;
          }
          case 'content_block_delta': {
            const delta = parsed.delta;
            const idx = parsed.index ?? 0;
            if (delta?.type === 'text_delta' && delta.text) {
              collectedText += delta.text as string;
              yield { type: 'text-delta', content: delta.text as string };
            } else if (delta?.type === 'input_json_delta' && delta.partial_json) {
              const acc = toolAcc.get(idx);
              if (acc) acc.input_json += delta.partial_json as string;
            }
            break;
          }
          case 'content_block_stop': {
            // A content block is complete — if it's a tool_use, emit it now
            const idx = parsed.index ?? 0;
            const acc = toolAcc.get(idx);
            if (acc && acc.name) {
              const args = (() => { try { return acc.input_json ? JSON.parse(acc.input_json) : {}; } catch { return {}; } })();
              yield {
                type: 'tool-call-start',
                toolCall: { id: acc.id, name: acc.name, arguments: args },
              };
              toolAcc.delete(idx);
            }
            break;
          }
          case 'message_start': {
            if (parsed.message?.usage) {
              inputTokens = parsed.message.usage.input_tokens ?? 0;
              outputTokens = parsed.message.usage.output_tokens ?? 0;
              cacheReadTokens = parsed.message.usage.cache_read_input_tokens ?? 0;
              cacheCreationTokens = parsed.message.usage.cache_creation_input_tokens ?? 0;
            }
            break;
          }
          case 'message_delta': {
            if (parsed.usage) {
              outputTokens += parsed.usage.output_tokens ?? 0;
            }
            break;
          }
        }
      } catch { /* skip unparseable chunks */ }
    }

    // Yield any remaining tool use blocks (stream ended without content_block_stop)
    for (const [, acc] of [...toolAcc.entries()].sort(([, a], [, b]) => a.id.localeCompare(b.id))) {
      if (acc.name) {
        const args = (() => { try { return acc.input_json ? JSON.parse(acc.input_json) : {}; } catch { return {}; } })();
        yield { type: 'tool-call-start', toolCall: { id: acc.id, name: acc.name, arguments: args } };
      }
    }

    if (inputTokens === 0 && outputTokens === 0) {
      outputTokens = estimateTokenCount(collectedText);
      inputTokens = request.messages.reduce((sum, m) => sum + estimateTokenCount(typeof m.content === 'string' ? m.content : ''), 0);
    }

    const usage: TokenUsage = {
      inputTokens,
      outputTokens,
      totalTokens: inputTokens + outputTokens,
      cacheReadTokens: cacheReadTokens > 0 ? cacheReadTokens : undefined,
      cacheCreationTokens: cacheCreationTokens > 0 ? cacheCreationTokens : undefined,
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
        'Anthropic API key is not available',
        { statusCode: 401, recoverable: false },
      );
    }

    const url = `${this.config.baseUrl}/messages`;

    const messages = request.messages
      .filter((m) => m.role !== 'system')
      .map(convertToAnthropicMessage);

    const systemMessage = request.messages.find((m) => m.role === 'system');
    const systemText = request.systemPrompt ?? (systemMessage?.content as string | undefined);

    const body: Record<string, unknown> = {
      model: request.modelId,
      messages,
      stream: false,
      max_tokens: request.maxTokens ?? 4096,
      ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
    };

    if (systemText) {
      // For non-streaming, cache the full system prompt
      if (systemText.length >= MIN_CACHE_CHARS) {
        body.system = [{ type: 'text' as const, text: systemText, cache_control: { type: 'ephemeral' as const } }];
      } else {
        body.system = systemText;
      }
    }

    let response: Response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': apiKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify(body),
        signal: request.signal,
        ...(getSharedAgent() as any ? { dispatcher: getSharedAgent() as any } : {}),
      });
    } catch (err) {
      throw new HarnessError(
        HarnessErrorCode.PROVIDER_API_ERROR,
        `Failed to connect to Anthropic: ${err instanceof Error ? err.message : String(err)}`,
        { statusCode: 502, recoverable: true },
      );
    }

    if (!response.ok) {
      let errorBody = '';
      try { errorBody = await response.text(); } catch { /* ignore */ }
      throw new HarnessError(
        response.status === 429
          ? HarnessErrorCode.PROVIDER_RATE_LIMIT
          : response.status === 401 || response.status === 403
            ? HarnessErrorCode.PROVIDER_AUTH_ERROR
            : HarnessErrorCode.PROVIDER_API_ERROR,
        `Anthropic API error (${response.status}): ${errorBody}`,
        {
          statusCode: response.status,
          recoverable: response.status >= 500 || response.status === 429,
        },
      );
    }

    const data = (await response.json()) as Record<string, unknown>;
    const content = (data.content as Array<{ type: string; text?: string }>) ?? [];
    const textContent = content
      .filter((c) => c.type === 'text')
      .map((c) => c.text ?? '')
      .join('');

    const usage = data.usage as Record<string, number> | undefined;
    const tokenUsage: TokenUsage = {
      inputTokens: usage?.input_tokens ?? 0,
      outputTokens: usage?.output_tokens ?? 0,
      totalTokens: (usage?.input_tokens ?? 0) + (usage?.output_tokens ?? 0),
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
    return !!(config.baseUrl && config.type === 'anthropic');
  }
}
