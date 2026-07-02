// MemoryExtractor — zero-API-call extraction of facts, decisions, and patterns
// from assistant responses and tool results. Feeds MemoryEngine for auto-memory.
import type { MemoryEntry, MemoryCategory } from '@nexus-ai/shared';

export interface ExtractionResult {
  entries: Array<{
    content: string;
    category: MemoryCategory;
    importance: number;
    scope: 'session' | 'cross-session';
  }>;
}

const DECISION_KEYWORDS = /\b(I(?:'ve| have)? (?:decided|chosen|opted|resolved|determined)|the (?:fix|solution|approach|answer) is|we should|the right (?:call|approach|move) is|it('s| is) better to|I('ll| will) (?:use|go with|implement|refactor|rewrite|replace)|changed to|switched to|converted to|migrated from|confirmed|resolved|should be|recommend|prefer)\b/i;

const USER_PREFERENCE_RE = /\b(?:I prefer|I like|I use|I always|I never|my preference|I'd rather|I would rather|I tend to|I favor|my workflow|my setup)\b/i;

const BUG_RE = /\b(?:bug|regression|race condition|deadlock|memory leak|use-after-free|null pointer|undefined is not|TypeError|ReferenceError|Segfault|segfault|stack overflow|infinite loop|corrupt|broken|doesn't work|not working|fails with|incorrectly)\b/i;

const INSIGHT_RE = /\b(?:I (?:realized|noticed|discovered|observed|found that)|the (?:pattern|insight|key insight|underlying issue|root cause) (?:is|was)|interestingly|surprisingly|it turns out that|what('s| is) happening (?:is|here)|the reason (?:this|it) (?:works|fails|behaves))\b/i;

const ERROR_RE = /\b(?:error:|failed to|failure:|crash|stack trace|segmentation fault|panic:|uncaught |unhandled rejection|ECONNREFUSED|ETIMEDOUT|ENOENT|EACCES|EPERM)\b/i;

const FILE_PATH_RE = /(?:^|\s)((?:\/[^\s"'`\]]+|[\w.-]+\/[\w.\/-]+\.(?:ts|tsx|js|jsx|py|rs|go|java|rb|json|md|yaml|yml|toml|css|html|sql|c|h|cpp|hpp)))/g;

export class MemoryExtractor {
  /**
   * Extract memory entries from an assistant response and associated tool results.
   * Pure regex-based extraction — zero API calls.
   */
  extract(
    assistantContent: string,
    toolResults?: Array<{ toolName: string; output: string; error?: string }>,
    sessionId?: string,
  ): ExtractionResult {
    const entries: ExtractionResult['entries'] = [];

    // 1. Extract decisions from assistant text
    const sentences = assistantContent.match(/[^.!?\n]+[.!?]?/g) ?? [];
    for (const s of sentences) {
      const trimmed = s.trim();
      if (trimmed.length < 15) continue;

      if (DECISION_KEYWORDS.test(trimmed)) {
        entries.push({
          content: trimmed.slice(0, 300),
          category: 'decision',
          importance: 0.8,
          scope: 'cross-session',
        });
      }

      if (USER_PREFERENCE_RE.test(trimmed)) {
        entries.push({
          content: trimmed.slice(0, 300),
          category: 'preference',
          importance: 0.9,
          scope: 'cross-session',
        });
      }
    }

    // 2. Extract file changes from tool results
    if (toolResults) {
      const changedFiles = new Set<string>();
      for (const tr of toolResults) {
        if (tr.error) continue;
        const matches = tr.output.match(FILE_PATH_RE);
        if (matches) {
          for (const m of matches) {
            const cleaned = m.trim().replace(/^['"]|['"](?::\d+)?$/g, '');
            if (cleaned.length > 3 && cleaned.includes('/')) {
              changedFiles.add(cleaned);
            }
          }
        }
      }

      if (changedFiles.size > 0) {
        entries.push({
          content: `Modified: ${[...changedFiles].slice(0, 10).join(', ')}`,
          category: 'fact',
          importance: 0.6,
          scope: 'session',
        });
      }

      // 3. Extract tool action summaries
      const toolActions = new Set<string>();
      for (const tr of toolResults) {
        if (tr.toolName === 'Write' || tr.toolName === 'write') {
          const pathMatch = tr.output.match(/[^\s"'\]]+\.(?:ts|tsx|js|jsx|py|rs|go)/);
          if (pathMatch) toolActions.add(`Wrote ${pathMatch[0]}`);
        } else if (tr.toolName === 'Edit' || tr.toolName === 'edit') {
          const pathMatch = tr.output.match(/[^\s"'\]]+\.(?:ts|tsx|js|jsx|py|rs|go)/);
          if (pathMatch) toolActions.add(`Edited ${pathMatch[0]}`);
        } else if (tr.toolName === 'Bash' || tr.toolName === 'bash') {
          toolActions.add(`Ran: ${tr.output.slice(0, 80).replace(/\n/g, ' ')}`);
        }
      }

      if (toolActions.size > 0) {
        entries.push({
          content: [...toolActions].slice(0, 5).join('; '),
          category: 'fact',
          importance: 0.5,
          scope: 'session',
        });
      }
    }

    // 4. Extract bug patterns
    if (BUG_RE.test(assistantContent)) {
      const bugLines: string[] = [];
      for (const s of sentences) {
        if (BUG_RE.test(s.trim())) {
          bugLines.push(s.trim().slice(0, 250));
        }
      }
      if (bugLines.length > 0) {
        entries.push({
          content: `Bug context: ${bugLines.slice(0, 3).join(' | ')}`,
          category: 'bug',
          importance: 0.7,
          scope: 'cross-session',
        });
      }
    }

    // 5. Extract insights (derived patterns, architectural observations)
    for (const s of sentences) {
      const trimmed = s.trim();
      if (trimmed.length < 20) continue;
      if (INSIGHT_RE.test(trimmed)) {
        entries.push({
          content: trimmed.slice(0, 300),
          category: 'insight',
          importance: 0.75,
          scope: 'cross-session',
        });
      }
    }

    // 6. Extract error patterns (logged failures for future prevention)
    if (ERROR_RE.test(assistantContent)) {
      const errorLines: string[] = [];
      for (const s of sentences) {
        if (ERROR_RE.test(s.trim())) {
          errorLines.push(s.trim().slice(0, 250));
        }
      }
      if (errorLines.length > 0) {
        entries.push({
          content: `Error context: ${errorLines.slice(0, 3).join(' | ')}`,
          category: 'error',
          importance: 0.7,
          scope: 'cross-session',
        });
      }
    }

    return { entries };
  }

  /** Extract user preference / fact from a user message. */
  extractFromUser(message: string): ExtractionResult {
    const entries: ExtractionResult['entries'] = [];
    const sentences = message.match(/[^.!?\n]+[.!?]?/g) ?? [];

    for (const s of sentences) {
      const trimmed = s.trim();
      if (trimmed.length < 10) continue;

      if (USER_PREFERENCE_RE.test(trimmed)) {
        entries.push({
          content: trimmed.slice(0, 300),
          category: 'preference',
          importance: 0.9,
          scope: 'cross-session',
        });
      }
    }

    return { entries };
  }
}
