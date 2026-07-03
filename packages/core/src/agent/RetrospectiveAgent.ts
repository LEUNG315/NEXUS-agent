// RetrospectiveAgent — post-task root cause analysis, lesson extraction to L3 experience
// Phase 10.4: Runs after each task completes. Analyzes errors, stderr, and outcomes
// to extract actionable lessons for the ExperienceMemory (L3).

export interface RetrospectiveInput {
  /** The original task description or goal. */
  task: string;
  /** What the agent intended to do (planned actions). */
  intent: string;
  /** What actually happened (observed outcome). */
  outcome: 'success' | 'partial' | 'failure';
  /** Any errors or stderr output encountered. */
  errors: string[];
  /** Tools called and their results. */
  toolCalls: Array<{ name: string; success: boolean; output?: string; error?: string }>;
  /** Files modified (if any). */
  filesChanged: string[];
  /** Duration in ms. */
  durationMs: number;
  /** Session ID for traceability. */
  sessionId?: string;
}

export interface RetrospectiveLesson {
  /** The condition that triggered the issue. */
  condition: string;
  /** The action that led to the outcome. */
  action: string;
  /** The observed result. */
  result: 'success' | 'failure' | 'partial';
  /** The extracted root cause. */
  rootCause: string;
  /** Actionable lesson for future tasks. */
  lesson: string;
  /** Confidence in this lesson (0–1). */
  confidence: number;
  /** Tags for retrieval. */
  tags: string[];
  /** When this lesson was generated. */
  createdAt: number;
}

export class RetrospectiveAgent {
  /** Analyze a completed task and extract lessons. */
  analyze(input: RetrospectiveInput): RetrospectiveLesson[] {
    const lessons: RetrospectiveLesson[] = [];

    // 1. Error pattern analysis
    if (input.errors.length > 0) {
      for (const err of input.errors) {
        const lesson = this.analyzeError(err, input);
        if (lesson) lessons.push(lesson);
      }
    }

    // 2. Tool failure analysis
    const failedTools = input.toolCalls.filter(t => !t.success);
    if (failedTools.length > 0) {
      const lesson = this.analyzeToolFailures(failedTools, input);
      if (lesson) lessons.push(lesson);
    }

    // 3. Outcome pattern analysis
    if (input.outcome === 'failure') {
      lessons.push({
        condition: `Task: ${input.task.slice(0, 100)}`,
        action: input.intent.slice(0, 200),
        result: 'failure',
        rootCause: this.inferRootCause(input),
        lesson: this.generateLesson(input),
        confidence: 0.7,
        tags: this.generateTags(input),
        createdAt: Date.now(),
      });
    }

    // 4. Partial success — what went right and what didn't
    if (input.outcome === 'partial') {
      lessons.push({
        condition: `Task partially succeeded: ${input.task.slice(0, 100)}`,
        action: input.intent.slice(0, 200),
        result: 'partial',
        rootCause: `Partial completion: ${input.errors.length > 0 ? input.errors[0].slice(0, 200) : 'Unknown cause'}`,
        lesson: `Task was partially successful. ${failedTools.length > 0 ? `${failedTools.length} tool(s) failed. Retry with adjusted parameters.` : 'Some steps did not complete.'}`,
        confidence: 0.5,
        tags: [...this.generateTags(input), 'partial-success'],
        createdAt: Date.now(),
      });
    }

    return lessons;
  }

  /** Analyze a single error and extract a lesson. */
  private analyzeError(error: string, input: RetrospectiveInput): RetrospectiveLesson | null {
    const errLower = error.toLowerCase();

    // Pattern: compilation/type errors
    if (errLower.includes('tserror') || errLower.includes('type ') || errLower.includes('cannot find')) {
      return {
        condition: 'TypeScript compilation error occurred',
        action: `Attempted to modify: ${input.filesChanged.join(', ') || 'unknown files'}`,
        result: 'failure',
        rootCause: `Type error: ${error.slice(0, 200)}`,
        lesson: 'Verify type signatures after code changes. Run tsc --noEmit before considering the task complete.',
        confidence: 0.9,
        tags: ['typescript', 'compilation', 'type-error'],
        createdAt: Date.now(),
      };
    }

    // Pattern: permission/access errors
    if (errLower.includes('permission denied') || errLower.includes('eacces') || errLower.includes('access')) {
      return {
        condition: 'File permission or access error',
        action: input.intent.slice(0, 200),
        result: 'failure',
        rootCause: `Access error: ${error.slice(0, 200)}`,
        lesson: 'Check file permissions and ownership before attempting file operations. Consider sandbox constraints.',
        confidence: 0.85,
        tags: ['permissions', 'access', 'filesystem'],
        createdAt: Date.now(),
      };
    }

    // Pattern: network errors
    if (errLower.includes('network') || errLower.includes('fetch') || errLower.includes('timeout') || errLower.includes('econnrefused')) {
      return {
        condition: 'Network connectivity issue',
        action: input.intent.slice(0, 200),
        result: 'failure',
        rootCause: `Network error: ${error.slice(0, 200)}`,
        lesson: 'Network-dependent operations should include retry logic. Consider offline-first approach where possible.',
        confidence: 0.8,
        tags: ['network', 'connectivity', 'retry'],
        createdAt: Date.now(),
      };
    }

    // Pattern: test failures
    if (errLower.includes('test') && (errLower.includes('fail') || errLower.includes('assert'))) {
      return {
        condition: 'Test assertion failure',
        action: input.intent.slice(0, 200),
        result: 'failure',
        rootCause: `Test failure: ${error.slice(0, 200)}`,
        lesson: 'Run existing tests BEFORE and AFTER changes. A test failure after a change indicates the change broke expected behavior.',
        confidence: 0.9,
        tags: ['testing', 'regression', 'assertions'],
        createdAt: Date.now(),
      };
    }

    return null;
  }

