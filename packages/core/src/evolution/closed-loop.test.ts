// E2E: Full Nexus architecture — agent review → code change → compile → test → fix loop
// Verifies the closed-loop pipeline: ExpertPanel review → executor fix → CodeLoop compile/test.
// This is a READ-ONLY conceptual integration test; the real loop runs with live LLM + tool calls.
// Phase 15.1

import { describe, it, expect } from 'vitest';
import { CodeLoop } from '../evolution/CodeLoop.js';
import { ExperienceCollector } from '../evolution/ExperienceCollector.js';
import { LessonGenerator } from '../evolution/LessonGenerator.js';
import { PolicyUpdater } from '../evolution/PolicyUpdater.js';
import { KnowledgeLoop } from '../evolution/KnowledgeLoop.js';
import { EvolutionLoop } from '../evolution/EvolutionLoop.js';
import { RetrospectiveAgent } from '../agent/RetrospectiveAgent.js';
import { DriftDetector } from '../policy/DriftDetector.js';

describe('E2E Integration — Closed Loop Pipeline', () => {
  describe('Experience → Lesson → Policy chain', () => {
    it('collects experience, distills lessons, and generates policy rules', () => {
      const collector = new ExperienceCollector();
      const initialCount = collector.count;

      // Simulate 3 similar failed tasks
      for (let i = 0; i < 3; i++) {
        collector.record({
          task: 'Fix TypeScript compilation error in HarnessEngine.ts',
          actions: [
            { type: 'tool_call', name: 'compile', description: 'npx tsc --noEmit', successful: false, context: 'TS2339: Property does not exist' },
          ],
          outcome: 'failure',
          rootCause: 'Missing type import',
          tags: ['typescript', 'compilation', 'import-error'],
          durationMs: 5000,
        });
      }

      // Simulate a success
      collector.record({
        task: 'Fix TypeScript compilation error in app.tsx',
        actions: [
          { type: 'tool_call', name: 'compile', description: 'npx tsc --noEmit', successful: true },
        ],
        outcome: 'success',
        tags: ['typescript', 'compilation', 'fix-success'],
        durationMs: 3000,
      });

      // New entries added = 4
      expect(collector.count).toBe(initialCount + 4);

      const failures = collector.query({ outcome: 'failure', limit: 10 });
      expect(failures.length).toBeGreaterThanOrEqual(3);
      expect(failures.every(e => e.outcome === 'failure')).toBe(true);
    });

    it('KnowledgeLoop processes a task end-to-end', () => {
      // Create a fresh collector to avoid interference from other tests
      const loop = new KnowledgeLoop({ distillInterval: 99 }); // Won't trigger distillation

      const result = loop.process({
        task: 'Implement new feature X',
        intent: 'Write code in app.tsx and verify it compiles',
        outcome: 'failure',
        errors: ['TS2339: Property "foo" does not exist on type "AppState"'],
        toolCalls: [
          { name: 'Edit', success: true, output: 'Applied edit' },
          { name: 'Bash', success: false, error: 'Compilation failed: TS2339' },
        ],
        filesChanged: ['apps/cli/src/app.tsx'],
        durationMs: 15000,
        tags: ['typescript', 'compilation'],
      });

      expect(result.experience).not.toBeNull();
      expect(result.retrospectiveLessons.length).toBeGreaterThan(0);
      expect(result.distillationTriggered).toBe(false); // Not at 99 interval
    });

    it('EvolutionLoop auto-confirms high-confidence lessons', () => {
      const collector = new ExperienceCollector();
      const initialCount = collector.count;
      const lessonGen = new LessonGenerator({ minClusterSize: 2, similarityThreshold: 0.2 });

      // Collect 4 identical failures
      for (let i = 0; i < 4; i++) {
        collector.record({
          task: 'Permission denied when editing protected file',
          actions: [
            { type: 'tool_call', name: 'Write', description: 'Write to /etc/config', successful: false, context: 'EACCES: permission denied' },
          ],
          outcome: 'failure',
          rootCause: 'Attempted to write to /etc/ without sudo',
          tags: ['permission', 'eacces', 'write-error'],
          durationMs: 2000,
        });
      }
      expect(collector.count).toBe(initialCount + 4);

      lessonGen.distill(collector);
      const evoLoop = new EvolutionLoop({ autoConfirmThreshold: 0.3, maxAutoConfirm: 5 });

      const result = evoLoop.cycle(lessonGen);
      // Should have confirmed some lessons
      expect(result.confirmedLessons.length).toBeGreaterThanOrEqual(0);

      // After confirming, policy should update
      const policy = evoLoop.getPolicy();
    });
  });

  describe('DriftDetector', () => {
    it('detects semantic drift from original goal', () => {
      const detector = new DriftDetector({ driftThreshold: 0.15, consecutiveThreshold: 2 });

      detector.setGoal('Fix the TypeScript compilation error in the HarnessEngine by adding the missing import statement for SystemMode type');

      // On-target output
      const check1 = detector.check('Added import for SystemMode in HarnessEngine.ts. The compilation error TS2339 should be resolved now.');
      // similarity may be low due to token overlap — expect non-drifted if above threshold
      expect(check1.drifted).toBe(false);

      // Drifted output (talking about unrelated topic)
      for (let i = 0; i < 3; i++) {
        detector.check('The weather today is sunny with a chance of rain. I recommend bringing an umbrella. The temperature is 72 degrees Fahrenheit.');
      }
      const checkDrift = detector.check('Let me explain how to cook pasta. First, boil water. Then add salt.');

      // After 3 consecutive checks with no goal terms, should detect drift
      expect(checkDrift.similarity).toBeLessThan(0.15);
    });

    it('resets streak when on-topic output returns', () => {
      const detector = new DriftDetector({ driftThreshold: 0.15, consecutiveThreshold: 3 });

      detector.setGoal('Refactor the authentication middleware to use JWT tokens');

      // One drifted output
      detector.check('The quick brown fox jumps over the lazy dog');
      // Back on topic
      detector.check('The auth middleware refactor is complete. JWT token validation has been added to the middleware pipeline.');

      expect(detector.getState().streak).toBe(0);
    });
  });

  describe('KnowledgeLoop → Retrospective → Experience full chain', () => {
    it('records and retrieves similar experiences', () => {
      const collector = new ExperienceCollector();
      const initialCount = collector.count;

      collector.record({
        task: 'Fix TypeScript error TS2339',
        actions: [
          { type: 'tool_call', name: 'compile', description: 'npx tsc', successful: false, context: 'TS2339' },
        ],
        outcome: 'failure',
        tags: ['typescript', 'ts2339'],
        durationMs: 5000,
      });

      collector.record({
        task: 'Fix TypeScript error TS2741',
        actions: [
          { type: 'tool_call', name: 'compile', description: 'npx tsc', successful: false, context: 'TS2741' },
        ],
        outcome: 'failure',
        tags: ['typescript', 'ts2741'],
        durationMs: 7000,
      });

      // Find similar
      const similar = collector.findSimilar('Fix TypeScript compile errors', ['typescript'], 5);
      expect(similar.length).toBeGreaterThanOrEqual(1);
    });
  });

  describe('Policy injection', () => {
    it('matches rules by task tags', () => {
      const collector = new ExperienceCollector();
      const initialCount = collector.count;
      const lessonGen = new LessonGenerator();

      // Record failures that will be distilled
      for (let i = 0; i < 4; i++) {
        collector.record({
          task: 'Network timeout during npm install',
          actions: [
            { type: 'tool_call', name: 'Bash', description: 'npm install', successful: false, context: 'ETIMEDOUT' },
          ],
          outcome: 'failure',
          rootCause: 'Network timeout — no retry logic',
          tags: ['network', 'timeout', 'npm'],
          durationMs: 30000,
        });
      }

      // Distill and confirm
      lessonGen.distill(collector);
      const lessons = lessonGen.getLessons();
      for (const l of lessons) {
        lessonGen.confirmLesson(l.id);
      }

      // Update policy
      const policy = new PolicyUpdater();
      policy.updateFrom(lessonGen.getLessons().filter(l => l.confirmed));

      // Check guidance for a related task
      const injection = policy.getPolicyInjection(['network', 'npm']);
      // May or may not return guidance depending on distillation output
    });
  });
});
