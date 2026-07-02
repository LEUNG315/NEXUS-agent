// CacheBreakDetector — two-phase break detection (CC parity: promptCacheBreakDetection.ts)
//
// Phase 1 (pre-request): snapshot key dimensions, diff against last snapshot
// Phase 2 (post-response): check cache_read_input_tokens for drops, classify root cause
import { createHash } from 'node:crypto';

export interface CacheStateSnapshot {
  /** Timestamp of this snapshot. */
  timestamp: string;
  /** Hash of the system prompt prefix (first 16 chars of SHA-256). */
  prefixHash: string;
  /** Total registered tool count. */
  toolCount: number;
  /** Deterministic tool name list hash for detecting reordering. */
  toolNamesHash: string;
  /** Model ID. */
  modelId: string;
  /** Hash of CLAUDE.md content. */
  claudeMdHash: string;
  /** Output style. */
  outputStyle: string;
  /** Whether plan mode is active. */
  planMode: boolean;
  /** Thinking effort level. */
  thinkingEffort: string;
  /** Active session ID. */
  sessionId: string;
  /** Message count in the conversation. */
  messageCount: number;
  /** Hook injection hash (combines all prompt injections). */
  hookHash: string;
  /** Skill prompt hash (active skill template). */
  skillHash: string;
  /** High-frequency tool count. */
  highFreqToolCount: number;
}

export interface CacheBreakResult {
  /** Whether a cache break was detected. */
  broken: boolean;
  /** Classification of the break cause. */
  cause: 'client_change' | 'ttl_expiry' | 'server_eviction' | 'first_request' | 'none';
  /** Which dimension changed (for client_change). */
  changedDimension?: string;
  /** Previous cache_read_input_tokens. */
  previousCacheRead: number;
  /** Current cache_read_input_tokens. */
  currentCacheRead: number;
  /** Drop in cache read tokens. */
  drop: number;
  /** Drop percentage. */
  dropPercent: number;
}

const MIN_CACHE_DROP_TOKENS = 2000;  // CC threshold
const MIN_CACHE_DROP_PERCENT = 0.05;  // 5%

export class CacheBreakDetector {
  private lastSnapshot: CacheStateSnapshot | null = null;
  private lastCacheReadTokens = 0;
  private breakCount = 0;
  private totalChecks = 0;

  /** Phase 1: Snapshot current state before sending the request. */
  snapshot(params: {
    prefixHash: string;
    toolCount: number;
    toolNames: string[];
    modelId: string;
    claudeMdContent?: string;
    outputStyle?: string;
    planMode?: boolean;
    thinkingEffort?: string;
    sessionId?: string;
    messageCount: number;
    hookInjections?: string[];
    skillPrompt?: string;
    highFreqToolCount?: number;
  }): CacheStateSnapshot {
    const snap: CacheStateSnapshot = {
      timestamp: new Date().toISOString(),
      prefixHash: params.prefixHash,
      toolCount: params.toolCount,
      toolNamesHash: createHash('sha256')
        .update(params.toolNames.sort().join('|'))
        .digest('hex')
        .slice(0, 12),
      modelId: params.modelId,
      claudeMdHash: params.claudeMdContent
        ? createHash('sha256').update(params.claudeMdContent).digest('hex').slice(0, 12)
        : '',
      outputStyle: params.outputStyle ?? 'default',
      planMode: params.planMode ?? false,
      thinkingEffort: params.thinkingEffort ?? '',
      sessionId: params.sessionId ?? '',
      messageCount: params.messageCount,
      hookHash: params.hookInjections?.length
        ? createHash('sha256').update(params.hookInjections.join('|')).digest('hex').slice(0, 8)
        : '',
      skillHash: params.skillPrompt
        ? createHash('sha256').update(params.skillPrompt).digest('hex').slice(0, 8)
        : '',
      highFreqToolCount: params.highFreqToolCount ?? 0,
    };

    this.lastSnapshot = snap;
    return snap;
  }