  /** Analyze patterns across multiple tool failures. */
  private analyzeToolFailures(failedTools: Array<{ name: string; error?: string }>, input: RetrospectiveInput): RetrospectiveLesson | null {
    const toolNames = failedTools.map(t => t.name);
    const uniqueTools = new Set(toolNames);

    // Same tool failing repeatedly
    if (uniqueTools.size === 1 && failedTools.length >= 2) {
      const toolName = [...uniqueTools][0];
      return {
        condition: `Tool "${toolName}" failed ${failedTools.length} times`,
        action: `Repeatedly called ${toolName} with different arguments`,
        result: 'failure',
        rootCause: `Tool "${toolName}" is not suitable for this task or was called with incompatible arguments`,
        lesson: `When "${toolName}" fails twice, stop and diagnose. Don't retry the same approach. Consider alternative tools or a different strategy.`,
        confidence: 0.75,
        tags: ['tool-failure', toolName, 'retry-pattern'],
        createdAt: Date.now(),
      };
    }

    // Diverse tool failures → environment or permission issue
    if (uniqueTools.size >= 3) {
      return {
        condition: `${uniqueTools.size} different tools failed`,
        action: input.intent.slice(0, 200),
        result: 'failure',
        rootCause: 'Multiple diverse tools failed — likely an environment, permission, or configuration issue, not individual tool bugs.',
        lesson: 'When many different tools fail, check: (1) working directory, (2) file permissions, (3) sandbox configuration, (4) API key validity.',
        confidence: 0.7,
        tags: ['environment', 'permissions', 'multi-tool-failure'],
        createdAt: Date.now(),
      };
    }

    return null;
  }

  /** Infer the most likely root cause from available evidence. */
  private inferRootCause(input: RetrospectiveInput): string {
    if (input.errors.length > 0) {
      return input.errors[0].slice(0, 300);
    }
    const failedTools = input.toolCalls.filter(t => !t.success);
    if (failedTools.length > 0) {
      return `${failedTools.length} tool(s) failed: ${failedTools.map(t => t.name).join(', ')}`;
    }
    if (input.outcome === 'failure' && input.filesChanged.length === 0) {
      return 'Task failed with no file changes — likely analysis or planning failure, not implementation error';
    }
    return 'Root cause unclear — insufficient diagnostic data collected';
  }

  /** Generate an actionable lesson from task context. */
  private generateLesson(input: RetrospectiveInput): string {
    const parts: string[] = [];

    if (input.errors.length > 0) {
      parts.push(`Errors encountered: ${input.errors.length}`);
    }
    if (input.toolCalls.filter(t => !t.success).length > 0) {
      parts.push(`${input.toolCalls.filter(t => !t.success).length} tool failures`);
    }
    if (input.filesChanged.length > 0) {
      parts.push(`Files changed: ${input.filesChanged.join(', ')}`);
    }

    const detail = parts.length > 0 ? parts.join('; ') : 'No specific diagnostic data';
    return `Task "${input.task.slice(0, 100)}" failed. ${detail}. Before retrying: verify the approach, check permissions, and run existing tests first.`;
  }

  /** Generate searchable tags for this lesson. */
  private generateTags(input: RetrospectiveInput): string[] {
    const tags: string[] = [input.outcome];
    for (const tool of input.toolCalls) {
      if (!tags.includes(tool.name)) tags.push(tool.name);
    }
    for (const err of input.errors) {
      if (err.toLowerCase().includes('type') || err.toLowerCase().includes('ts')) tags.push('typescript');
      if (err.toLowerCase().includes('test')) tags.push('testing');
      if (err.toLowerCase().includes('permission')) tags.push('permissions');
    }
    return tags.slice(0, 8);
  }
}
