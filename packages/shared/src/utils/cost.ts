import type { TokenUsage } from '../types/chat.js';
import type { ModelInfo } from '../types/provider.js';

export function calculateCost(usage: TokenUsage, model: ModelInfo): number {
  const inputCost = (usage.inputTokens / 1000) * model.pricing.inputPer1k;
  const outputCost = (usage.outputTokens / 1000) * model.pricing.outputPer1k;
  return inputCost + outputCost;
}

export function formatCost(cost: number): string {
  if (cost < 0.01) {
    return `$${cost.toFixed(4)}`;
  }
  return `$${cost.toFixed(2)}`;
}
