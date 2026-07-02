// ResearchStageMachine — seven research stages each with default constraints
// Extends PlanState with stage-specific behaviors for scientific workflow

import type { PlanState } from './StateStore.js';

export type ResearchStage =
  | 'baseline_reproduction'
  | 'parameter_sweep'
  | 'ablation'
  | 'analysis'
  | 'paper_writing'
  | 'review'
  | 'archive';

export interface StageConstraints {
  /** Write tools blocked entirely? */
  blockWrites: boolean;
  /** Maximum files that can be modified per turn */
  maxFilesPerTurn: number;
  /** Must record experiment before code changes? */
  requireExperimentRecord: boolean;
  /** Output should include chart/graph summary? */
  requireChartSummary: boolean;
  /** Allowed tools beyond read-only */
  allowedTools: string[];
  /** Human-readable description of this stage */
  description: string;
}

export const RESEARCH_STAGES: Record<ResearchStage, StageConstraints> = {
  baseline_reproduction: {
    blockWrites: false,
    maxFilesPerTurn: 3,
    requireExperimentRecord: true,
    requireChartSummary: false,
    allowedTools: ['bash', 'write', 'edit'],
    description: 'Reproduce known results. Code changes allowed but must be minimal — focus on getting the baseline to run.',
  },
  parameter_sweep: {
    blockWrites: false,
    maxFilesPerTurn: 1,
    requireExperimentRecord: true,
    requireChartSummary: false,
    allowedTools: ['bash', 'edit'],
    description: 'Run parameter sweeps. Code changes restricted to parameter files only — no logic changes.',
  },
  ablation: {
    blockWrites: false,
    maxFilesPerTurn: 2,
    requireExperimentRecord: true,
    requireChartSummary: false,
    allowedTools: ['bash', 'write', 'edit'],
    description: 'Ablation studies. Remove or disable components to measure their contribution. Each ablation must be recorded.',
  },
  analysis: {
    blockWrites: true,
    maxFilesPerTurn: 0,
    requireExperimentRecord: false,
    requireChartSummary: true,
    allowedTools: ['bash'],
    description: 'Analyze results. No code changes allowed — only data analysis and visualization.',
  },
  paper_writing: {
    blockWrites: false,
    maxFilesPerTurn: 5,
    requireExperimentRecord: false,
    requireChartSummary: false,
    allowedTools: ['bash', 'write', 'edit'],
    description: 'Paper/thesis writing phase. Full editing allowed for manuscript preparation.',
  },
  review: {
    blockWrites: true,
    maxFilesPerTurn: 0,
    requireExperimentRecord: false,
    requireChartSummary: true,
    allowedTools: ['bash'],
    description: 'Review and validation. No modifications — verify all claims, check reproducibility.',
  },
  archive: {
    blockWrites: false,
    maxFilesPerTurn: 3,
    requireExperimentRecord: false,
    requireChartSummary: false,
    allowedTools: ['bash', 'write', 'edit'],
    description: 'Archive and package. Final data organization, README writing, artifact preparation.',
  },
};

/** Get the stage constraints for a given research stage. */
export function getStageConstraints(stage: ResearchStage): StageConstraints {
  return RESEARCH_STAGES[stage];
}

/** Check if a tool is permitted in the current research stage. */
export function isToolPermittedInStage(stage: ResearchStage, toolName: string): boolean {
  const constraints = RESEARCH_STAGES[stage];
  // Read-only tools always permitted
  if (['file-read', 'read', 'grep', 'Grep', 'glob', 'Glob', 'ls', 'LS',
        'web-fetch', 'WebFetch', 'web-search', 'WebSearch',
        'task-list', 'task-get', 'task-create', 'task-update'].includes(toolName)) {
    return true;
  }
  return constraints.allowedTools.includes(toolName);
}

