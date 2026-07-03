// ModeSystem v2 — mode = stage pipeline, not permission switch
// Each mode walks a constrained pipeline of stages. The agent can advance
// but not skip. Permissions, tools, and behavior shift automatically per stage.
//
// off     (1 stage)  → qa              — read-only, Q&A only
// quick   (3 stages) → plan→draft→polish        — docs, small changes
// deep    (5 stages) → assess→design→implement→verify→deliver — code projects
// research(7 stages) → baseline→sweep→ablation→analysis→paper→review→archive

import type { PermissionMode } from '../tools/ToolPermissionManager.js';
import type { ModelTier } from '@nexus-ai/shared';

export type SystemMode = 'off' | 'quick' | 'deep' | 'research';

// ── Stage definition ────────────────────────────────────────

export interface StageConstraints {
  blockWrites: boolean;
  maxFilesPerTurn: number;
  allowedTools: string[];
  requireExperimentRecord: boolean;
  requireChartSummary: boolean;
  description: string;
}

export interface Stage {
  id: string;
  label: string;
  description: string;
  constraints: StageConstraints;
}

// ── Mode definition ─────────────────────────────────────────

export interface ModeConfig {
  label: string;
  description: string;
  thinkingBudget: number;
  thinkingEffort: 'off' | 'quick' | 'deep' | 'research';
  permissionMode: PermissionMode;
  outputStyle: 'minimal' | 'default' | 'explanatory';
  promptAdditions: string[];
  maxAgentConcurrency: number;
  icon: string;
  /** Terminal color for this mode's UI chrome (status bar, stage indicator, etc.) */
  color: 'dim' | 'white' | 'cyan' | 'yellow' | 'green' | 'magenta';
  /** Per-mode accent color for status bar chip and banner gradient base. */
  accentHex: string;
  stages: Stage[];
  researchLayerActive: boolean;
  /** Preferred model tier for this mode. Router uses this to bias model selection. */
  preferredModelTier: ModelTier;
}

// ── Tool tier groups for mode-based curation ──────────────────

/** Read-only inspection tools — always safe. */
export const READ_ONLY_TOOLS = new Set([
  'Read', 'Glob', 'Grep', 'LS',
  'WebSearch', 'WebFetch',
  'TaskList', 'TaskGet',
  'TodoWrite',
]);

/** Standard read-write tools for code changes. */
export const READ_WRITE_TOOLS = new Set([
  ...READ_ONLY_TOOLS,
  'Write', 'Edit', 'MultiEdit',
  'Bash',
  'TaskCreate', 'TaskUpdate',
  'AskUserQuestion',
  'EnterPlanMode', 'ExitPlanMode',
]);

/** Full tool set including agent spawning and destructive operations. */
export const ALL_TOOLS = new Set([
  ...READ_WRITE_TOOLS,
  'Agent', 'Workflow',
  'NotebookEdit',
  'CronCreate', 'CronDelete', 'CronList',
]);

/** Tools allowed per mode. Stage constraints further narrow this set. */
export const MODE_TOOL_ALLOWLISTS: Record<SystemMode, Set<string>> = {
  off: READ_ONLY_TOOLS,
  quick: READ_WRITE_TOOLS,
  deep: READ_WRITE_TOOLS,
  research: ALL_TOOLS,
};

// ── Stage library ───────────────────────────────────────────

const READ_ONLY_ONLY: StageConstraints = {
  blockWrites: true,
  maxFilesPerTurn: 0,
  allowedTools: [],
  requireExperimentRecord: false,
  requireChartSummary: false,
  description: 'QA only.',
};

const DOC_DRAFT: StageConstraints = {
  blockWrites: false,
  maxFilesPerTurn: 5,
  allowedTools: ['write', 'edit', 'bash'],
  requireExperimentRecord: false,
  requireChartSummary: false,
  description: 'Document drafting.',
};

