// DriftDetector — detect when model output diverges from the initial goal
// Phase 14.3: Monitors autonomous execution (godmode / agent loops) and
// detects semantic drift from the original task. Uses simple token overlap
// (no external embedding API needed) with graceful embedder fallback.

export interface DriftConfig {
  /** Minimum similarity (0–1) before output is considered drifted. */
  driftThreshold?: number;
  /** How many consecutive outputs below threshold trigger an alert. */
  consecutiveThreshold?: number;
  /** Check drift on every N-th output. */
  checkInterval?: number;
}

export interface DriftCheck {
  /** Whether the output has drifted from the goal. */
  drifted: boolean;
  /** Similarity score between the goal and the current output (0–1). */
  similarity: number;
  /** How many consecutive low-similarity outputs. */
  streak: number;
  /** Whether to auto-pause execution. */
  shouldPause: boolean;
  /** Human-readable summary. */
  summary: string;
  /** Key terms present in the goal but missing from the output. */
  missingTerms: string[];
}

export class DriftDetector {
  private goal: string = '';
  private goalTokens: Set<string> = new Set();
  private goalKeywords: Set<string> = new Set();
  private lowSimilarityStreak = 0;
  private checkCount = 0;
  private config: Required<DriftConfig>;

  constructor(config?: DriftConfig) {
    this.config = {
      driftThreshold: config?.driftThreshold ?? 0.15,
      consecutiveThreshold: config?.consecutiveThreshold ?? 3,
      checkInterval: config?.checkInterval ?? 1,
    };
  }

  /** Set the initial goal. Call once at the start of autonomous execution. */
  setGoal(goal: string): void {
    this.goal = goal;
    this.goalTokens = this.tokenize(goal);
    this.goalKeywords = this.extractKeywords(goal);
    this.lowSimilarityStreak = 0;
    this.checkCount = 0;
  }

  /** Check if the latest output has drifted from the goal.
   *  Returns a DriftCheck with similarity score and whether to auto-pause. */
  check(output: string): DriftCheck {
    this.checkCount++;

    // Only check every N outputs
    if (this.checkCount % this.config.checkInterval !== 0) {
      return {
        drifted: false,
        similarity: 1.0,
        streak: 0,
        shouldPause: false,
        summary: 'Skipped (not a check interval)',
        missingTerms: [],
      };
    }

    const similarity = this.computeSimilarity(output);
    const missingTerms = [...this.goalKeywords].filter(kw => !output.toLowerCase().includes(kw));

    if (similarity < this.config.driftThreshold) {
      this.lowSimilarityStreak++;
    } else {
      this.lowSimilarityStreak = 0;
    }

    const drifted = this.lowSimilarityStreak >= this.config.consecutiveThreshold;
    const shouldPause = this.lowSimilarityStreak >= this.config.consecutiveThreshold;

    let summary: string;
    if (drifted) {
      summary = `DRIFT DETECTED: similarity ${(similarity * 100).toFixed(0)}% for ${this.lowSimilarityStreak} consecutive checks. Missing terms: [${missingTerms.slice(0, 8).join(', ')}]. Auto-pause recommended.`;
    } else if (this.lowSimilarityStreak > 0) {
      summary = `Warning: similarity ${(similarity * 100).toFixed(0)}% (below threshold, streak: ${this.lowSimilarityStreak}/${this.config.consecutiveThreshold})`;
    } else {
      summary = `OK: similarity ${(similarity * 100).toFixed(0)}%`;
    }

    return {
      drifted,
      similarity,
      streak: this.lowSimilarityStreak,
      shouldPause,
      summary,
      missingTerms,
    };
  }

  /** Reset the drift state (e.g., after human intervention). */
  reset(): void {
    this.lowSimilarityStreak = 0;
    this.checkCount = 0;
  }

  /** Update the goal (e.g., sub-task refinement). */
  updateGoal(newGoal: string): void {
    const updated = this.goal + ' ' + newGoal;
    this.setGoal(updated);
  }

  /** Get the current drift state for status display. */
  getState(): { goal: string; streak: number; checkCount: number } {
    return {
      goal: this.goal.slice(0, 100),
      streak: this.lowSimilarityStreak,
      checkCount: this.checkCount,
    };
  }

  // ── Private ──────────────────────────────────────────────────

  /** Compute token overlap similarity between goal and output. */
  private computeSimilarity(output: string): number {
    if (!this.goal || !output) return 0;

    const outputTokens = this.tokenize(output);

    // Jaccard similarity: |intersection| / |union|
    const intersection = new Set([...this.goalTokens].filter(t => outputTokens.has(t)));
    const union = new Set([...this.goalTokens, ...outputTokens]);

    if (union.size === 0) return 0;

    // Weighted: keyword overlap counts double
    const keywordOverlap = new Set([...this.goalKeywords].filter(kw => output.toLowerCase().includes(kw)));

    const jaccard = intersection.size / union.size;
    const keywordScore = this.goalKeywords.size > 0
      ? keywordOverlap.size / this.goalKeywords.size
      : 0;

    // 60% Jaccard + 40% keyword match
    return jaccard * 0.6 + keywordScore * 0.4;
  }

  /** Simple word tokenization (no external deps). */
  private tokenize(text: string): Set<string> {
    const tokens = text
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter(t => t.length > 2);
    return new Set(tokens);
  }

  /** Extract key content-carrying words (longer words, filtered stopwords). */
  private extractKeywords(text: string): Set<string> {
    const STOP_WORDS = new Set([
      'the', 'and', 'for', 'are', 'but', 'not', 'you', 'all', 'can', 'had',
      'her', 'was', 'one', 'our', 'out', 'has', 'have', 'that', 'this', 'with',
      'from', 'they', 'will', 'been', 'when', 'made', 'more', 'what', 'than',
      'into', 'just', 'like', 'over', 'very', 'your', 'also', 'each', 'some',
      'such', 'only', 'other', 'then', 'them', 'which', 'their', 'about',
      'being', 'there', 'these', 'those', 'would', 'could', 'should', 'after',
    ]);

    return new Set(
      text
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, ' ')
        .split(/\s+/)
        .filter(t => t.length > 3 && !STOP_WORDS.has(t)),
    );
  }
}
