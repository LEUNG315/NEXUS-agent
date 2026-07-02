// HookMatcher — parses Claude Code-style permission rule syntax
// Examples: "Bash", "Edit|Write", "Bash(npm *)", "Read(./src/**)", "!Bash(git:*)"

import type { HookMatcherPattern } from './HookTypes.js';

export class HookMatcher {
  /**
   * Parse a matcher string into structured patterns.
   * "Bash" → [{ pattern: "Bash", negate: false }]
   * "Edit|Write" → [{ pattern: "Edit", negate: false }, { pattern: "Write", negate: false }]
   * "!Bash(rm *)" → [{ pattern: "Bash(rm *)", negate: true }]
   */
  parse(matcherStr: string): HookMatcherPattern[] {
    const patterns: HookMatcherPattern[] = [];
    const parts = matcherStr.split('|');

    for (let part of parts) {
      part = part.trim();
      if (!part) continue;

      let negate = false;
      if (part.startsWith('!')) {
        negate = true;
        part = part.slice(1);
      }

      patterns.push({ pattern: part, negate });
    }

    return patterns;
  }

  /**
   * Check if a tool call matches any of the parsed patterns.
   * Returns true if the tool should trigger the hook.
   */
  matches(toolName: string, toolArgs: Record<string, unknown> | undefined, matcherStr: string): boolean {
    const patterns = this.parse(matcherStr);
    if (patterns.length === 0) return true; // empty matcher matches everything

    let matched = false;

    for (const { pattern, negate } of patterns) {
      const doesMatch = this.matchSingle(toolName, toolArgs, pattern);

      if (negate && doesMatch) return false; // negated match → skip
      if (!negate && doesMatch) matched = true;
    }

    return matched;
  }

  /**
   * Match a single pattern against a tool call.
   *
   * Patterns:
   * - "Bash" — matches tool name exactly
   * - "Bash(*)" — matches tool name with any args
   * - "Bash(npm *)" — matches tool name with glob pattern in args
   * - "Bash(npm run *)" — more specific arg matching
   * - "Read(./src/**)" — matches Read tool with file path glob
   */
  private matchSingle(toolName: string, toolArgs: Record<string, unknown> | undefined, pattern: string): boolean {
    // Check if pattern has argument matching: ToolName(args_pattern)
    const argMatch = pattern.match(/^(\w+)\((.+)\)$/);
    if (argMatch) {
      const patternToolName = argMatch[1];
      const argPattern = argMatch[2];

      if (patternToolName !== toolName) return false;
      if (!toolArgs) return false;

      // Match arg pattern against tool arguments
      return this.matchArgs(argPattern, toolArgs);
    }

    // Simple tool name match: support glob wildcards
    return this.globMatch(pattern, toolName);
  }

  /**
   * Match argument patterns against tool arguments.
   * Scans all string values in toolArgs for the glob pattern.
   */
  private matchArgs(argPattern: string, toolArgs: Record<string, unknown>): boolean {
    for (const value of Object.values(toolArgs)) {
      if (typeof value === 'string') {
        // For command strings like "npm run build", match against the full command
        if (this.globMatch(argPattern, value)) return true;
      }
    }
    return false;
  }

  /**
   * Simple glob matching: * matches any sequence, ? matches single char.
   */
  globMatch(pattern: string, str: string): boolean {
    // Convert glob to regex
    let regexStr = '^';
    for (let i = 0; i < pattern.length; i++) {
      const ch = pattern[i];
      switch (ch) {
        case '*':
          // ** matches across path separators
          if (pattern[i + 1] === '*') {
            regexStr += '.*';
            i++; // skip second *
          } else {
            regexStr += '[^/]*';
          }
          break;
        case '?':
          regexStr += '.';
          break;
        case '.':
        case '+':
        case '^':
        case '$':
        case '{':
        case '}':
        case '(':
        case ')':
        case '|':
        case '[':
        case ']':
        case '\\':
          regexStr += '\\' + ch;
          break;
        default:
          regexStr += ch;
      }
    }
    regexStr += '$';
    try {
      return new RegExp(regexStr).test(str);
    } catch {
      return false;
    }
  }

  /**
   * Check if a hook definition's matcher applies to the given context.
   */
  hookApplies(hookMatcher: string | undefined, context: { toolName?: string; toolArgs?: Record<string, unknown> }): boolean {
    if (!hookMatcher) return true; // no matcher = always applies
    return this.matches(context.toolName ?? '', context.toolArgs, hookMatcher);
  }
}