const FULL_WRITE: StageConstraints = {
  blockWrites: false,
  maxFilesPerTurn: 10,
  allowedTools: ['write', 'edit', 'bash', 'multi-edit'],
  requireExperimentRecord: false,
  requireChartSummary: false,
  description: 'Full write access.',
};

const TEST_FIX: StageConstraints = {
  blockWrites: false,
  maxFilesPerTurn: 5,
  allowedTools: ['write', 'edit', 'bash'],
  requireExperimentRecord: false,
  requireChartSummary: false,
  description: 'Test and fix.',
};

// ── Mode configurations ─────────────────────────────────────

export const MODE_CONFIGS: Record<SystemMode, ModeConfig> = {
  // ── off: 1 stage — Q&A only ──────────────────────────
  off: {
    label: '问答',
    description: '纯问答模式。只读工具可用，不写代码，不执行 shell。',
    thinkingBudget: 0,
    thinkingEffort: 'off',
    permissionMode: 'plan',
    researchLayerActive: false,
    preferredModelTier: 'fast',
    outputStyle: 'minimal',
    promptAdditions: [
      'You are in QA mode. You may read files and search the codebase, but you must NOT write or edit any files or run shell commands.',
    ],
    maxAgentConcurrency: 1,
    icon: '◯',
    color: 'dim',
    accentHex: '#7c8696',
    stages: [
      {
        id: 'qa',
        label: 'QA',
        description: 'Answer questions using existing code. Read-only.',
        constraints: { ...READ_ONLY_ONLY, description: 'Read-only Q&A. Read files, search code, answer questions. No writes allowed.' },
      },
    ],
  },

  // ── quick: 3 stages — document / small-fix pipeline ────
  quick: {
    label: '轻量',
    description: '文档编写、小修改、代码解释。3 阶段：plan → draft → polish。',
    thinkingBudget: 4096,
    thinkingEffort: 'quick',
    permissionMode: 'default',
    researchLayerActive: false,
    preferredModelTier: 'balanced',
    outputStyle: 'default',
    promptAdditions: [
      'You are in QUICK mode. Follow the stage pipeline: plan→draft→polish.',
      'plan: read and understand, draft: write/edit, polish: review and refine.',
      'Advance stages with /stage next when the current stage is done.',
    ],
    maxAgentConcurrency: 2,
    icon: '⚡',
    color: 'green',
    accentHex: '#00bcd4',
    stages: [
      {
        id: 'plan',
        label: 'Plan',
        description: 'Read code and plan the change.',
        constraints: { ...READ_ONLY_ONLY, description: 'Read code, plan changes. No writes allowed. Understand the task fully before proceeding.' },
      },
      {
        id: 'draft',
        label: 'Draft',
        description: 'Write documentation or small code changes.',
        constraints: { ...DOC_DRAFT, description: 'Write documentation or make small code changes. Max 5 files per turn.' },
      },
      {
        id: 'polish',
        label: 'Polish',
        description: 'Review, refine, and finalize.',
        constraints: { ...READ_ONLY_ONLY, description: 'Review changes. Check for errors, typos, consistency. Make minor fixes only.' },
      },
    ],
  },

  // ── deep: 5 stages — code maintenance / repair pipeline ──
  deep: {
    label: '深度',
    description: '代码维护、检修、重构。5 阶段：assess → design → implement → verify → deliver。',
    thinkingBudget: 16384,
    thinkingEffort: 'deep',
    permissionMode: 'acceptEdits',
    researchLayerActive: false,
    preferredModelTier: 'capable',
    outputStyle: 'explanatory',
    promptAdditions: [
      'You are in DEEP mode. Follow the stage pipeline: assess→design→implement→verify→deliver.',
      'assess: understand the codebase and scope the problem.',
      'design: plan the solution. No code yet.',
      'implement: write the code. Full tool access.',
      'verify: test, review, fix. Run tests and verify correctness.',
      'deliver: final docs, cleanup, summary.',
      'Advance stages with /stage next. Consider edge cases and trade-offs at each stage.',
    ],
    maxAgentConcurrency: 4,
    icon: '🧠',
    color: 'cyan',
    accentHex: '#a78bfa',
    stages: [
      {
        id: 'assess',
        label: 'Assess',
        description: 'Understand the codebase and scope the problem.',
        constraints: { ...READ_ONLY_ONLY, description: 'Read and understand the codebase. Search for all affected code. Scope the problem fully before proceeding.' },
      },
      {
        id: 'design',
        label: 'Design',
        description: 'Design the solution. Plan changes.',
        constraints: { ...READ_ONLY_ONLY, description: 'Design the solution. Plan file changes, architecture, dependencies. No code changes yet.' },
      },
      {
        id: 'implement',
        label: 'Implement',
        description: 'Write code. Full tool access.',
        constraints: { ...FULL_WRITE, description: 'Write code changes. Full tool access. Implement the designed solution.' },
      },
      {
        id: 'verify',
        label: 'Verify',
        description: 'Test, review, and fix.',
        constraints: { ...TEST_FIX, description: 'Test changes, run existing tests, verify correctness. Fix bugs found. Max 5 files per turn.' },
      },
      {
        id: 'deliver',
        label: 'Deliver',
        description: 'Documentation, cleanup, final summary.',
        constraints: { ...READ_ONLY_ONLY, description: 'Write documentation, cleanup temporary files, produce a summary of changes. Final verification before delivery.' },
      },
    ],
  },

  // ── research: 7 stages — scientific experiment pipeline
  research: {
    label: '科研',
    description: '科学研究全流程。7 阶段：baseline → sweep → ablation → analysis → paper → review → archive。',
    thinkingBudget: 32768,
    thinkingEffort: 'research',
    permissionMode: 'acceptEdits',
    researchLayerActive: true,
    preferredModelTier: 'capable',
    outputStyle: 'explanatory',
    promptAdditions: [
      'You are in RESEARCH mode. Apply scientific rigor: record every experiment, link claims to evidence, justify parameter changes.',
      'Pipeline: baseline_reproduction→parameter_sweep→ablation→analysis→paper_writing→review→archive.',
      'Use ExperimentStore to record runs. Use HypothesisStore to track hypotheses.',
      'Advance stages with /stage next. Stage constraints are enforced automatically.',
    ],
    maxAgentConcurrency: 6,
    icon: '🔬',
    color: 'magenta',
    accentHex: '#ffb74d',
    stages: [
      {
        id: 'baseline_reproduction',
        label: 'Baseline',
        description: 'Reproduce known results. Minimal code changes.',
        constraints: { blockWrites: false, maxFilesPerTurn: 3, allowedTools: ['bash', 'write', 'edit'], requireExperimentRecord: true, requireChartSummary: false, description: 'Reproduce known results. Code changes must be minimal — focus on getting the baseline to run.' },
      },
      {
        id: 'parameter_sweep',
        label: 'Sweep',
        description: 'Run parameter sweeps. Code changes restricted to parameter files.',
        constraints: { blockWrites: false, maxFilesPerTurn: 1, allowedTools: ['bash', 'edit'], requireExperimentRecord: true, requireChartSummary: false, description: 'Run parameter sweeps. Code changes restricted to parameter files only.' },
      },
      {
        id: 'ablation',
        label: 'Ablation',
        description: 'Ablation studies. Remove/disable components.',
        constraints: { blockWrites: false, maxFilesPerTurn: 2, allowedTools: ['bash', 'write', 'edit'], requireExperimentRecord: true, requireChartSummary: false, description: 'Ablation studies. Each removal must be recorded.' },
      },
      {
        id: 'analysis',
        label: 'Analysis',
        description: 'Analyze results. No code changes.',
        constraints: { blockWrites: true, maxFilesPerTurn: 0, allowedTools: ['bash'], requireExperimentRecord: false, requireChartSummary: true, description: 'Analyze results. No code changes — data analysis and visualization only.' },
      },
      {
        id: 'paper_writing',
        label: 'Paper',
        description: 'Write paper/thesis. Full editing.',
        constraints: { blockWrites: false, maxFilesPerTurn: 5, allowedTools: ['bash', 'write', 'edit'], requireExperimentRecord: false, requireChartSummary: false, description: 'Paper/thesis writing. Full editing for manuscript.' },
      },
      {
        id: 'review',
        label: 'Review',
        description: 'Review and validate. No modifications.',
        constraints: { blockWrites: true, maxFilesPerTurn: 0, allowedTools: ['bash'], requireExperimentRecord: false, requireChartSummary: true, description: 'Review and validation. Verify all claims, check reproducibility.' },
      },
      {
        id: 'archive',
        label: 'Archive',
        description: 'Archive and package.',
        constraints: { blockWrites: false, maxFilesPerTurn: 3, allowedTools: ['bash', 'write', 'edit'], requireExperimentRecord: false, requireChartSummary: false, description: 'Archive and package. Data organization, README, artifact preparation.' },
      },
    ],
  },
};

