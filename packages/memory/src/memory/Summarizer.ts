const MIN_SENTENCE_LENGTH = 20;
const MAX_SUMMARY_SENTENCES = 5;

/**
 * Produces a brief summary from conversation messages using simple heuristics.
 * Extracts the most informative sentences based on message length and position.
 * No external LLM calls — purely local string processing.
 */
export class Summarizer {
  summarize(messages: Array<{ role: string; content: string }>): string {
    const filtered = messages.filter(
      (m) => m.role === 'user' || m.role === 'assistant',
    );

    if (filtered.length === 0) return '';

    // Extract sentences from all messages
    const sentences: Array<{ text: string; score: number }> = [];
    for (let i = 0; i < filtered.length; i++) {
      const msg = filtered[i];
      const extracted = this.extractSentences(msg.content);
      for (const sent of extracted) {
        if (sent.length < MIN_SENTENCE_LENGTH) continue;
        // Score: longer sentences score higher, plus a position bonus
        // (later messages in the conversation are more relevant)
        const positionBonus = (i / Math.max(filtered.length - 1, 1)) * 0.5;
        const lengthScore = Math.min(sent.length / 200, 1.0);
        sentences.push({ text: sent, score: lengthScore + positionBonus });
      }
    }

    if (sentences.length === 0) return '';

    // Sort by score descending, take top N
    sentences.sort((a, b) => b.score - a.score);
    const top = sentences.slice(0, MAX_SUMMARY_SENTENCES);
    // Keep original conversation order
    top.sort(
      (a, b) =>
        filtered.findIndex((m) => m.content.includes(a.text)) -
        filtered.findIndex((m) => m.content.includes(b.text)),
    );

    return top.map((s) => s.text.trim()).join(' ');
  }

  private extractSentences(text: string): string[] {
    // Split on sentence boundaries: . ! ? followed by space or end
    const raw = text.split(/(?<=[.!?])\s+/);
    return raw.filter((s) => s.length >= MIN_SENTENCE_LENGTH).map((s) => s.trim());
  }
}
