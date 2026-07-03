// PolicyUpdater — convert confirmed lessons to active_policy.yaml
// Phase 11.3: Lessons confirmed by human review are serialized into policy rules
// that influence the Planner's DAG construction and ModeSystem constraints.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import type { Lesson } from './LessonGenerator.js';

export interface PolicyRule {
  id: string;
  /** The condition pattern that triggers this rule. */
  when: string;
  /** The action to take when the condition matches. */
  then: string;
  /** Source lesson IDs that produced this rule. */
  source: string[];
  /** Whether this rule is currently active. */
  enabled: boolean;
  /** How many experiences support this rule. */
  evidenceCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface ActivePolicy {
  version: string;
  generatedAt: string;
  rules: PolicyRule[];
  /** Summary of the policy's coverage. */
  summary: {
    totalRules: number;
    enabledRules: number;
    sourceLessons: number;
    lastDistillation: string | null;
  };
}

export interface PolicyChange {
  type: 'added' | 'modified' | 'removed';
  ruleId: string;
  description: string;
  timestamp: string;
}

export class PolicyUpdater {
  private policy: ActivePolicy;
  private policyPath: string;
  private changeLog: PolicyChange[] = [];

  constructor(opts?: { policyPath?: string }) {
    this.policyPath = opts?.policyPath ?? resolve(process.cwd(), '.nexus', 'active_policy.json');
    this.policy = this.load();
  }

  /** Generate or update policy from a list of confirmed lessons. */
  updateFrom(lessons: Lesson[]): PolicyChange[] {
    const confirmed = lessons.filter(l => l.confirmed);
    if (confirmed.length === 0) return [];

    const changes: PolicyChange[] = [];
    const now = new Date().toISOString();

    for (const lesson of confirmed) {
      const existingRule = this.policy.rules.find(r =>
        r.source.some(s => lesson.evidence.includes(s))
      );

      if (existingRule) {
        // Update existing rule
        existingRule.evidenceCount = lesson.supportCount;
        existingRule.updatedAt = now;
        changes.push({
          type: 'modified',
          ruleId: existingRule.id,
          description: `Updated rule "${existingRule.when.slice(0, 80)}..." (evidence: ${lesson.supportCount})`,
          timestamp: now,
        });
      } else {
        // Create new rule
        const rule: PolicyRule = {
          id: `policy-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          when: lesson.condition,
          then: lesson.recommendation,
          source: [lesson.id],
          enabled: true,
          evidenceCount: lesson.supportCount,
          createdAt: now,
          updatedAt: now,
        };
        this.policy.rules.push(rule);
        changes.push({
          type: 'added',
          ruleId: rule.id,
          description: `New rule: ${rule.when.slice(0, 80)}... → ${rule.then.slice(0, 80)}...`,
          timestamp: now,
        });
      }
    }

    if (changes.length > 0) {
      this.policy.summary.totalRules = this.policy.rules.length;
      this.policy.summary.enabledRules = this.policy.rules.filter(r => r.enabled).length;
      this.policy.summary.sourceLessons = lessons.length;
      this.policy.summary.lastDistillation = now;
      this.policy.generatedAt = now;
      this.changeLog.push(...changes);
      this.save();
    }

    return changes;
  }

  /** Get policy rules that match a given task context. */
  matchRules(taskTags: string[]): PolicyRule[] {
    return this.policy.rules
      .filter(r => r.enabled)
      .filter(r => {
        const ruleTags = this.extractTags(r.when);
        return taskTags.some(t => ruleTags.includes(t));
      })
      .sort((a, b) => b.evidenceCount - a.evidenceCount);
  }

  /** Generate a prompt injection with relevant policy guidance for the Planner. */
  getPolicyInjection(taskTags: string[]): string | null {
    const matching = this.matchRules(taskTags);
    if (matching.length === 0) return null;

    const rules = matching.slice(0, 5).map(r =>
      `- WHEN ${r.when.slice(0, 150)}\n  THEN ${r.then.slice(0, 150)}`
    ).join('\n');

    return `<policy_guidance>\nBased on ${matching.length} past experiences, consider these lessons:\n${rules}\n</policy_guidance>`;
  }

  /** Toggle a rule's enabled state. */
  setRuleEnabled(ruleId: string, enabled: boolean): boolean {
    const rule = this.policy.rules.find(r => r.id === ruleId);
    if (!rule) return false;
    rule.enabled = enabled;
    rule.updatedAt = new Date().toISOString();
    this.policy.summary.enabledRules = this.policy.rules.filter(r => r.enabled).length;
    this.save();
    return true;
  }

  /** Delete a rule. */
  deleteRule(ruleId: string): boolean {
    const idx = this.policy.rules.findIndex(r => r.id === ruleId);
    if (idx < 0) return false;
    this.policy.rules.splice(idx, 1);
    this.policy.summary.totalRules = this.policy.rules.length;
    this.policy.summary.enabledRules = this.policy.rules.filter(r => r.enabled).length;
    this.changeLog.push({
      type: 'removed',
      ruleId,
      description: `Removed rule`,
      timestamp: new Date().toISOString(),
    });
    this.save();
    return true;
  }

  /** Get the current policy. */
  getPolicy(): ActivePolicy {
    return { ...this.policy, rules: [...this.policy.rules] };
  }

  /** Get all policy changes since startup. */
  getChangeLog(): PolicyChange[] {
    return [...this.changeLog];
  }

  // ── Persistence ──────────────────────────────────────────────

  private load(): ActivePolicy {
    try {
      if (existsSync(this.policyPath)) {
        const data = JSON.parse(readFileSync(this.policyPath, 'utf-8'));
        return {
          version: data.version ?? '1.0',
          generatedAt: data.generatedAt ?? new Date().toISOString(),
          rules: data.rules ?? [],
          summary: data.summary ?? { totalRules: 0, enabledRules: 0, sourceLessons: 0, lastDistillation: null },
        };
      }
    } catch { /* file doesn't exist or is corrupted */ }

    return {
      version: '1.0',
      generatedAt: new Date().toISOString(),
      rules: [],
      summary: { totalRules: 0, enabledRules: 0, sourceLessons: 0, lastDistillation: null },
    };
  }

  private save(): void {
    try {
      const dir = dirname(this.policyPath);
      if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
      writeFileSync(this.policyPath, JSON.stringify(this.policy, null, 2) + '\n', 'utf-8');
    } catch { /* non-critical */ }
  }

  private extractTags(text: string): string[] {
    // Extract bracketed tag groups: [tag1, tag2, ...]
    const match = text.match(/\[([^\]]+)\]/);
    if (match) {
      return match[1].split(',').map(t => t.trim().toLowerCase());
    }
    // Fallback: split on common separators
    return text.toLowerCase().split(/[,\s]+/).filter(t => t.length > 3);
  }
}
