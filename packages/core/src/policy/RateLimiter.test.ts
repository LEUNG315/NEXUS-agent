import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { RateLimiter } from './RateLimiter.js';

describe('RateLimiter', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('allows requests when tokens are available', () => {
    const rl = new RateLimiter(10, 1);
    expect(rl.allowRequest()).toBe(true);
  });

  it('records requests and consumes tokens', () => {
    const rl = new RateLimiter(5, 1);
    for (let i = 0; i < 5; i++) {
      expect(rl.allowRequest()).toBe(true);
      rl.recordRequest();
    }
    // No more tokens
    expect(rl.allowRequest()).toBe(false);
  });

  it('refills tokens over time', () => {
    const rl = new RateLimiter(10, 2); // 2 tokens/sec
    // Consume all tokens
    for (let i = 0; i < 10; i++) {
      rl.recordRequest();
    }
    expect(rl.allowRequest()).toBe(false);

    // Advance by 1 second => 2 tokens refilled
    vi.advanceTimersByTime(1000);
    expect(rl.allowRequest()).toBe(true);
    rl.recordRequest();
    expect(rl.allowRequest()).toBe(true);
    rl.recordRequest();
    expect(rl.allowRequest()).toBe(false);
  });

  it('caps tokens at maxTokens', () => {
    const rl = new RateLimiter(5, 100); // Very fast refill
    vi.advanceTimersByTime(10000); // Way more than enough time
    // Should still only have maxTokens (5)
    let allowed = 0;
    for (let i = 0; i < 10; i++) {
      if (rl.allowRequest()) {
        rl.recordRequest();
        allowed++;
      }
    }
    expect(allowed).toBe(5);
  });

  it('allowRequest does not consume tokens (only recordRequest does)', () => {
    const rl = new RateLimiter(3, 1);
    expect(rl.allowRequest()).toBe(true);
    expect(rl.allowRequest()).toBe(true);
    expect(rl.allowRequest()).toBe(true);
    expect(rl.allowRequest()).toBe(true); // Still true, nothing consumed
  });

  it('starts with full token bucket', () => {
    const rl = new RateLimiter(60, 1);
    expect(rl.allowRequest()).toBe(true);
  });
});
