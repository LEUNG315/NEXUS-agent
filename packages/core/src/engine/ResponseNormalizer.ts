// ResponseNormalizer — unified message/event format normalization
// Transforms raw provider output into neutral HarnessStreamEvent format
// + OutputStyleFilter: hard post-generation constraints (emoji, filler, jargon)

import type { HarnessStreamEvent, TokenUsage } from '@nexus-ai/shared';

// ── OutputStyleFilter: hard (non-prompt) output quality constraints ──

const EMOJI_REGEX = /[\u{1F600}-\u{1F64F}\u{1F300}-\u{1F5FF}\u{1F680}-\u{1F6FF}\u{1F1E0}-\u{1F1FF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}\u{FE00}-\u{FE0F}\u{1F900}-\u{1F9FF}\u{1FA00}-\u{1FA6F}\u{1FA70}-\u{1FAFF}\u{2300}-\u{23FF}\u{2B50}\u{2764}\u{1F494}\u{2934}\u{2935}\u{25AA}\u{25AB}\u{25FB}\u{25FC}\u{25FE}\u{2B1B}\u{2B1C}\u{2122}\u{00AE}\u{00A9}]/gu;

const FILLER_PATTERNS = [
  /\bessentially\b/gi, /\bbasically\b/gi, /\bactually\b/gi,
  /\binterestingly\b/gi, /\bnotably\b/gi, /\bimportantly\b/gi,
  /^Great question!/im, /^Good point!/im, /^Good question!/im,
  /^That's a great/im,
];

const JARGON_PATTERNS: Array<[RegExp, string]> = [
  [/\bdeep dive\b/gi, 'detailed analysis'],
  [/\bcircle back\b/gi, 'return to'],
  [/\bmove the needle\b/gi, 'make progress'],
  [/\bcircle up\b/gi, 'meet'],
  [/\bbandwidth\b/gi, 'capacity'],
  [/\bsynergy\b/gi, 'combined effect'],
  [/\b低垂的果实\b/g, '容易实现的目标'],
  [/\b闭环\b/g, '完整回路'],
  [/\b抓手\b/g, '切入点'],
  [/\b颗粒度\b/g, '细节层次'],
  [/\b赋能\b/g, '增强能力'],
  [/\b打法\b/g, '策略'],
  [/\b对齐\b/g, '协调'],
  [/\b拉通\b/g, '协调各方'],
  [/\b水位\b/g, '水平'],
];

