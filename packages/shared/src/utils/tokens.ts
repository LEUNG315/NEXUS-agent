// Token counting — delegates to tiktoken WASM for accurate counts
// Stub: returns estimate based on ~4 chars per token until tiktoken is wired

export function estimateTokenCount(text: string): number {
  return Math.ceil(text.length / 4);
}

export function estimateMessagesTokenCount(
  messages: Array<{ content: string }>,
): number {
  return messages.reduce((sum, m) => sum + estimateTokenCount(m.content), 0);
}
