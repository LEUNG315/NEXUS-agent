// EvolutionDashboard — TUI panel for L3 experience stats, lessons, policy, and skill registry
// Phase 11.5: /evolution command displays the full evolution layer state.

import type { ExperienceStats } from './ExperienceCollector.js';
import type { Lesson } from './LessonGenerator.js';
import type { ActivePolicy, PolicyChange } from './PolicyUpdater.js';
import type { GeneratedTool } from './ToolGeneration.js';

export interface DashboardData {
  experience: ExperienceStats;
  lessons: Lesson[];
  policy: ActivePolicy;
  policyChanges: PolicyChange[];
  generatedTools: GeneratedTool[];
}

/** Format the evolution dashboard as ANSI-colored text for TUI display. */
export function formatDashboard(data: DashboardData): string {
  const lines: string[] = [];
  const C = { reset: '\x1b[0m', bold: '\x1b[1m', dim: '\x1b[2m', cyan: '\x1b[36m', green: '\x1b[32m', yellow: '\x1b[33m', red: '\x1b[31m', magenta: '\x1b[35m', white: '\x1b[37m' };

  lines.push(`${C.bold}${C.magenta}╔══════════════════════════════════════════════════════════╗${C.reset}`);
  lines.push(`${C.bold}${C.magenta}║${C.reset} ${C.bold}Evolution Dashboard${C.reset} — Experience → Lesson → Policy → Tools ${C.magenta}║${C.reset}`);
  lines.push(`${C.bold}${C.magenta}╚══════════════════════════════════════════════════════════╝${C.reset}`);
  lines.push('');

  // ── Experience Stats ────────────────────────────────────────
  lines.push(`${C.bold}${C.cyan}▸ Experience (L3)${C.reset}`);
  const { experience: e } = data;
  lines.push(`  Total entries: ${C.bold}${e.totalEntries}${C.reset}  |  Success rate: ${e.successRate >= 70 ? C.green : e.successRate >= 40 ? C.yellow : C.red}${e.successRate}%${C.reset}  |  Avg duration: ${msToHuman(e.avgDurationMs)}`);
  lines.push(`  Success: ${C.green}${e.byOutcome.success}${C.reset}  Partial: ${C.yellow}${e.byOutcome.partial}${C.reset}  Failure: ${C.red}${e.byOutcome.failure}${C.reset}`);

  if (e.byTag.length > 0) {
    const topTags = e.byTag.slice(0, 8).map(t => `${t.tag}(${t.count})`).join(' ');
    lines.push(`  Top tags: ${C.dim}${topTags}${C.reset}`);
  }

  if (e.recentEntries.length > 0) {
    lines.push(`  Recent:`);
    for (const entry of e.recentEntries.slice(0, 5)) {
      const icon = entry.outcome === 'success' ? `${C.green}✓${C.reset}` : entry.outcome === 'partial' ? `${C.yellow}~${C.reset}` : `${C.red}✗${C.reset}`;
      lines.push(`    ${icon} ${C.dim}${entry.createdAt.slice(0, 10)}${C.reset} ${entry.task.slice(0, 60)}`);
    }
  }
  lines.push('');

  // ── Lessons ─────────────────────────────────────────────────
  lines.push(`${C.bold}${C.green}▸ Lessons${C.reset}`);
  const confirmed = data.lessons.filter(l => l.confirmed).length;
  lines.push(`  Total: ${data.lessons.length}  |  Confirmed: ${confirmed}  |  Pending: ${data.lessons.length - confirmed}`);
  if (data.lessons.length > 0) {
    for (const lesson of data.lessons.slice(0, 5)) {
      const status = lesson.confirmed ? `${C.green}✓${C.reset}` : `${C.yellow}○${C.reset}`;
      lines.push(`  ${status} ${C.bold}${lesson.condition.slice(0, 80)}${C.reset}`);
      lines.push(`    ${C.dim}→ ${lesson.recommendation.slice(0, 100)}${C.reset}`);
      lines.push(`    ${C.dim}confidence: ${Math.round(lesson.confidence * 100)}% | evidence: ${lesson.supportCount} | tags: ${lesson.tags.join(', ')}${C.reset}`);
    }
  } else {
    lines.push(`  ${C.dim}No lessons yet. Run distillation after collecting experiences.${C.reset}`);
  }
  lines.push('');

  // ── Policy ──────────────────────────────────────────────────
  lines.push(`${C.bold}${C.yellow}▸ Active Policy${C.reset}`);
  const { policy: p } = data;
  lines.push(`  Rules: ${p.summary.totalRules} total  |  Enabled: ${p.summary.enabledRules}  |  Source lessons: ${p.summary.sourceLessons}`);
  if (p.summary.lastDistillation) {
    lines.push(`  Last updated: ${C.dim}${p.summary.lastDistillation.slice(0, 19)}${C.reset}`);
  }
  if (p.rules.length > 0) {
    for (const rule of p.rules.filter(r => r.enabled).slice(0, 5)) {
      const enabled = rule.enabled ? `${C.green}ON${C.reset}` : `${C.dim}OFF${C.reset}`;
      lines.push(`  ${enabled} ${C.bold}WHEN${C.reset} ${rule.when.slice(0, 60)}`);
      lines.push(`    ${C.dim}THEN${C.reset} ${rule.then.slice(0, 100)}`);
    }
  }

  if (data.policyChanges.length > 0) {
    lines.push(`  Recent changes:`);
    for (const change of data.policyChanges.slice(-5)) {
      const icon = change.type === 'added' ? '+' : change.type === 'modified' ? '~' : '-';
      lines.push(`    ${icon} ${C.dim}${change.timestamp.slice(0, 19)}${C.reset} ${change.description.slice(0, 80)}`);
    }
  }
  lines.push('');

  // ── Generated Tools ─────────────────────────────────────────
  lines.push(`${C.bold}${C.magenta}▸ Generated Tools${C.reset}`);
  if (data.generatedTools.length > 0) {
    for (const tool of data.generatedTools) {
      const status = tool.registered ? `${C.green}active${C.reset}` : tool.tested ? `${C.yellow}tested${C.reset}` : `${C.dim}pending${C.reset}`;
      lines.push(`  ${C.bold}${tool.name}${C.reset} [${status}] ${C.dim}(${tool.category})${C.reset}`);
      lines.push(`    ${tool.description.slice(0, 100)}`);
    }
  } else {
    lines.push(`  ${C.dim}No tools auto-generated yet. Patterns are tracked when tool calls repeat ≥5 times.${C.reset}`);
  }

  return lines.join('\n');
}

function msToHuman(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  return `${(ms / 60_000).toFixed(1)}m`;
}

/** Generate a compact one-line summary for the status bar. */
export function dashboardSummary(data: DashboardData): string {
  const parts: string[] = [];
  parts.push(`💡${data.experience.totalEntries}xp`);
  parts.push(`📚${data.lessons.length}lsn`);
  parts.push(`📋${data.policy.summary.enabledRules}rules`);
  parts.push(`🔧${data.generatedTools.length}tools`);
  return `Evolution: ${parts.join(' ')}`;
}
