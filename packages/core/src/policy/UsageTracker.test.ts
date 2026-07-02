import { describe, it, expect, vi, beforeEach } from 'vitest';
import { UsageTracker } from './UsageTracker.js';
import type { TokenUsage, ModelInfo } from '@nexus-ai/shared';

// Mock calculateCost from shared
vi.mock('@nexus-ai/shared', () => ({
  calculateCost: vi.fn((usage: TokenUsage, model: ModelInfo) => {
    // Simple cost calculation: input $3/mtok, output $15/mtok
    return ((usage.inputTokens ?? 0) * 3 + (usage.outputTokens ?? 0) * 15) / 1_000_000;
  }),
}));

import { calculateCost } from '@nexus-ai/shared';

function makeUsage(overrides?: Partial<TokenUsage>): TokenUsage {
  return {
    totalTokens: (overrides?.inputTokens ?? 100) + (overrides?.outputTokens ?? 50),
    inputTokens: overrides?.inputTokens ?? 100,
    outputTokens: overrides?.outputTokens ?? 50,
    ...overrides,
  };
}

function makeModel(overrides?: Partial<ModelInfo>): ModelInfo {
  return {
    id: 'test-model',
    name: 'Test Model',
    contextWindow: 200000,
    maxOutputTokens: 16384,
    supportsVision: false,
    supportsTools: true,
    tier: 'balanced',
    pricing: { inputPer1k: 0.003, outputPer1k: 0.015 },
    ...overrides,
  };
}

