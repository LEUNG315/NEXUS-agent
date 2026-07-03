// EvolutionLoop — closed-loop: lessons → policy → planner injection → better next task
// Phase 12.4: The outermost feedback loop. Confirmed lessons become policy rules,
// which are injected into the Planner's context for subsequent tasks.

import { PolicyUpdater, type PolicyRule, type PolicyChange } from '../evolution/PolicyUpdater.js';
import { LessonGenerator, type Lesson } from '../evolution/LessonGenerator.js';
import type { ExperienceCollector } from '../evolution/ExperienceCollector.js';

export interface EvolutionLoopConfig {
  /** Policy file path. */
  policyPath?: string;
  /** Minimum confidence for auto-confirm. Lessons above this are auto-confirmed. */
  autoConfirmThreshold?: number;
  /** Maximum auto-confirmed lessons per run. */
  maxAutoConfirm?: number;
}

export interface EvolutionLoopResult {
  /** Lessons confirmed this cycle. */
  confirmedLessons: Lesson[];
  /** Policy changes applied. */
  policyChanges: PolicyChange[];
  /** Policy rules now active. */
  activeRules: PolicyRule[];
  /** Summary text. */
  summary: string;
}

export class EvolutionLoop {
  private policy: PolicyUpdater;
  private autoConfirmThreshold: number;
  private maxAutoConfirm: number;

  constructor(config?: EvolutionLoopConfig) {
    this.policy = new PolicyUpdater({ policyPath: config?.policyPath });
    this.autoConfirmThreshold = config?.autoConfirmThreshold ?? 0.7;
    this.maxAutoConfirm = config?.maxAutoConfirm ?? 5;
  }

  /** Run one evolution cycle: review lessons → confirm high-confidence ones → update policy. */
  cycle(lessonGen: LessonGenerator): EvolutionLoopResult {
    const allLessons = lessonGen.getLessons();
    const unconfirmed = allLessons.filter(l => !l.confirmed);

    // 1. Auto-confirm high-confidence lessons
    const toConfirm = unconfirmed
      .filter(l => l.confidence >= this.autoConfirmThreshold)
      .sort((a, b) => b.confidence - a.confidence)
      .slice(0, this.maxAutoConfirm);

    for (const lesson of toConfirm) {
      lessonGen.confirmLesson(lesson.id);
    }

    // 2. Feed confirmed lessons into policy updater
    const confirmedLessons = lessonGen.getLessons().filter(l => l.confirmed);
    const policyChanges = this.policy.updateFrom(confirmedLessons);

    // 3. Get active rules
    const activePolicy = this.policy.getPolicy();
    const activeRules = activePolicy.rules.filter(r => r.enabled);

    const summary = [
      `${toConfirm.length} lesson(s) auto-confirmed (threshold ≥${Math.round(this.autoConfirmThreshold * 100)}%)`,
      `${policyChanges.length} policy change(s) applied`,
      `${activeRules.length} active policy rules`,
    ].join('; ');

    return {
      confirmedLessons: toConfirm,
      policyChanges,
      activeRules,
      summary,
    };
  }

  /** Get policy injection text for a new task.
   *  Call this before planning/executing a task. Returns null if no matching rules. */
  getGuidance(taskTags: string[]): string | null {
    return this.policy.getPolicyInjection(taskTags);
  }

  /** Manually confirm a lesson by ID. */
  confirmLesson(lessonGen: LessonGenerator, lessonId: string): boolean {
    const ok = lessonGen.confirmLesson(lessonId);
    if (ok) {
      // Immediately update policy
      const confirmed = lessonGen.getLessons().filter(l => l.confirmed && l.id === lessonId);
      this.policy.updateFrom(confirmed);
    }
    return ok;
  }

  /** Get the current policy state. */
  getPolicy() {
    return this.policy.getPolicy();
  }

  /** Get policy change history. */
  getChangeLog() {
    return this.policy.getChangeLog();
  }
}
