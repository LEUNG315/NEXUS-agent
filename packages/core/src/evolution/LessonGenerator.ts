// LessonGenerator — cluster similar experiences and distill causal rules into lessons
// Phase 11.2: Periodic distillation of L3 experience into actionable lessons.
// Uses similarity clustering + causal pattern extraction.

import type { ExperienceEntry } from './ExperienceCollector.js';
import type { ExperienceCollector } from './ExperienceCollector.js';

export interface Lesson {
  id: string;
  /** The condition under which this lesson applies. */
  condition: string;
  /** The recommended action or approach. */
  recommendation: string;
  /** The expected outcome when applying this lesson. */
  expectedOutcome: string;
  /** Supporting evidence: IDs of experiences this lesson was derived from. */
  evidence: string[];
  /** Confidence in this lesson (0–1). */
  confidence: number;
  /** When this lesson was generated. */
  createdAt: string;
  /** Whether a human has confirmed this lesson. */
  confirmed: boolean;
  /** Tags for retrieval. */
  tags: string[];
  /** How many experiences support this lesson. */
  supportCount: number;
}

export interface DistillationResult {
  lessons: Lesson[];
  clustersFound: number;
  totalExperiencesAnalyzed: number;
  durationMs: number;
}

export class LessonGenerator {
  private lessons: Lesson[] = [];
  private similarityThreshold: number;
  private minClusterSize: number;

  constructor(opts?: { similarityThreshold?: number; minClusterSize?: number }) {
    this.similarityThreshold = opts?.similarityThreshold ?? 0.3;
    this.minClusterSize = opts?.minClusterSize ?? 3;
  }

  /** Run distillation on the experience collector's stored entries. */
  distill(collector: ExperienceCollector): DistillationResult {
    const start = Date.now();

    // Get all failure and partial-success experiences (these have the most to teach)
    const failures = collector.query({ outcome: 'failure' });
    const partials = collector.query({ outcome: 'partial' });
    const all = [...failures, ...partials];

    if (all.length < this.minClusterSize) {
      return {
        lessons: [],
        clustersFound: 0,
        totalExperiencesAnalyzed: all.length,
        durationMs: Date.now() - start,
      };
    }

    // Cluster by tag similarity
    const clusters = this.clusterByTags(all);
    const newLessons: Lesson[] = [];

    for (const cluster of clusters) {
      if (cluster.length < this.minClusterSize) continue;

      const lesson = this.distillCluster(cluster);
      if (lesson && lesson.confidence >= 0.3) {
        // Check for duplicates
        if (!this.lessons.some(l => this.lessonOverlap(l, lesson))) {
          newLessons.push(lesson);
          this.lessons.push(lesson);
        }
      }
    }

    return {
      lessons: newLessons,
      clustersFound: clusters.length,
      totalExperiencesAnalyzed: all.length,
      durationMs: Date.now() - start,
    };
  }

  /** Get all distilled lessons. */
  getLessons(): Lesson[] {
    return [...this.lessons];
  }

  /** Confirm a lesson (human validation). */
  confirmLesson(id: string): boolean {
    const lesson = this.lessons.find(l => l.id === id);
    if (!lesson) return false;
    lesson.confirmed = true;
    return true;
  }

  /** Delete a lesson. */
  deleteLesson(id: string): boolean {
    const idx = this.lessons.findIndex(l => l.id === id);
    if (idx < 0) return false;
    this.lessons.splice(idx, 1);
    return true;
  }

  /** Clear all lessons. */
  clear(): void {
    this.lessons = [];
  }

  get lessonCount(): number { return this.lessons.length; }
  get confirmedCount(): number { return this.lessons.filter(l => l.confirmed).length; }

  // ── Private ──────────────────────────────────────────────────

  private clusterByTags(entries: ExperienceEntry[]): ExperienceEntry[][] {
    const clusters: ExperienceEntry[][] = [];
    const assigned = new Set<string>();

    for (const entry of entries) {
      if (assigned.has(entry.id)) continue;

      const cluster: ExperienceEntry[] = [entry];
      assigned.add(entry.id);

      for (const other of entries) {
        if (assigned.has(other.id)) continue;
        const similarity = this.tagSimilarity(entry.tags, other.tags);
        if (similarity >= this.similarityThreshold) {
          cluster.push(other);
          assigned.add(other.id);
        }
      }

      clusters.push(cluster);
    }

    return clusters;
  }

