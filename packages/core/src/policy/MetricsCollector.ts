// MetricsCollector — Prometheus-compatible observability metrics
// No external dependencies; all counters are plain number primitives

let _instance: MetricsCollector | null = null;

/** Return the module-level singleton MetricsCollector instance. */
export function getMetricsCollector(): MetricsCollector {
  if (!_instance) {
    _instance = new MetricsCollector();
  }
  return _instance;
}

export class MetricsCollector {
  // ── Counters ──
  private _requestsTotal = 0;
  private _tokensTotal = 0;
  private _cacheReadTokensTotal = 0;
  private _cacheWriteTokensTotal = 0;
  private _toolCallsTotal = 0;
  private _toolErrorsTotal = 0;
  private _toolDenialsTotal = 0;

  // ── Gauges ──
  private _requestsInFlight = 0;

  // ── Latency tracking (rolling) ──
  private _latencyMsCumulative = 0;
  private _latencyMsCount = 0;

  // ── Cache hit ratio window (Phase 21) ──
  private _cacheHitRatioWindow: number[] = [];
  private readonly _cacheHitWindowSize = 10;
  private _lowHitStreak = 0;
  private _lastPrefixHash: string | null = null;
  private _prefixChanged = false;

  // ── Public API ────────────────────────────────────────────────

  /**
   * Record a completed chat request.
   * Increments requestsTotal, adds token counts, decrements the in-flight gauge,
   * and accumulates latency for the rolling average.
   */
  recordRequest(tokens: number, cacheRead: number, latencyMs: number, cacheWrite?: number): void {
    this._requestsTotal++;
    this._tokensTotal += tokens;
    this._cacheReadTokensTotal += cacheRead;
    if (cacheWrite !== undefined) this._cacheWriteTokensTotal += cacheWrite;
    this._requestsInFlight = Math.max(0, this._requestsInFlight - 1);
    this._latencyMsCumulative += latencyMs;
    this._latencyMsCount++;
  }

  /** Record cache hit ratio for a single request and update rolling window. */
  recordCacheHitRatio(ratio: number): void {
    this._cacheHitRatioWindow.push(ratio);
    if (this._cacheHitRatioWindow.length > this._cacheHitWindowSize) {
      this._cacheHitRatioWindow = this._cacheHitRatioWindow.slice(-this._cacheHitWindowSize);
    }
    // Track low-hit streaks for diagnostic alerts
    if (ratio < 0.5) {
      this._lowHitStreak++;
    } else {
      this._lowHitStreak = 0;
    }
  }

  /** Record prefix hash for drift detection. */
  recordPrefixHash(hash: string): void {
    if (this._lastPrefixHash !== null && this._lastPrefixHash !== hash) {
      this._prefixChanged = true;
    }
    this._lastPrefixHash = hash;
  }

  /** Get cache diagnostics: rolling hit ratio, trend, prefix stability. */
  getCacheDiagnostics(): {
    currentRatio: number;
    windowAvg: number;
    trend: 'improving' | 'degrading' | 'stable';
    lowHitStreak: number;
    lowHitWarning: boolean;
    prefixStable: boolean;
  } {
    const currentRatio = this._cacheHitRatioWindow.length > 0
      ? this._cacheHitRatioWindow[this._cacheHitRatioWindow.length - 1]
      : 0;
    const windowAvg = this._cacheHitRatioWindow.length > 0
      ? this._cacheHitRatioWindow.reduce((s, r) => s + r, 0) / this._cacheHitRatioWindow.length
      : 0;

    let trend: 'improving' | 'degrading' | 'stable' = 'stable';
    if (this._cacheHitRatioWindow.length >= 3) {
      const recent = this._cacheHitRatioWindow.slice(-3);
      const firstHalf = recent[0];
      const lastHalf = recent[recent.length - 1];
      if (lastHalf > firstHalf + 0.1) trend = 'improving';
      else if (lastHalf < firstHalf - 0.1) trend = 'degrading';
    }

    return {
      currentRatio,
      windowAvg: Math.round(windowAvg * 100) / 100,
      trend,
      lowHitStreak: this._lowHitStreak,
      lowHitWarning: this._lowHitStreak >= 5,
      prefixStable: !this._prefixChanged,
    };
  }

  /** Record a single tool execution (success or failure). */
  recordToolCall(): void {
    this._toolCallsTotal++;
  }

  /** Record a tool invocation that resulted in an error. */
  recordToolError(): void {
    this._toolErrorsTotal++;
  }

  /** Record a tool call that was denied by the permission system. */
  recordToolDenial(): void {
    this._toolDenialsTotal++;
  }

  /** Increment the in-flight request gauge (call when a request begins). */
  incrementInFlight(): void {
    this._requestsInFlight++;
  }

  // ── Exporters ──────────────────────────────────────────────────

  /** Return all counters and gauges as a plain object. */
  getMetrics() {
    const avgLatency =
      this._latencyMsCount > 0
        ? Math.round((this._latencyMsCumulative / this._latencyMsCount) * 100) / 100
        : 0;

    return {
      requestsTotal: this._requestsTotal,
      tokensTotal: this._tokensTotal,
      cacheReadTokensTotal: this._cacheReadTokensTotal,
      toolCallsTotal: this._toolCallsTotal,
      toolErrorsTotal: this._toolErrorsTotal,
      toolDenialsTotal: this._toolDenialsTotal,
      requestsInFlight: this._requestsInFlight,
      latencyMsAvg: avgLatency,
    };
  }

  /**
   * Return all metrics in Prometheus exposition format (text/plain).
   * Suitable for scraping by a Prometheus server.
   */
  getPrometheusMetrics(): string {
    const m = this.getMetrics();

    const lines = [
      // Counter: requests
      '# HELP nexus_requests_total Total API requests',
      '# TYPE nexus_requests_total counter',
      `nexus_requests_total ${m.requestsTotal}`,
      '',
      // Counter: tokens
      '# HELP nexus_tokens_total Total tokens consumed',
      '# TYPE nexus_tokens_total counter',
      `nexus_tokens_total ${m.tokensTotal}`,
      '',
      // Counter: cache read tokens
      '# HELP nexus_cache_read_tokens_total Total cache read tokens',
      '# TYPE nexus_cache_read_tokens_total counter',
      `nexus_cache_read_tokens_total ${m.cacheReadTokensTotal}`,
      '',
      // Counter: tool calls
      '# HELP nexus_tool_calls_total Total tool calls',
      '# TYPE nexus_tool_calls_total counter',
      `nexus_tool_calls_total ${m.toolCallsTotal}`,
      '',
      // Counter: tool errors
      '# HELP nexus_tool_errors_total Total tool errors',
      '# TYPE nexus_tool_errors_total counter',
      `nexus_tool_errors_total ${m.toolErrorsTotal}`,
      '',
      // Counter: tool denials
      '# HELP nexus_tool_denials_total Total tool denials',
      '# TYPE nexus_tool_denials_total counter',
      `nexus_tool_denials_total ${m.toolDenialsTotal}`,
      '',
      // Gauge: in-flight requests
      '# HELP nexus_requests_in_flight Current in-flight requests',
      '# TYPE nexus_requests_in_flight gauge',
      `nexus_requests_in_flight ${m.requestsInFlight}`,
      '',
      // Gauge: average latency
      '# HELP nexus_latency_ms_avg Average request latency in milliseconds',
      '# TYPE nexus_latency_ms_avg gauge',
      `nexus_latency_ms_avg ${m.latencyMsAvg}`,
      '',
    ];

    return lines.join('\n');
  }
}