// Hard-strip patterns: removed entirely from output, not replaced
const HARD_STRIP_PATTERNS: RegExp[] = [
  // Chinese meta-commentary anti-patterns
  /^当前我[^。\n]*[。，]?\s*/gm,
  /^如果你(?:愿意|需要|要)[^。\n]*[。]?\s*/gm,
  /^你可以把[^。\n]*发[给我][^。\n]*[。]?\s*/gm,
  /^以下是一个可[^。\n]*模板[^。\n]*[。]?\s*/gm,
  /^下一步你[^。\n]*[。]?\s*/gm,
  /^需要注意[的是][^。\n]*[。]?\s*/gm,
  /^我可以(?:继续|立刻|马上|给你)[^。\n]*(?:升级|100字|300字|朋友圈|晨会|专业|短版|长版)[^。\n]*[。]?\s*/gm,
  // Empty template rows
  /^\| `[A-Z]+` \| `[^|]*` \| `[^|]*` \|\s*$/gm,
  /^- (?:`[A-Z]+`|[A-Z]+)：`[^`]*`\s*$/gm,
];

export class OutputStyleFilter {
  enabled = true;

  /** Apply all hard filters to a completed assistant message. */
  filter(text: string): { filtered: string; warnings: string[] } {
    const warnings: string[] = [];
    let filtered = text;

    // 1. Emoji stripping
    const emojiCount = (filtered.match(EMOJI_REGEX) || []).length;
    if (emojiCount > 0) {
      filtered = filtered.replace(EMOJI_REGEX, '');
      warnings.push(`Stripped ${emojiCount} emoji(s)`);
    }

    // 2. Filler phrase detection (warn only)
    for (const pattern of FILLER_PATTERNS) {
      if (pattern.test(filtered)) {
        warnings.push(`Filler detected: ${pattern.source}`);
        break;
      }
    }

    // 3. Jargon replacement
    for (const [pattern, replacement] of JARGON_PATTERNS) {
      if (pattern.test(filtered)) {
        filtered = filtered.replace(pattern, replacement);
        warnings.push(`Replaced jargon: "${pattern.source}" → "${replacement}"`);
      }
    }

    // 4. Hard-strip meta-commentary anti-patterns (removes the entire matching line)
    for (const pattern of HARD_STRIP_PATTERNS) {
      if (pattern.test(filtered)) {
        const before = filtered.length;
        filtered = filtered.replace(pattern, '');
        if (filtered.length < before) {
          warnings.push(`Hard-stripped pattern: ${pattern.source}`);
        }
      }
    }

    // 5. Post-strip cleanup: remove blank lines left by hard-strip
    filtered = filtered.replace(/\n{3,}/g, '\n\n');

    return { filtered, warnings };
  }

  /** Streaming mode: filter individual delta chunks (lightweight, only emoji strip). */
  filterDelta(chunk: string): string {
    if (!this.enabled) return chunk;
    return chunk.replace(EMOJI_REGEX, '');
  }
}

// Singleton
let _styleFilter: OutputStyleFilter | null = null;
export function getOutputStyleFilter(): OutputStyleFilter {
  if (!_styleFilter) _styleFilter = new OutputStyleFilter();
  return _styleFilter;
}

// ── Provider raw event types ───────────────────────────────────

export type ProviderRawEvent =
  | { type: 'text-delta'; content: string }
  | { type: 'tool-call-start'; toolCall: { id: string; name: string; arguments: Record<string, unknown> } }
  | { type: 'thinking-delta'; content: string }
  | { type: 'done'; usage: TokenUsage; cost: number }
  | { type: 'error'; error: unknown };

export class ResponseNormalizer {
  normalize(event: HarnessStreamEvent): HarnessStreamEvent {
    return event;
  }

  /** Convert OpenAI streaming event to neutral format. */
  normalizeOpenAIEvent(chunk: Record<string, unknown>):
    | { type: 'text-delta'; content: string }
    | { type: 'tool-buffer'; index: number; id?: string; name?: string; args?: string }
    | { type: 'done'; usage: TokenUsage }
    | null {
    if (!chunk.choices || !Array.isArray(chunk.choices) || chunk.choices.length === 0) {
      // Usage-only chunk (some providers)
      if (chunk.usage) {
        const u = chunk.usage as Record<string, number>;
        return { type: 'done', usage: { inputTokens: u.prompt_tokens ?? 0, outputTokens: u.completion_tokens ?? 0, totalTokens: (u.prompt_tokens ?? 0) + (u.completion_tokens ?? 0) } };
      }
      return null;
    }

    const choice = chunk.choices[0] as Record<string, unknown>;
    const delta = choice.delta as Record<string, unknown> | undefined;

    if (delta?.content) {
      return { type: 'text-delta', content: delta.content as string };
    }

    if (delta?.tool_calls) {
      const tcs = delta.tool_calls as Array<Record<string, unknown>>;
      for (const tc of tcs) {
        const index = tc.index as number;
        const fn = tc.function as Record<string, string> | undefined;
        return {
          type: 'tool-buffer',
          index,
          id: tc.id as string | undefined,
          name: fn?.name,
          args: fn?.arguments,
        };
      }
    }

    if (chunk.usage) {
      const u = chunk.usage as Record<string, number>;
      return { type: 'done', usage: { inputTokens: u.prompt_tokens ?? 0, outputTokens: u.completion_tokens ?? 0, totalTokens: (u.prompt_tokens ?? 0) + (u.completion_tokens ?? 0) } };
    }

    return null;
  }

  /** Assemble buffered OpenAI tool calls into final format. */
  assembleOpenAIToolCalls(buffer: Map<number, { id: string; name: string; args: string }>): Array<{ id: string; name: string; input: Record<string, unknown> }> {
    const result: Array<{ id: string; name: string; input: Record<string, unknown> }> = [];
    for (const idx of [...buffer.keys()].sort((a, b) => a - b)) {
      const v = buffer.get(idx)!;
      let input: Record<string, unknown> = {};
      try { input = JSON.parse(v.args || '{}'); } catch { input = { _raw: v.args }; }
      result.push({ id: v.id || `call_${idx}`, name: v.name, input });
    }
    return result;
  }

  /** Normalize Anthropic content block deltas. */
  normalizeAnthropicDelta(delta: Record<string, unknown>):
    | { type: 'text-delta'; content: string }
    | { type: 'thinking-delta'; content: string }
    | { type: 'tool-use-start'; id: string; name: string; input: Record<string, unknown> }
    | null {
    const deltaType = delta.type as string;
    if (deltaType === 'text_delta' && delta.text) {
      return { type: 'text-delta', content: delta.text as string };
    }
    if (deltaType === 'thinking_delta' && delta.thinking) {
      return { type: 'thinking-delta', content: delta.thinking as string };
    }
    return null;
  }
}