// ── API ─────────────────────────────────────────────────────

export function getModeConfig(mode: SystemMode): ModeConfig {
  return MODE_CONFIGS[mode];
}

export function getStageConstraints(mode: SystemMode, stageId: string): StageConstraints | null {
  const config = MODE_CONFIGS[mode];
  return config.stages.find(s => s.id === stageId)?.constraints ?? null;
}

export function getCurrentStageIndex(mode: SystemMode, stageId: string): number {
  const config = MODE_CONFIGS[mode];
  return config.stages.findIndex(s => s.id === stageId);
}

export function getEffectivePermissionMode(mode: SystemMode, stageId?: string): PermissionMode {
  const config = MODE_CONFIGS[mode];
  if (!stageId) return config.permissionMode;
  const stage = config.stages.find(s => s.id === stageId);
  if (stage?.constraints.blockWrites) return 'plan';
  return config.permissionMode;
}

export function buildStagePipelineProgress(mode: SystemMode, currentStageId: string): string {
  const config = MODE_CONFIGS[mode];
  return config.stages.map(s => {
    if (s.id === currentStageId) return `[${s.label}]`;
    const sIdx = config.stages.indexOf(s);
    const cIdx = config.stages.findIndex(st => st.id === currentStageId);
    return sIdx < cIdx ? `✓${s.label}` : `○${s.label}`;
  }).join(' → ');
}

