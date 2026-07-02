// CachePrefixHasher — tracks system prompt prefix stability for cache optimization.
// Detects prefix drift between requests so we can warn when the Anthropic prompt cache
// is invalidated by unintentional prefix changes.
import { createHash } from 'node:crypto';

export interface PrefixSnapshot {
  /** SHA-256 of the full prefix (first 16 hex chars). */
  hash: string;
  /** Byte length of the prefix. */
  byteLength: number;
  /** When this snapshot was taken. */
  timestamp: string;
  /** Which strategy was used for this prefix. */
  strategy: 'static-heavy' | 'balanced';
}

export interface PrefixDiagnostics {
  /** Whether the prefix is stable (last two snapshots match). */
  stable: boolean;
  /** The current prefix hash. */
  currentHash: string;
  /** The previous prefix hash (null on first request). */
  previousHash: string | null;
  /** Number of times the prefix has changed. */
  changeCount: number;
  /** Total snapshots taken. */
  snapshotCount: number;
  /** The current strategy. */
  strategy: string;
}

export class CachePrefixHasher {
  private history: PrefixSnapshot[] = [];
  private changeCount = 0;
  private readonly maxHistory = 20;
  /** TTL latch: once set, never changes for the session (CC parity). */
  private ttlLatch: '5m' | '1h' | null = null;

  /** Hash a prefix string and record the snapshot. */
  snapshot(prefix: string, strategy: PrefixSnapshot['strategy'] = 'static-heavy'): PrefixSnapshot {
    const hash = createHash('sha256').update(prefix).digest('hex').slice(0, 16);
    const snap: PrefixSnapshot = {
      hash,
      byteLength: Buffer.byteLength(prefix, 'utf-8'),
      timestamp: new Date().toISOString(),
      strategy,
    };

    // Detect change
    if (this.history.length > 0 && this.history[this.history.length - 1].hash !== hash) {
      this.changeCount++;
    }

    this.history.push(snap);
    if (this.history.length > this.maxHistory) {
      this.history = this.history.slice(-this.maxHistory);
    }

    return snap;
  }

  /** Get diagnostics about prefix stability. */
  getDiagnostics(): PrefixDiagnostics {
    const current = this.history.length > 0 ? this.history[this.history.length - 1] : null;
    const previous = this.history.length > 1 ? this.history[this.history.length - 2] : null;

    return {
      stable: current !== null && previous !== null ? current.hash === previous.hash : true,
      currentHash: current?.hash ?? '(none)',
      previousHash: previous?.hash ?? null,
      changeCount: this.changeCount,
      snapshotCount: this.history.length,
      strategy: current?.strategy ?? 'static-heavy',
    };
  }

  /** Reset all history (e.g., on tool set change). */
  reset(): void {
    this.history = [];
    this.changeCount = 0;
  }

  /** Get the most recent snapshot. */
  get lastSnapshot(): PrefixSnapshot | null {
    return this.history.length > 0 ? this.history[this.history.length - 1] : null;
  }

  // ── TTL latch (CC parity) ─────────────────────────────────

  /**
   * Latch the cache TTL at session start. Once set, never changes for the session.
   * CC: "if (userEligible === null) userEligible = isSubscriber && !usingOverage"
   * This prevents mid-session TTL flips from invalidating ~20K tokens of cache.
   */
  latchTTL(isSubscriber: boolean, isUsingOverage: boolean): '5m' | '1h' {
    if (this.ttlLatch === null) {
      this.ttlLatch = (isSubscriber && !isUsingOverage) ? '1h' : '5m';
    }
    return this.ttlLatch;
  }

  /** Get the current latched TTL (null if not yet latched). */
  get latchedTTL(): '5m' | '1h' | null {
    return this.ttlLatch;
  }

  /** Force-set TTL (for testing). */
  setTTL(ttl: '5m' | '1h'): void {
    this.ttlLatch = ttl;
  }
}

// Singleton
let _hasher: CachePrefixHasher | null = null;
export function getCachePrefixHasher(): CachePrefixHasher {
  if (!_hasher) _hasher = new CachePrefixHasher();
  return _hasher;
}
export function resetCachePrefixHasher(): void {
  _hasher = null;
}