describe('UsageTracker', () => {
  let tracker: UsageTracker;

  beforeEach(() => {
    vi.clearAllMocks();
    tracker = new UsageTracker();
  });

  // ── Track usage ────────────────────────────────────────────────

  describe('trackUsage', () => {
    it('tracks usage for a session', () => {
      tracker.registerModel('provider-1', makeModel());
      tracker.trackUsage('session-1', 'provider-1', 'test-model', makeUsage());

      const sessionUsage = tracker.getSessionUsage('session-1');
      expect(sessionUsage.tokens).toBe(150); // 100 + 50
      expect(sessionUsage.cost).toBeGreaterThan(0);
    });

    it('accumulates tokens across multiple trackUsage calls', () => {
      tracker.registerModel('provider-1', makeModel());
      tracker.trackUsage('session-1', 'provider-1', 'test-model', makeUsage({ inputTokens: 200, outputTokens: 100 }));
      tracker.trackUsage('session-1', 'provider-1', 'test-model', makeUsage({ inputTokens: 300, outputTokens: 150 }));

      const sessionUsage = tracker.getSessionUsage('session-1');
      expect(sessionUsage.tokens).toBe(750); // 300 + 450
    });

    it('accumulates cost across multiple calls', () => {
      tracker.registerModel('provider-1', makeModel());
      tracker.trackUsage('session-1', 'provider-1', 'test-model', makeUsage({ inputTokens: 100, outputTokens: 50 }));

      const firstCost = tracker.getSessionUsage('session-1').cost;

      tracker.trackUsage('session-1', 'provider-1', 'test-model', makeUsage({ inputTokens: 100, outputTokens: 50 }));

      const totalCost = tracker.getSessionUsage('session-1').cost;
      expect(totalCost).toBeCloseTo(firstCost * 2, 10);
    });
  });

  // ── Get session usage ──────────────────────────────────────────

  describe('getSessionUsage', () => {
    it('returns zero for unknown session', () => {
      const usage = tracker.getSessionUsage('unknown-session');
      expect(usage).toEqual({ tokens: 0, cost: 0 });
    });

    it('returns correct token count', () => {
      tracker.registerModel('p1', makeModel());
      tracker.trackUsage('s1', 'p1', 'test-model', makeUsage({ inputTokens: 500, outputTokens: 200 }));

      const usage = tracker.getSessionUsage('s1');
      expect(usage.tokens).toBe(700);
    });

    it('returns zero cost when model is not registered', () => {
      // No model registered
      tracker.trackUsage('s1', 'p1', 'unknown-model', makeUsage());

      const usage = tracker.getSessionUsage('s1');
      expect(usage.cost).toBe(0);
    });
  });

  // ── Total usage ────────────────────────────────────────────────

  describe('getTotalUsage', () => {
    it('aggregates across all sessions', () => {
      tracker.registerModel('p1', makeModel());
      tracker.trackUsage('s1', 'p1', 'test-model', makeUsage({ inputTokens: 100, outputTokens: 50 }));
      tracker.trackUsage('s2', 'p1', 'test-model', makeUsage({ inputTokens: 200, outputTokens: 100 }));

      const total = tracker.getTotalUsage();
      expect(total.tokens).toBe(450); // 150 + 300
    });

    it('returns zero when no sessions exist', () => {
      const total = tracker.getTotalUsage();
      expect(total).toEqual({ tokens: 0, cost: 0, cacheReadTokens: 0 });
    });

    it('includes cache read tokens in total', () => {
      tracker.registerModel('p1', makeModel());
      tracker.trackUsage('s1', 'p1', 'test-model', makeUsage({
        inputTokens: 100,
        outputTokens: 50,
        cacheReadTokens: 200,
      }));

      const total = tracker.getTotalUsage();
      expect(total.cacheReadTokens).toBe(200);
    });
  });

  // ── Cache read tokens ──────────────────────────────────────────

  describe('cache read tokens accumulation', () => {
    it('accumulates cache read tokens across calls', () => {
      tracker.registerModel('p1', makeModel());
      tracker.trackUsage('s1', 'p1', 'test-model', makeUsage({ cacheReadTokens: 100 }));
      tracker.trackUsage('s1', 'p1', 'test-model', makeUsage({ cacheReadTokens: 200 }));

      // getTotalUsage includes cacheReadTokens
      const total = tracker.getTotalUsage();
      expect(total.cacheReadTokens).toBe(300);
    });

    it('treats undefined cacheReadTokens as 0', () => {
      tracker.registerModel('p1', makeModel());
      tracker.trackUsage('s1', 'p1', 'test-model', makeUsage()); // no cacheReadTokens

      const total = tracker.getTotalUsage();
      expect(total.cacheReadTokens).toBe(0);
    });
  });

  // ── Reset session ──────────────────────────────────────────────

  describe('resetSession', () => {
    it('removes session usage data', () => {
      tracker.registerModel('p1', makeModel());
      tracker.trackUsage('s1', 'p1', 'test-model', makeUsage({ inputTokens: 100, outputTokens: 50 }));

      tracker.resetSession('s1');

      const usage = tracker.getSessionUsage('s1');
      expect(usage).toEqual({ tokens: 0, cost: 0 });
    });

    it('does not affect other sessions', () => {
      tracker.registerModel('p1', makeModel());
      tracker.trackUsage('s1', 'p1', 'test-model', makeUsage({ inputTokens: 100, outputTokens: 50 }));
      tracker.trackUsage('s2', 'p1', 'test-model', makeUsage({ inputTokens: 200, outputTokens: 100 }));

      tracker.resetSession('s1');

      const s1Usage = tracker.getSessionUsage('s1');
      const s2Usage = tracker.getSessionUsage('s2');
      expect(s1Usage.tokens).toBe(0);
      expect(s2Usage.tokens).toBe(300);
    });

    it('handles reset of non-existent session gracefully', () => {
      expect(() => tracker.resetSession('nonexistent')).not.toThrow();
    });
  });

  // ── Multiple sessions ──────────────────────────────────────────

  describe('multiple sessions', () => {
    it('tracks each session independently', () => {
      tracker.registerModel('p1', makeModel());
      tracker.trackUsage('session-a', 'p1', 'test-model', makeUsage({ inputTokens: 100, outputTokens: 50 }));
      tracker.trackUsage('session-b', 'p1', 'test-model', makeUsage({ inputTokens: 300, outputTokens: 200 }));

      expect(tracker.getSessionUsage('session-a').tokens).toBe(150);
      expect(tracker.getSessionUsage('session-b').tokens).toBe(500);
    });

    it('sessions do not interfere with each other', () => {
      tracker.registerModel('p1', makeModel());
      tracker.trackUsage('s1', 'p1', 'test-model', makeUsage({ inputTokens: 100, outputTokens: 50 }));
      tracker.trackUsage('s1', 'p1', 'test-model', makeUsage({ inputTokens: 100, outputTokens: 50 }));

      expect(tracker.getSessionUsage('s1').tokens).toBe(300);

      tracker.trackUsage('s2', 'p1', 'test-model', makeUsage({ inputTokens: 500, outputTokens: 200 }));

      // s1 should still be 300
      expect(tracker.getSessionUsage('s1').tokens).toBe(300);
      expect(tracker.getSessionUsage('s2').tokens).toBe(700);
    });
  });

  // ── Model registration ─────────────────────────────────────────

  describe('registerModel', () => {
    it('registers a model for cost calculation', () => {
      const model = makeModel({ id: 'gpt-4', pricing: { inputPer1k: 0.03, outputPer1k: 0.06 } });
      tracker.registerModel('openai', model);

      tracker.trackUsage('s1', 'openai', 'gpt-4', makeUsage({ inputTokens: 1000, outputTokens: 500 }));

      const usage = tracker.getSessionUsage('s1');
      expect(usage.cost).toBeGreaterThan(0);
    });

    it('supports registering multiple models per provider', () => {
      tracker.registerModel('openai', makeModel({ id: 'gpt-4o' }));
      tracker.registerModel('openai', makeModel({ id: 'gpt-4o-mini' }));

      tracker.trackUsage('s1', 'openai', 'gpt-4o', makeUsage());
      tracker.trackUsage('s1', 'openai', 'gpt-4o-mini', makeUsage());

      // Both should work
      const usage = tracker.getSessionUsage('s1');
      expect(usage.tokens).toBe(300); // 150 + 150
    });
  });
});
