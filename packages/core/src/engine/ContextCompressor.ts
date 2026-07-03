// ContextCompressor — 3-layer progressive compression for HarnessEngine.
// Layer 1: truncate large tool outputs (keep head + tail)
// Layer 2: lightweight model-based summarization of old rounds
// Layer 3: hard drop of oldest rounds when budget is exhausted

export interface CompressionStats {
  layer: 1 | 2 | 3;
  originalTokens: number;
  compressedTokens: number;
  ratio: number;
}

interface Message {
  role: string;
  content: string;
  toolCalls?: unknown[];
  toolResult?: unknown;
}

export class ContextCompressor {
  constructor(
    private opts: {
      layer1Threshold: number;  // chars — single message content cap
      layer2Threshold: number;  // total chars across all messages
      layer3Threshold: number;  // total chars hard cap
    } = {
      layer1Threshold: 10_000,  // 10KB per message
      layer2Threshold: 50_000,  // ~12K tokens total
      layer3Threshold: 80_000,  // ~20K tokens hard cap
    },
  ) {}

  /** Apply all 3 compression layers. Returns compressed messages and stats. */
  compress(messages: Message[]): { messages: Message[]; stats: CompressionStats[] } {
    const stats: CompressionStats[] = [];

    // Layer 1: per-message truncation
    let result = this.layer1Truncate(messages);
    if (result.stats) stats.push(result.stats);

    // Layer 2: summarization of old messages
    const totalChars = result.messages.reduce((sum, m) => sum + (m.content?.length ?? 0), 0);
    if (totalChars > this.opts.layer2Threshold) {
      result = this.layer2Summarize(result.messages);
      if (result.stats) stats.push(result.stats);
    }

    // Layer 3: hard drop oldest
    const finalChars = result.messages.reduce((sum, m) => sum + (m.content?.length ?? 0), 0);
    if (finalChars > this.opts.layer3Threshold) {
      result = this.layer3HardDrop(result.messages);
      if (result.stats) stats.push(result.stats);
    }

    return { messages: result.messages, stats };
  }

  /** Layer 1: truncate individual large messages, keeping head and tail. */
  private layer1Truncate(messages: Message[]): { messages: Message[]; stats?: CompressionStats } {
    let truncated = 0;
    const compressed = messages.map(m => {
      if (!m.content || m.content.length <= this.opts.layer1Threshold) return m;
      truncated++;
      const head = m.content.slice(0, this.opts.layer1Threshold * 0.6);
      const tail = m.content.slice(-this.opts.layer1Threshold * 0.4);
      return { ...m, content: head + '\n\n[...truncated...]\n\n' + tail };
    });

    if (truncated === 0) return { messages: compressed };
    const origChars = messages.reduce((s, m) => s + (m.content?.length ?? 0), 0);
    const compChars = compressed.reduce((s, m) => s + (m.content?.length ?? 0), 0);
    return {
      messages: compressed,
      stats: { layer: 1, originalTokens: Math.ceil(origChars / 4), compressedTokens: Math.ceil(compChars / 4), ratio: compChars / origChars },
    };
  }

  /** Layer 2: convert old tool outputs into brief summaries. */
  private layer2Summarize(messages: Message[]): { messages: Message[]; stats?: CompressionStats } {
    // Identify old rounds (first 50% of messages) and summarize them
    const split = Math.floor(messages.length * 0.5);
    const old = messages.slice(0, split);
    const recent = messages.slice(split);

    const summaryParts: string[] = [];
    let currentRound = '';
    for (const m of old) {
      if (m.role === 'assistant' && m.toolCalls) {
        currentRound = `Round with tools: ${m.toolCalls.map((tc: any) => tc.name).join(', ')}`;
      } else if (m.role === 'tool') {
        const preview = (m.content ?? '').slice(0, 100);
        currentRound += ` → ${preview}`;
        summaryParts.push(currentRound);
        currentRound = '';
      } else if (m.role === 'user' && m.content) {
        summaryParts.push(`User: ${m.content.slice(0, 80)}`);
      }
    }

    const summary = summaryParts.join('\n');
    const summaryMsg = { role: 'user', content: `[COMPRESSED HISTORY — ${old.length} messages condensed]\n${summary}` };

    const origChars = messages.reduce((s, m) => s + (m.content?.length ?? 0), 0);
    const result = [summaryMsg, ...recent];
    const compChars = result.reduce((s, m) => s + (m.content?.length ?? 0), 0);

    return {
      messages: result,
      stats: { layer: 2, originalTokens: Math.ceil(origChars / 4), compressedTokens: Math.ceil(compChars / 4), ratio: compChars / origChars },
    };
  }

  /** Layer 3: hard drop oldest rounds until under budget. */
  private layer3HardDrop(messages: Message[]): { messages: Message[]; stats?: CompressionStats } {
    const origChars = messages.reduce((s, m) => s + (m.content?.length ?? 0), 0);
    let total = origChars;
    const kept: Message[] = [];

    // Keep from the end (most recent) until under threshold
    for (let i = messages.length - 1; i >= 0 && total > this.opts.layer3Threshold; i--) {
      total -= messages[i].content?.length ?? 0;
    }

    // Rebuild: keep system message + recent messages
    const startIdx = messages.length - Math.floor((this.opts.layer3Threshold / origChars) * messages.length);
    const result = messages.slice(Math.max(0, startIdx));

    return {
      messages: result,
      stats: { layer: 3, originalTokens: Math.ceil(origChars / 4), compressedTokens: Math.ceil(total / 4), ratio: result.length / messages.length },
    };
  }
}