/** Next logical stage after this one (for auto-progression). */
export function nextResearchStage(current: ResearchStage): ResearchStage | null {
  const order: ResearchStage[] = [
    'baseline_reproduction', 'parameter_sweep', 'ablation',
    'analysis', 'paper_writing', 'review', 'archive',
  ];
  const idx = order.indexOf(current);
  return idx >= 0 && idx < order.length - 1 ? order[idx + 1] : null;
}

/** Get a human-readable progress indicator for the stage pipeline. */
export function getStagePipelineProgress(current: ResearchStage): string {
  const order: ResearchStage[] = [
    'baseline_reproduction', 'parameter_sweep', 'ablation',
    'analysis', 'paper_writing', 'review', 'archive',
  ];
  const labels: Record<ResearchStage, string> = {
    baseline_reproduction: 'Baseline',
    parameter_sweep: 'Sweep',
    ablation: 'Ablation',
    analysis: 'Analysis',
    paper_writing: 'Paper',
    review: 'Review',
    archive: 'Archive',
  };
  return order.map(s => {
    if (s === current) return `[${labels[s]}]`;
    const sIdx = order.indexOf(s);
    const cIdx = order.indexOf(current);
    return sIdx < cIdx ? `✓${labels[s]}` : `○${labels[s]}`;
  }).join(' → ');
}

// ── Auto-advance conditions ──────────────────────────────────

export interface StageProgress {
  experimentsRun: number;
  hypothesesTested: number;
  papersGenerated: number;
  artifactsSaved: number;
}

/** Check if the current stage has met its completion criteria for auto-advance. */
export function canAutoAdvance(current: ResearchStage, progress: StageProgress): { canAdvance: boolean; reason: string } {
  switch (current) {
    case 'baseline_reproduction':
      if (progress.experimentsRun < 1) return { canAdvance: false, reason: 'Need at least 1 baseline experiment recorded' };
      return { canAdvance: true, reason: 'Baseline established — ready for parameter sweep' };
    case 'parameter_sweep':
      if (progress.experimentsRun < 3) return { canAdvance: false, reason: 'Need at least 3 sweep runs recorded' };
      return { canAdvance: true, reason: 'Sweep complete — ready for ablation' };
    case 'ablation':
      if (progress.hypothesesTested < 1) return { canAdvance: false, reason: 'Need at least 1 hypothesis tested via ablation' };
      return { canAdvance: true, reason: 'Ablation complete — ready for analysis' };
    case 'analysis':
      if (progress.experimentsRun < 4) return { canAdvance: false, reason: 'Need analysis runs to be complete' };
      return { canAdvance: true, reason: 'Analysis complete — ready for paper writing' };
    case 'paper_writing':
      if (progress.papersGenerated < 1) return { canAdvance: false, reason: 'Need at least 1 paper generated' };
      return { canAdvance: true, reason: 'Paper written — ready for review' };
    case 'review':
      if (progress.hypothesesTested < 2) return { canAdvance: false, reason: 'Need at least 2 hypotheses verified in review' };
      return { canAdvance: true, reason: 'Review validated — ready for archive' };
    case 'archive':
      if (progress.artifactsSaved < 1) return { canAdvance: false, reason: 'Need at least 1 artifact saved' };
      return { canAdvance: true, reason: 'Archive complete — research workflow finished' };
    default:
      return { canAdvance: false, reason: 'Unknown stage' };
  }
}

/** Auto-advance: returns the next stage if criteria are met, null otherwise. */
export function tryAutoAdvance(current: ResearchStage, progress: StageProgress): { advanced: boolean; nextStage?: ResearchStage; reason: string } {
  const { canAdvance, reason } = canAutoAdvance(current, progress);
  if (!canAdvance) return { advanced: false, reason };
  const next = nextResearchStage(current);
  if (!next) return { advanced: false, reason: 'Already at final stage' };
  return { advanced: true, nextStage: next, reason: `Auto-advanced: ${current} → ${next} — ${reason}` };
}
