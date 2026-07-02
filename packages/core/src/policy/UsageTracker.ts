import type { TokenUsage } from '@nexus-ai/shared';
import type { ModelInfo } from '@nexus-ai/shared';
import { calculateCost } from '@nexus-ai/shared';

interface SessionUsageEntry {
  tokens: number;
  cost: number;
  cacheReadTokens: number;
  providerId: string;
  modelId: string;
}

export class UsageTracker {
  private sessions: Map<string, SessionUsageEntry> = new Map();
  private models: Map<string, ModelInfo> = new Map();
  /** Per-experiment-budget tracking: budgetId → { limit, spent, sessions } */
  private budgets: Map<string, { limit: number; spent: number; sessionIds: Set<string> }> = new Map();

  registerModel(providerId: string, model: ModelInfo): void {
    this.models.set(`${providerId}:${model.id}`, model);
  }

  /** Set an experiment budget. All sessions tagged with this budgetId share the cap. */
  setBudget(budgetId: string, limitUsd: number): void {
    const existing = this.budgets.get(budgetId);
    if (existing) {
      existing.limit = limitUsd;
    } else {
      this.budgets.set(budgetId, { limit: limitUsd, spent: 0, sessionIds: new Set() });
    }
  }

  /** Tag a session as belonging to an experiment budget. */
  tagSessionBudget(sessionId: string, budgetId: string): void {
    const budget = this.budgets.get(budgetId);
    if (budget) {
      budget.sessionIds.add(sessionId);
    }
  }

  /** Get budget stats for cost cap enforcement. */
  getBudgetStats(budgetId: string): { limit: number; spent: number } | null {
    const budget = this.budgets.get(budgetId);
    if (!budget) return null;
    return { limit: budget.limit, spent: budget.spent };
  }

  trackUsage(
    sessionId: string,
    providerId: string,
    modelId: string,
    usage: TokenUsage,
  ): void {
    const model = this.models.get(`${providerId}:${modelId}`);
    const cost = model ? calculateCost(usage, model) : 0;

    const cacheRead = usage.cacheReadTokens ?? 0;

    const existing = this.sessions.get(sessionId);
    if (existing) {
      existing.tokens += usage.totalTokens;
      existing.cost += cost;
      existing.cacheReadTokens += cacheRead;
    } else {
      this.sessions.set(sessionId, {
        tokens: usage.totalTokens,
        cost,
        cacheReadTokens: cacheRead,
        providerId,
        modelId,
      });
    }

    // Track against experiment budgets
    for (const [, budget] of this.budgets) {
      if (budget.sessionIds.has(sessionId)) {
        budget.spent += cost;
      }
    }
  }

  getSessionUsage(sessionId: string): { tokens: number; cost: number } {
    const entry = this.sessions.get(sessionId);
    if (!entry) return { tokens: 0, cost: 0 };
    return { tokens: entry.tokens, cost: entry.cost };
  }

  /** Extended session stats for cost cap checks. */
  getSessionStats(sessionId: string): { tokens: number; cost: number; totalCost: number; cacheHitRatio: number } | null {
    const entry = this.sessions.get(sessionId);
    if (!entry) return null;
    return {
      tokens: entry.tokens,
      cost: entry.cost,
      totalCost: entry.cost,
      cacheHitRatio: entry.tokens > 0 ? entry.cacheReadTokens / entry.tokens : 0,
    };
  }

  resetSession(sessionId: string): void {
    this.sessions.delete(sessionId);
  }

  getTotalUsage(): { tokens: number; cost: number; cacheReadTokens: number } {
    let tokens = 0;
    let cost = 0;
    let cacheReadTokens = 0;
    for (const entry of this.sessions.values()) {
      tokens += entry.tokens;
      cost += entry.cost;
      cacheReadTokens += entry.cacheReadTokens;
    }
    return { tokens, cost, cacheReadTokens };
  }
}