  /** Phase 2: Check response for cache break. Compares cache_read_input_tokens
   *  against previous request and against the snapshot dimensions. */
  detectBreak(cacheReadTokens: number): CacheBreakResult {
    this.totalChecks++;
    const result: CacheBreakResult = {
      broken: false,
      cause: 'none',
      previousCacheRead: this.lastCacheReadTokens,
      currentCacheRead: cacheReadTokens,
      drop: 0,
      dropPercent: 0,
    };

    // First request — no baseline
    if (this.lastCacheReadTokens === 0 && cacheReadTokens === 0) {
      this.lastCacheReadTokens = cacheReadTokens;
      result.cause = 'first_request';
      return result;
    }

    if (this.lastCacheReadTokens > 0 && cacheReadTokens >= 0) {
      const drop = this.lastCacheReadTokens - cacheReadTokens;
      const dropPercent = this.lastCacheReadTokens > 0 ? drop / this.lastCacheReadTokens : 0;

      result.drop = drop;
      result.dropPercent = dropPercent;

      if (drop > MIN_CACHE_DROP_TOKENS && dropPercent > MIN_CACHE_DROP_PERCENT) {
        result.broken = true;
        this.breakCount++;

        // Classify root cause
        if (this.lastSnapshot) {
          // Client-side change: dimension mismatch across snapshots
          // (We already snapshot each request, so compare with current state via an external call)
          result.cause = 'client_change';
        } else if (cacheReadTokens === 0 && this.lastCacheReadTokens > 0) {
          // Complete cache miss — likely TTL expired
          result.cause = 'ttl_expiry';
        } else if (drop > this.lastCacheReadTokens * 0.5) {
          // Major drop — likely server-side eviction
          result.cause = 'server_eviction';
        } else {
          result.cause = 'client_change';
        }
      }
    }

    this.lastCacheReadTokens = cacheReadTokens;
    return result;
  }

  /** Compare two snapshots to find which dimension changed. Returns the dimension name or null. */
  findChangedDimension(prev: CacheStateSnapshot | null, current: CacheStateSnapshot): string | null {
    if (!prev) return null;
    if (prev.prefixHash !== current.prefixHash) return 'prefixHash';
    if (prev.toolCount !== current.toolCount) return 'toolCount';
    if (prev.toolNamesHash !== current.toolNamesHash) return 'toolNames';
    if (prev.modelId !== current.modelId) return 'modelId';
    if (prev.claudeMdHash !== current.claudeMdHash) return 'claudeMdContent';
    if (prev.outputStyle !== current.outputStyle) return 'outputStyle';
    if (prev.planMode !== current.planMode) return 'planMode';
    if (prev.thinkingEffort !== current.thinkingEffort) return 'thinkingEffort';
    if (prev.sessionId !== current.sessionId) return 'sessionId';
    if (prev.hookHash !== current.hookHash) return 'hookInjections';
    if (prev.skillHash !== current.skillHash) return 'skillPrompt';
    if (prev.highFreqToolCount !== current.highFreqToolCount) return 'highFreqToolCount';
    return null;
  }

  /** Get break statistics. */
  getStats(): { breakCount: number; totalChecks: number; breakRate: number } {
    return {
      breakCount: this.breakCount,
      totalChecks: this.totalChecks,
      breakRate: this.totalChecks > 0 ? this.breakCount / this.totalChecks : 0,
    };
  }

  /** Reset detector state. */
  reset(): void {
    this.lastSnapshot = null;
    this.lastCacheReadTokens = 0;
    this.breakCount = 0;
    this.totalChecks = 0;
  }
}

// Singleton
let _detector: CacheBreakDetector | null = null;
export function getCacheBreakDetector(): CacheBreakDetector {
  if (!_detector) _detector = new CacheBreakDetector();
  return _detector;
}
export function resetCacheBreakDetector(): void {
  _detector = null;
}
