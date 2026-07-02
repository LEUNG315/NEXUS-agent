export class RateLimiter {
  private tokens: number;
  private maxTokens: number;
  private refillRate: number; // tokens per second
  private lastRefillTime: number;
  private minRefillRate: number; // floor during rate-limit backoff
  /** Per-model rate tracking: modelKey → { tokens, maxQPS, consecutive429s, burstAllowance } */
  private models: Map<string, { tokens: number; maxTokens: number; refillRate: number; lastRefill: number; consecutive429s: number; currentQps: number }> = new Map();
  private modelMaxTokens = 30; // per-model default
  private burstAllowance = 3; // extra tokens for short bursts

  constructor(maxTokens = 60, refillRate = 1) {
    this.maxTokens = maxTokens;
    this.tokens = maxTokens;
    this.refillRate = refillRate; // default: 1 token per second (60/min)
    this.minRefillRate = refillRate / 10;
    this.lastRefillTime = Date.now();
  }

  allowRequest(): boolean {
    this.refill();
    return this.tokens >= 1;
  }

  recordRequest(): void {
    this.refill();
    if (this.tokens >= 1) {
      this.tokens -= 1;
    }
  }

  // ── Per-model rate limiting ──────────────────────────────

  /** Check if a request can be made to a specific model (per-model bucket + global bucket). */
  allowModelRequest(modelKey: string): boolean {
    if (!this.allowRequest()) return false; // global check first
    const m = this.getOrCreateModel(modelKey);
    const now = Date.now();
    const elapsed = (now - m.lastRefill) / 1000;
    m.tokens = Math.min(m.maxTokens, m.tokens + elapsed * m.refillRate);
    m.lastRefill = now;
    return m.tokens >= 1;
  }

  recordModelRequest(modelKey: string): void {
    this.recordRequest();
    const m = this.getOrCreateModel(modelKey);
    const now = Date.now();
    const elapsed = (now - m.lastRefill) / 1000;
    m.tokens = Math.min(m.maxTokens, m.tokens + elapsed * m.refillRate) - 1;
    m.lastRefill = now;
    // Track current QPS (simple moving average)
    m.currentQps = m.currentQps * 0.9 + 0.1; // decay + this request
  }

  /** Update per-model rate limit from API response headers (e.g. x-ratelimit-remaining). */
  updateModelLimit(modelKey: string, remainingRequests: number, resetAfterSeconds: number): void {
    const m = this.getOrCreateModel(modelKey);
    // Set max tokens to remaining + burst allowance
    m.maxTokens = Math.max(1, remainingRequests + this.burstAllowance);
    m.tokens = remainingRequests;
    m.refillRate = Math.max(0.5, remainingRequests / Math.max(resetAfterSeconds, 1));
    m.lastRefill = Date.now();
  }

  /** Report rate limit error → exponential backoff for the specific model. */
  reportModelRateLimit(modelKey: string, retryAfterSeconds: number): void {
    const m = this.getOrCreateModel(modelKey);
    m.consecutive429s++;
    m.tokens = 0;
    m.refillRate = Math.max(this.minRefillRate, 1 / Math.max(retryAfterSeconds, 1));
    // Exponential backoff: halve tokens for each consecutive 429
    const penalty = Math.pow(2, Math.min(m.consecutive429s, 5));
    m.maxTokens = Math.max(2, this.modelMaxTokens / penalty);
    setTimeout(() => {
      m.refillRate = this.modelMaxTokens / 60;
      m.maxTokens = this.modelMaxTokens;
    }, retryAfterSeconds * 1000);
  }

  /** Reset consecutive 429 counter on successful request. */
  modelRequestSuccess(modelKey: string): void {
    const m = this.models.get(modelKey);
    if (m) m.consecutive429s = 0;
  }

  getModelStats(modelKey: string): { currentQps: number; remainingTokens: number; consecutive429s: number } | null {
    const m = this.models.get(modelKey);
    if (!m) return null;
    return { currentQps: m.currentQps, remainingTokens: m.tokens, consecutive429s: m.consecutive429s };
  }

  /** Wait asynchronously until a token is available. */
  async waitForToken(maxWaitMs = 30000): Promise<boolean> {
    const start = Date.now();
    while (Date.now() - start < maxWaitMs) {
      if (this.allowRequest()) return true;
      await new Promise(r => setTimeout(r, 200));
    }
    return false;
  }

  /** Back off the rate limiter on receiving a 429 response. */
  reportRateLimit(retryAfterSeconds: number): void {
    // Severely reduce rate for the retry-after period
    this.tokens = 0;
    this.refillRate = Math.max(this.minRefillRate, 1 / Math.max(retryAfterSeconds, 1));
    // Reset after the backoff period
    setTimeout(() => {
      this.refillRate = this.maxTokens / 60; // restore default 1/sec
    }, retryAfterSeconds * 1000);
  }

  private refill(): void {
    const now = Date.now();
    const elapsed = (now - this.lastRefillTime) / 1000;
    const newTokens = elapsed * this.refillRate;
    this.tokens = Math.min(this.maxTokens, this.tokens + newTokens);
    this.lastRefillTime = now;
  }

  private getOrCreateModel(modelKey: string) {
    let m = this.models.get(modelKey);
    if (!m) {
      m = { tokens: this.modelMaxTokens, maxTokens: this.modelMaxTokens, refillRate: this.modelMaxTokens / 60, lastRefill: Date.now(), consecutive429s: 0, currentQps: 0 };
      this.models.set(modelKey, m);
    }
    return m;
  }
}