  private tagSimilarity(tagsA: string[], tagsB: string[]): number {
    if (tagsA.length === 0 && tagsB.length === 0) return 0;
    const setA = new Set(tagsA);
    const setB = new Set(tagsB);
    const intersection = new Set([...setA].filter(t => setB.has(t)));
    const union = new Set([...setA, ...setB]);
    return union.size === 0 ? 0 : intersection.size / union.size;
  }

  private distillCluster(cluster: ExperienceEntry[]): Lesson | null {
    if (cluster.length === 0) return null;

    // Find the most common tags
    const tagFreq = new Map<string, number>();
    const allErrors: string[] = [];
    const allActions: string[] = [];

    for (const entry of cluster) {
      for (const tag of entry.tags) {
        tagFreq.set(tag, (tagFreq.get(tag) ?? 0) + 1);
      }
      if (entry.rootCause) allErrors.push(entry.rootCause);
      for (const action of entry.actions) {
        if (!action.successful) {
          allActions.push(`${action.name}: ${action.description}`);
        }
      }
      if (entry.lessons.length > 0) {
        allActions.push(...entry.lessons);
      }
    }

    // Top tags (appearing in >50% of cluster)
    const topTags = Array.from(tagFreq.entries())
      .filter(([, count]) => count > cluster.length / 2)
      .map(([tag]) => tag);

    if (topTags.length === 0) topTags.push(...cluster[0].tags.slice(0, 3));

    // Extract common condition
    const condition = this.synthesizeCondition(cluster, topTags);

    // Extract recommendation from root causes and failed actions
    const recommendation = this.synthesizeRecommendation(allErrors, allActions, cluster);

    // Evidence
    const evidence = cluster.map(e => e.id);

    // Confidence based on cluster size and consistency
    const outcomes = cluster.map(e => e.outcome);
    const consistentFailure = outcomes.every(o => o === outcomes[0]);
    const confidence = Math.min(
      (cluster.length / (this.minClusterSize * 2)) * (consistentFailure ? 1 : 0.6),
      0.95,
    );

    return {
      id: `lesson-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      condition,
      recommendation,
      expectedOutcome: this.synthesizeExpectedOutcome(recommendation),
      evidence,
      confidence: Math.round(confidence * 100) / 100,
      createdAt: new Date().toISOString(),
      confirmed: false,
      tags: topTags,
      supportCount: cluster.length,
    };
  }

  private synthesizeCondition(cluster: ExperienceEntry[], tags: string[]): string {
    const firstTask = cluster[0].task.slice(0, 100);
    return `When performing tasks related to [${tags.join(', ')}] (e.g., "${firstTask}")`;
  }

  private synthesizeRecommendation(errors: string[], actions: string[], cluster: ExperienceEntry[]): string {
    if (errors.length > 0) {
      // Most common error pattern
      const errorPatterns = this.groupSimilarStrings(errors);
      const topError = errorPatterns[0]?.slice(0, 200) ?? errors[0].slice(0, 200);
      return `Avoid: ${topError}. Before retrying, check: (1) environment setup, (2) tool availability, (3) correct working directory.`;
    }

    if (actions.length > 0) {
      const actionPatterns = this.groupSimilarStrings(actions);
      return `When encountering issues with [${actionPatterns.slice(0, 3).join(', ')}], verify the approach and check permissions before retrying.`;
    }

    // Fallback: outcome-based recommendation
    const failureCount = cluster.filter(e => e.outcome === 'failure').length;
    if (failureCount > cluster.length / 2) {
      return 'Review the task approach. Multiple similar tasks failed — consider a different strategy or seek additional context.';
    }

    return 'Tasks in this cluster showed inconsistent results. Verify preconditions before starting.';
  }

  private synthesizeExpectedOutcome(recommendation: string): string {
    if (recommendation.startsWith('Avoid:')) {
      return 'Task completes without the identified error pattern.';
    }
    return 'Task completes successfully with reduced error rate.';
  }

  private groupSimilarStrings(strings: string[]): string[] {
    // Simple frequency-based grouping
    const freq = new Map<string, number>();
    for (const s of strings) {
      const key = s.slice(0, 80).toLowerCase().trim();
      freq.set(key, (freq.get(key) ?? 0) + 1);
    }
    return Array.from(freq.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([key]) => key);
  }

  private lessonOverlap(a: Lesson, b: Lesson): boolean {
    const tagsA = new Set(a.tags);
    const tagsB = new Set(b.tags);
    const intersection = new Set([...tagsA].filter(t => tagsB.has(t)));
    return intersection.size >= Math.min(tagsA.size, tagsB.size) * 0.6;
  }
}
