// KnowledgeLoop — closed-loop: task completion → retrospective → experience → lesson
// Phase 12.3: Wires RetrospectiveAgent → ExperienceCollector → LessonGenerator
// into an automated knowledge accumulation pipeline.

import type { ExperienceCollector, ExperienceEntry, ExperienceAction } from '../evolution/ExperienceCollector.js';
import { ExperienceCollector as EC } from '../evolution/ExperienceCollector.js';
import { LessonGenerator, type Lesson, type DistillationResult } from '../evolution/LessonGenerator.js';
import { RetrospectiveAgent, type RetrospectiveInput, type RetrospectiveLesson } from '../agent/RetrospectiveAgent.js';

export interface KnowledgeLoopInput {
  /** The original task description. */
  task: string;
  /** What was attempted. */
  intent: string;
  /** Final outcome. */
  outcome: 'success' | 'partial' | 'failure';
  /** Any errors encountered. */
  errors: string[];
  /** Tools called and their results. */
  toolCalls: Array<{ name: string; success: boolean; output?: string; error?: string }>;
  /** Files modified. */
  filesChanged: string[];
  /** Task duration in ms. */
  durationMs: number;
  /** Model used. */
  modelId?: string;
  /** Session ID. */
  sessionId?: string;
  /** Task tags for retrieval. */
  tags?: string[];
}

export interface KnowledgeLoopResult {
  /** The experience entry created. */
  experience: ExperienceEntry | null;
  /** Lessons extracted from the retrospective analysis. */
  retrospectiveLessons: RetrospectiveLesson[];
  /** New lessons generated from distillation (only when enough experiences accumulate). */
  distilledLessons: Lesson[];
  /** Whether distillation was triggered. */
  distillationTriggered: boolean;
  summary: string;
}

export class KnowledgeLoop {
  private collector: ExperienceCollector;
  private retrospective: RetrospectiveAgent;
  private lessonGen: LessonGenerator;
  private taskCount = 0;
  /** How many experiences before triggering distillation. */
  private distillInterval: number;

  constructor(opts?: {
    collector?: ExperienceCollector;
    distillInterval?: number;
  }) {
    this.collector = opts?.collector ?? new EC();
    this.retrospective = new RetrospectiveAgent();
    this.lessonGen = new LessonGenerator({ minClusterSize: 3, similarityThreshold: 0.3 });
    this.distillInterval = opts?.distillInterval ?? 10;
  }

  /** Process a completed task: collect experience → retrospective → maybe distill. */
  process(input: KnowledgeLoopInput): KnowledgeLoopResult {
    // 1. Convert tool calls to experience actions
    const actions: ExperienceAction[] = input.toolCalls.map(tc => ({
      type: 'tool_call' as const,
      name: tc.name,
      description: tc.output?.slice(0, 200) ?? tc.error ?? 'No output',
      successful: tc.success,
      context: tc.error,
    }));

    // 2. Record experience
    const experience = this.collector.record({
      task: input.task,
      actions,
      outcome: input.outcome,
      rootCause: input.errors.length > 0 ? input.errors[0] : undefined,
      lessons: [],
      tags: input.tags ?? [],
      modelId: input.modelId,
      sessionId: input.sessionId,
      durationMs: input.durationMs,
    });

    // 3. Run retrospective analysis
    const retroInput: RetrospectiveInput = {
      task: input.task,
      intent: input.intent,
      outcome: input.outcome,
      errors: input.errors,
      toolCalls: input.toolCalls,
      filesChanged: input.filesChanged,
      durationMs: input.durationMs,
      sessionId: input.sessionId,
    };
    const retrospectiveLessons = this.retrospective.analyze(retroInput);

    // Write lessons back to the experience entry
    if (retrospectiveLessons.length > 0) {
      experience.lessons = retrospectiveLessons.map(l => l.lesson);
      // Re-save (the collector's record method already saved, we need to update)
      try {
        const { writeFileSync } = require('node:fs');
        const { join, resolve } = require('node:path');
        const dir = resolve(process.cwd(), '.nexus', 'experience');
        writeFileSync(join(dir, `${experience.id}.json`), JSON.stringify(experience, null, 2) + '\n', 'utf-8');
      } catch { /* non-critical */ }
    }

    // 4. Periodic distillation
    this.taskCount++;
    let distilledLessons: Lesson[] = [];
    let distillationTriggered = false;

    if (this.taskCount % this.distillInterval === 0) {
      const result = this.lessonGen.distill(this.collector);
      distilledLessons = result.lessons;
      distillationTriggered = true;
    }

    const summaryParts: string[] = [];
    summaryParts.push(`Experience recorded: ${experience.id.slice(0, 8)}`);
    if (retrospectiveLessons.length > 0) {
      summaryParts.push(`${retrospectiveLessons.length} retrospective lesson(s) extracted`);
    }
    if (distillationTriggered) {
      summaryParts.push(`Distillation run after ${this.taskCount} tasks — ${distilledLessons.length} new lesson(s) from ${this.lessonGen.lessonCount} total`);
    }

    return {
      experience,
      retrospectiveLessons,
      distilledLessons,
      distillationTriggered,
      summary: summaryParts.join('; '),
    };
  }

  /** Manually trigger distillation. */
  distill(): DistillationResult {
    return this.lessonGen.distill(this.collector);
  }

  /** Get all accumulated lessons. */
  getLessons(): Lesson[] {
    return this.lessonGen.getLessons();
  }

  /** Get experience stats. */
  getStats() {
    return this.collector.getStats();
  }

  get experienceCount(): number { return this.collector.count; }
  get lessonCount(): number { return this.lessonGen.lessonCount; }
  get taskNum(): number { return this.taskCount; }
}