export function buildModePromptInjection(mode: SystemMode, currentStageId?: string): string {
  const config = MODE_CONFIGS[mode];
  const parts: string[] = [
    `<mode_config mode="${mode}" effort="${config.thinkingEffort}" budget="${config.thinkingBudget}">`,
  ];
  parts.push(...config.promptAdditions);
  if (currentStageId) {
    const stage = config.stages.find(s => s.id === currentStageId);
    if (stage) {
      parts.push(`Current stage: ${stage.id} — ${stage.constraints.description}`);
      parts.push(`Pipeline progress: ${buildStagePipelineProgress(mode, currentStageId)}`);
      parts.push(`Constraints: blockWrites=${stage.constraints.blockWrites}, maxFilesPerTurn=${stage.constraints.maxFilesPerTurn}, requireExperimentRecord=${stage.constraints.requireExperimentRecord}`);
      if (stage.constraints.blockWrites) parts.push('Write/Edit tools are BLOCKED in this stage.');
    }
  }
  parts.push(`Output style: ${config.outputStyle}`);
  parts.push(`Max concurrent sub-agents: ${config.maxAgentConcurrency}`);
  parts.push(`Next stage: ${getNextStageId(mode, currentStageId) ?? '(terminal)'}`);
  parts.push('</mode_config>');
  return parts.join('\n');
}

export function getNextStageId(mode: SystemMode, currentStageId?: string): string | null {
  const config = MODE_CONFIGS[mode];
  if (!currentStageId) return config.stages[0]?.id ?? null;
  const idx = config.stages.findIndex(s => s.id === currentStageId);
  if (idx < 0 || idx >= config.stages.length - 1) return null;
  return config.stages[idx + 1].id;
}

