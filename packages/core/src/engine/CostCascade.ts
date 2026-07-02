// CostCascade — self-optimizing model routing based on task complexity
// Ported from open-claude-code optimize/*
import type { ProviderConnection, ModelInfo } from '@nexus-ai/shared';

export interface ModelLadderEntry {
  id: string;
  costPerMTok: number;
  tier: number;
}

export interface RouteDecision {
  model: string;
  predictedQuality: number;
  costPerMTok: number;
  metBar: boolean;
  complexity: number;
  ladder: string[];
}

export interface TaskOutcome {
  model: string;
  success: boolean;
  latencyMs?: number;
  inputTokens?: number;
  outputTokens?: number;
  complexity?: number;
  task?: string;
}

interface ModelStats {
  attempts: number;
  successes: number;
  totalLatencyMs: number;
  totalInputTokens: number;
  totalOutputTokens: number;
}

const DEFAULT_LADDER: ModelLadderEntry[] = [
  { id: 'claude-haiku-4-5-20251001', costPerMTok: 1.0, tier: 1 },
  { id: 'claude-sonnet-4-6', costPerMTok: 9.0, tier: 2 },
  { id: 'claude-opus-4-6', costPerMTok: 45.0, tier: 3 },
];

/** Heuristic complexity estimation from task text. Deterministic, side-effect free. */
export function estimateComplexity(text: string): number {
  if (!text || typeof text !== 'string') return 0;

  let score = 0;
  const t = text.toLowerCase();

  // Length signal
  score += Math.max(0, Math.min(0.35, text.length / 4000));

  // Hard signals
  const hardSignals = [
    'refactor', 'architecture', 'design', 'debug', 'race condition',
    'concurrency', 'security', 'migrate', 'optimi', 'algorithm',
    'distributed', 'across files', 'multi-file', 'end-to-end', 'prove',
  ];
  for (const sig of hardSignals) {
    if (t.includes(sig)) score += 0.12;
  }

  // Easy signals
  const easySignals = ['what is', 'rename', 'typo', 'format', 'list', 'print', 'echo', 'add a comment'];
  for (const sig of easySignals) {
    if (t.includes(sig)) score -= 0.1;
  }

  // Code fences
  const codeFences = (text.match(/```/g) || []).length;
  if (codeFences >= 2) score += 0.08;

  // Questions
  const questions = (text.match(/\?/g) || []).length;
  if (questions >= 3) score += 0.08;

  return Math.max(0, Math.min(1, score));
}

export class CostCascade {
  private ladder: ModelLadderEntry[];
  private stats: Map<string, ModelStats> = new Map();
  private qualityBar: number;
  private fallbackModel: string;
  lastRoutes: Array<{ task: string; route: RouteDecision }> = [];

  constructor(opts?: { ladder?: ModelLadderEntry[]; qualityBar?: number; fallbackModel?: string }) {
    this.ladder = opts?.ladder ?? DEFAULT_LADDER;
    this.qualityBar = opts?.qualityBar ?? 0.7;
    this.fallbackModel = opts?.fallbackModel ?? 'claude-sonnet-4-6';
  }

  /** Decide which model to use for a task. Pure decision, no model call. */
  decide(taskText: string): RouteDecision {
    const complexity = estimateComplexity(taskText);
    const ladderIds = this.ladder.map(m => m.id);

    // Find cheapest model that meets quality bar
    let bestModel = this.fallbackModel;
    let bestCost = Infinity;

    for (const entry of this.ladder) {
      const stats = this.stats.get(entry.id);
      // Predicted quality: higher tier = higher quality, adjusted by success rate
      let predictedQuality = entry.tier / this.ladder.length;
      if (stats && stats.attempts > 0) {
        predictedQuality = stats.successes / stats.attempts;
      }
      // Complex tasks need higher quality
      const adjustedQuality = predictedQuality * (1 - complexity * 0.3);

      if (adjustedQuality >= this.qualityBar && entry.costPerMTok < bestCost) {
        bestModel = entry.id;
        bestCost = entry.costPerMTok;
      }
    }

    const route: RouteDecision = {
      model: bestModel,
      predictedQuality: bestCost < Infinity ? this.qualityBar : 0.5,
      costPerMTok: bestCost < Infinity ? bestCost : 0,
      metBar: bestCost < Infinity,
      complexity,
      ladder: ladderIds,
    };

    this.lastRoutes.push({ task: taskText.slice(0, 80), route });
    if (this.lastRoutes.length > 50) this.lastRoutes.shift();

    return route;
  }

  /** Record a completed task's real outcome for self-tuning. */
  recordOutcome(outcome: TaskOutcome): void {
    let stats = this.stats.get(outcome.model);
    if (!stats) {
      stats = { attempts: 0, successes: 0, totalLatencyMs: 0, totalInputTokens: 0, totalOutputTokens: 0 };
      this.stats.set(outcome.model, stats);
    }
    stats.attempts++;
    if (outcome.success) stats.successes++;
    if (outcome.latencyMs) stats.totalLatencyMs += outcome.latencyMs;
    if (outcome.inputTokens) stats.totalInputTokens += outcome.inputTokens;
    if (outcome.outputTokens) stats.totalOutputTokens += outcome.outputTokens;
  }

  /** Get statistics for a model. */
  statsFor(modelId: string): ModelStats | undefined {
    return this.stats.get(modelId);
  }

  /** Get all model statistics. */
  getAllStats(): Map<string, ModelStats> {
    return new Map(this.stats);
  }

  /** Get the current model ladder. */
  getLadder(): ModelLadderEntry[] {
    return [...this.ladder];
  }
}
