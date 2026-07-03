// CircuitBreaker — failure counter with auto-trip for repeated task failures
// When the same task fails ≥ threshold times, the circuit opens:
//   OPEN  → kill sandbox, git reset --hard, notify user
//   HALF_OPEN → allow one more attempt after cooldown
//   CLOSED → normal operation

export type BreakerState = 'CLOSED' | 'OPEN' | 'HALF_OPEN';

interface BreakerEntry {
  taskId: string;
  failureCount: number;
  lastFailureAt: number;
  state: BreakerState;
  openedAt: number | null;
}

export class CircuitBreaker {
  private breakers: Map<string, BreakerEntry> = new Map();
  private failureThreshold: number;
  private cooldownMs: number;
  private onTrip?: (taskId: string, failureCount: number) => void;

  constructor(opts?: { failureThreshold?: number; cooldownMs?: number; onTrip?: (taskId: string, failureCount: number) => void }) {
    this.failureThreshold = opts?.failureThreshold ?? 3;
    this.cooldownMs = opts?.cooldownMs ?? 60_000;
    this.onTrip = opts?.onTrip;
  }

  /** Record a failure for a task. Returns true if the circuit tripped. */
  recordFailure(taskId: string): { state: BreakerState; tripped: boolean; failureCount: number } {
    let entry = this.breakers.get(taskId);

    if (!entry) {
      entry = { taskId, failureCount: 0, lastFailureAt: 0, state: 'CLOSED', openedAt: null };
      this.breakers.set(taskId, entry);
    }

    // If already OPEN, check cooldown
    if (entry.state === 'OPEN') {
      const elapsed = Date.now() - (entry.openedAt ?? 0);
      if (elapsed >= this.cooldownMs) {
        entry.state = 'HALF_OPEN';
      } else {
        return { state: 'OPEN', tripped: false, failureCount: entry.failureCount };
      }
    }

    entry.failureCount++;
    entry.lastFailureAt = Date.now();

    if (entry.failureCount >= this.failureThreshold) {
      entry.state = 'OPEN';
      entry.openedAt = Date.now();
      this.onTrip?.(taskId, entry.failureCount);
      return { state: 'OPEN', tripped: true, failureCount: entry.failureCount };
    }

    return { state: entry.state, tripped: false, failureCount: entry.failureCount };
  }

  /** Record a success. Resets the breaker to CLOSED. */
  recordSuccess(taskId: string): void {
    const entry = this.breakers.get(taskId);
    if (entry) {
      entry.failureCount = 0;
      entry.state = 'CLOSED';
      entry.openedAt = null;
    }
  }

  /** Check if a task's circuit is currently open. */
  isOpen(taskId: string): boolean {
    const entry = this.breakers.get(taskId);
    if (!entry || entry.state !== 'OPEN') return false;

    // Check if cooldown has elapsed
    const elapsed = Date.now() - (entry.openedAt ?? 0);
    if (elapsed >= this.cooldownMs) {
      entry.state = 'HALF_OPEN';
      return false;
    }
    return true;
  }

  /** Get the current state of a task's breaker. */
  getState(taskId: string): BreakerState {
    return this.breakers.get(taskId)?.state ?? 'CLOSED';
  }

  /** Get the failure count for a task. */
  getFailureCount(taskId: string): number {
    return this.breakers.get(taskId)?.failureCount ?? 0;
  }

  /** Manually reset a breaker (e.g., after user approval). */
  reset(taskId: string): void {
    this.breakers.delete(taskId);
  }

  /** Reset all breakers. */
  resetAll(): void {
    this.breakers.clear();
  }

  /** Get all currently open breakers. */
  getOpenBreakers(): BreakerEntry[] {
    return Array.from(this.breakers.values()).filter(b => b.state === 'OPEN');
  }

  /** Get a summary of all breakers for UI display. */
  getSummary(): Array<{ taskId: string; state: BreakerState; failures: number }> {
    return Array.from(this.breakers.values()).map(b => ({
      taskId: b.taskId,
      state: b.state,
      failures: b.failureCount,
    }));
  }
}