export function getPreviousStageId(mode: SystemMode, currentStageId?: string): string | null {
  const config = MODE_CONFIGS[mode];
  if (!currentStageId) return null;
  const idx = config.stages.findIndex(s => s.id === currentStageId);
  if (idx <= 0) return null;
  return config.stages[idx - 1].id;
}

export function getFirstStageId(mode: SystemMode): string {
  return MODE_CONFIGS[mode].stages[0]?.id ?? 'qa';
}

export function modeToThinkingEffort(mode: SystemMode): 'off' | 'quick' | 'deep' | 'research' {
  return MODE_CONFIGS[mode].thinkingEffort;
}

export function getModeSummary(mode: SystemMode, currentStageId?: string): string {
  const config = MODE_CONFIGS[mode];
  let summary = `${config.icon} ${config.label}`;
  if (currentStageId) {
    const stage = config.stages.find(s => s.id === currentStageId);
    if (stage) summary += ` · ${stage.label}`;
  }
  summary += ` · ${config.thinkingBudget === 0 ? 'no thinking' : `${(config.thinkingBudget / 1024).toFixed(0)}K thinking`}`;
  return summary;
}

// ── Phase 8: Mode tool curation ─────────────────────────────────

/** Get the set of tool names allowed for a given mode + optional stage.
 *  Mode allowlist is the outer bound; stage constraints narrow it further. */
export function getModeFilteredToolNames(mode: SystemMode, stageId?: string): Set<string> {
  const modeTools = new Set(MODE_TOOL_ALLOWLISTS[mode]);
  if (!stageId) return modeTools;

  const constraints = getStageConstraints(mode, stageId);
  if (!constraints) return modeTools;

  // If the stage has an explicit allowedTools list, intersect with mode tools
  if (constraints.allowedTools.length > 0) {
    const stageTools = new Set(constraints.allowedTools);
    return new Set([...modeTools].filter(t => stageTools.has(t)));
  }

  // If stage blocks writes, remove write tools
  if (constraints.blockWrites) {
    const writeTools = new Set(['Write', 'Edit', 'MultiEdit', 'Bash', 'NotebookEdit']);
    return new Set([...modeTools].filter(t => !writeTools.has(t)));
  }

  return modeTools;
}

/** Check if a specific tool is allowed in the current mode+stage. */
export function isToolAllowed(mode: SystemMode, stageId: string | undefined, toolName: string): boolean {
  return getModeFilteredToolNames(mode, stageId).has(toolName);
}

// ── Phase 8: Mode model binding ──────────────────────────────────

/** Get the preferred model tier for a given mode. */
export function getModePreferredModelTier(mode: SystemMode): ModelTier {
  return MODE_CONFIGS[mode].preferredModelTier;
}

// ── Phase 8: Stage sensor linkage ────────────────────────────────

export interface StageSensorConfig {
  /** Whether experiment recording is required in this stage. */
  recordExperiments: boolean;
  /** Whether chart/summary generation is required. */
  requireCharts: boolean;
  /** Whether hypothesis tracking is active. */
  trackHypotheses: boolean;
}

/** Get sensor configuration for a mode+stage combination.
 *  Research mode enables experiment recording in sweep/ablation stages
 *  and chart requirements in analysis/review stages. */
export function getStageSensorConfig(mode: SystemMode, stageId?: string): StageSensorConfig {
  const config: StageSensorConfig = {
    recordExperiments: false,
    requireCharts: false,
    trackHypotheses: false,
  };

  if (mode !== 'research' || !stageId) return config;

  const constraints = getStageConstraints(mode, stageId);
  if (!constraints) return config;

  config.recordExperiments = constraints.requireExperimentRecord;
  config.requireCharts = constraints.requireChartSummary;
  config.trackHypotheses = mode === 'research';

  return config;
}
