// HypothesisStore — hypothesis-driven research management
// Hypothesis → Experiment → Evidence → Conclusion chain with DAG dependencies

import { resolve } from 'node:path';
import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

export interface Hypothesis {
  id: string;
  /** Short label e.g. "H3: Oscillation is from boundary conditions" */
  label: string;
  /** Full hypothesis statement */
  statement: string;
  /** Status in the lifecycle */
  status: 'proposed' | 'testing' | 'supported' | 'refuted' | 'inconclusive';
  /** Related experiment IDs */
  experimentIds: string[];
  /** Evidence entries */
  evidence: EvidenceEntry[];
  /** Hypothesis this depends on (must be resolved first) */
  dependsOn: string[];
  /** Confidence score 0–1, updated as evidence accumulates */
  confidence: number;
  createdAt: string;
  updatedAt: string;
  /** When the hypothesis was resolved (supported/refuted/inconclusive) */
  resolvedAt?: string;
  /** Summary of why this hypothesis was resolved the way it was */
  resolution?: string;
}

export interface EvidenceEntry {
  id: string;
  /** +support, -refute, ~neutral */
  direction: '+support' | '-refute' | '~neutral';
  /** Human-readable description of the evidence */
  description: string;
  /** Experiment ID that produced this evidence */
  experimentId?: string;
  /** How strongly this evidence supports/refutes (0–1) */
  strength: number;
  timestamp: string;
}

const HYPOTHESES_DIR = resolve(process.cwd(), '.nexus', 'state', 'hypotheses');

function ensureDir(): void {
  if (!existsSync(HYPOTHESES_DIR)) mkdirSync(HYPOTHESES_DIR, { recursive: true });
}

function filePath(id: string): string {
  return resolve(HYPOTHESES_DIR, `${id}.json`);
}

export class HypothesisStore {
  /** Create a new hypothesis. */
  add(label: string, statement: string, dependsOn?: string[]): Hypothesis {
    ensureDir();
    const now = new Date().toISOString();
    const h: Hypothesis = {
      id: randomUUID(),
      label,
      statement,
      status: 'proposed',
      experimentIds: [],
      evidence: [],
      dependsOn: dependsOn ?? [],
      confidence: 0,
      createdAt: now,
      updatedAt: now,
    };
    writeFileSync(filePath(h.id), JSON.stringify(h, null, 2), 'utf-8');
    return h;
  }

  /** Get a hypothesis by ID. */
  get(id: string): Hypothesis | null {
    try {
      return JSON.parse(readFileSync(filePath(id), 'utf-8')) as Hypothesis;
    } catch { return null; }
  }

  /** List all hypotheses, optionally filtered by status. */
  list(status?: Hypothesis['status']): Hypothesis[] {
    ensureDir();
    const hypotheses: Hypothesis[] = [];
    for (const f of readdirSync(HYPOTHESES_DIR)) {
      if (!f.endsWith('.json')) continue;
      try {
        const h = JSON.parse(readFileSync(resolve(HYPOTHESES_DIR, f), 'utf-8')) as Hypothesis;
        if (!status || h.status === status) hypotheses.push(h);
      } catch { /* skip corrupt */ }
    }
    return hypotheses.sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
  }

  /** Update a hypothesis. */
  private save(h: Hypothesis): void {
    ensureDir();
    h.updatedAt = new Date().toISOString();
    writeFileSync(filePath(h.id), JSON.stringify(h, null, 2), 'utf-8');
  }

  /** Link an experiment to a hypothesis. */
  linkExperiment(hypothesisId: string, experimentId: string): boolean {
    const h = this.get(hypothesisId);
    if (!h) return false;
    if (!h.experimentIds.includes(experimentId)) {
      h.experimentIds.push(experimentId);
    }
    if (h.status === 'proposed') h.status = 'testing';
    this.save(h);
    return true;
  }

  /** Add evidence to a hypothesis. Deduplicates identical descriptions. */
  addEvidence(
    hypothesisId: string,
    direction: EvidenceEntry['direction'],
    description: string,
    experimentId?: string,
    strength = 0.5,
  ): EvidenceEntry | null {
    const h = this.get(hypothesisId);
    if (!h) return null;

    // Deduplicate: skip if an evidence entry with the same description already exists
    const duplicate = h.evidence.find(e =>
      e.description === description && e.direction === direction
    );
    if (duplicate) return duplicate;

    const entry: EvidenceEntry = {
      id: randomUUID(),
      direction,
      description,
      experimentId,
      strength,
      timestamp: new Date().toISOString(),
    };
    h.evidence.push(entry);

    // Recompute confidence score from evidence
    h.confidence = this.computeConfidence(h.evidence);
    this.save(h);
    return entry;
  }

  /** Close a hypothesis with a resolution. */
  close(hypothesisId: string, resolution: 'supported' | 'refuted' | 'inconclusive', summary?: string): Hypothesis | null {
    const h = this.get(hypothesisId);
    if (!h) return null;

    h.status = resolution;
    h.resolvedAt = new Date().toISOString();
    h.resolution = summary;
    this.save(h);
    return h;
  }

  /** Compute confidence from evidence entries (weighted sum, normalized to 0–1). */
  private computeConfidence(evidence: EvidenceEntry[]): number {
    if (evidence.length === 0) return 0;
    let total = 0;
    for (const e of evidence) {
      const weight = e.strength;
      total += e.direction === '+support' ? weight : e.direction === '-refute' ? -weight : 0;
    }
    // Normalize to 0–1 range using sigmoid-like clamping
    return Math.max(0, Math.min(1, (total / evidence.length + 1) / 2));
  }

  /** Get hypotheses that are ready to test (all dependencies resolved). */
  getReadyToTest(): Hypothesis[] {
    const all = this.list();
    const resolved = new Set(all.filter(h => h.status === 'supported' || h.status === 'refuted').map(h => h.id));
    return all.filter(h =>
      h.status === 'proposed' &&
      h.dependsOn.every(d => resolved.has(d))
    );
  }

  /** Get the active hypothesis tree for visualization. */
  getHypothesisTree(): Array<{ hypothesis: Hypothesis; children: Array<{ hypothesis: Hypothesis; children: never[] }> }> {
    const all = this.list();
    // Build tree: root = no dependencies, children = depend on root
    const roots = all.filter(h => h.dependsOn.length === 0);
    return roots.map(root => ({
      hypothesis: root,
      children: all.filter(h => h.dependsOn.includes(root.id)).map(child => ({
        hypothesis: child,
        children: [],
      })),
    }));
  }

  /** Get aggregate statistics for the dashboard. */
  getStats(): { total: number; proposed: number; testing: number; supported: number; refuted: number; inconclusive: number; avgConfidence: number } {
    const all = this.list();
    const counts = { proposed: 0, testing: 0, supported: 0, refuted: 0, inconclusive: 0 };
    for (const h of all) counts[h.status]++;
    const avgConfidence = all.length > 0
      ? all.reduce((s, h) => s + h.confidence, 0) / all.length
      : 0;
    return { total: all.length, ...counts, avgConfidence };
  }

  // ═══════════════════════════════════════════════════════════
  // R1: Bradley-Terry tournament ranking (CC/ClaudeScientist parity)
  // ═══════════════════════════════════════════════════════════

  /** Record a tournament result: hypothesis `winnerId` beats `loserId` when compared on `metric`. */
  recordTournamentResult(winnerId: string, loserId: string, metric?: string, margin = 1): { winnerScore: number; loserScore: number } {
    const winner = this.get(winnerId);
    const loser = this.get(loserId);
    if (!winner || !loser) throw new Error('Hypothesis not found');

    // Initialize Elo scores
    const getElo = (h: Hypothesis): number =>
      (h as unknown as Record<string, unknown>).eloRating as number ?? 1500;
    const setElo = (h: Hypothesis, elo: number) => {
      (h as unknown as Record<string, unknown>).eloRating = elo;
    };

    const wElo = getElo(winner);
    const lElo = getElo(loser);

    // Elo update formula: K=32, expected = 1/(1+10^((opponent - self)/400))
    const K = 32 * margin;
    const expectedWinner = 1 / (1 + Math.pow(10, (lElo - wElo) / 400));
    const expectedLoser = 1 - expectedWinner;

    const newWElo = wElo + K * (1 - expectedWinner);
    const newLElo = lElo + K * (0 - expectedLoser);

    setElo(winner, Math.round(newWElo));
    setElo(loser, Math.round(newLElo));

    this.save(winner);
    this.save(loser);

    return { winnerScore: Math.round(newWElo), loserScore: Math.round(newLElo) };
  }

  /** Get hypotheses ranked by Elo score (tournament ranking). */
  getTournamentRanking(): Array<{ id: string; label: string; elo: number; status: string; confidence: number }> {
    return this.list()
      .map(h => ({
        id: h.id,
        label: h.label,
        elo: (h as unknown as Record<string, unknown>).eloRating as number ?? 1500,
        status: h.status,
        confidence: h.confidence,
      }))
      .sort((a, b) => b.elo - a.elo);
  }

  // ═══════════════════════════════════════════════════════════
  // R2: Statistical fallacies detection (Claude-turing parity)
  // ═══════════════════════════════════════════════════════════

  /** Known statistical fallacies that can be detected from hypothesis+evidence patterns. */
  static readonly FALLACIES = {
    p_hacking: 'Multiple comparisons without correction — increases false positive rate',
    small_sample: 'Extrapolating from fewer than 30 observations',
    no_control: 'No control group or baseline comparison',
    cherry_picking: 'Selective reporting — evidence all points one way when experiments show mixed results',
    overfitting: 'Model fits training data too closely — needs held-out test set',
    base_rate_neglect: 'Ignoring prior probability when interpreting evidence',
    confounding: 'Observed effect may be caused by an unmeasured variable',
    survival_bias: 'Only successful experiments reported — failed ones are invisible',
    simpsons_paradox: 'Trend appears in subgroups but reverses when combined',
    gut_feel: 'Confidence score >0.8 with fewer than 3 evidence entries',
    circular_reasoning: 'Hypothesis statement and evidence description share the same terms',
  } as const;

  /** Detect potential statistical fallacies for a given hypothesis. */
  detectFallacies(hypothesisId: string): Array<{ code: string; description: string; severity: 'warn' | 'error' }> {
    const h = this.get(hypothesisId);
    if (!h) return [];

    const fallacies: Array<{ code: string; description: string; severity: 'warn' | 'error' }> = [];

    // 1. Small sample: few evidence entries
    if (h.evidence.length < 3 && h.confidence > 0.6) {
      fallacies.push({ code: 'gut_feel', description: HypothesisStore.FALLACIES.gut_feel, severity: 'warn' });
    }
    if (h.evidence.length < 5 && h.status === 'supported') {
      fallacies.push({ code: 'small_sample', description: HypothesisStore.FALLACIES.small_sample, severity: 'warn' });
    }

    // 2. Cherry-picking: all evidence same direction but no negative experiments recorded
    const directions = h.evidence.map(e => e.direction);
    if (directions.length >= 3 && directions.every(d => d === '+support') && h.status !== 'supported') {
      fallacies.push({ code: 'cherry_picking', description: HypothesisStore.FALLACIES.cherry_picking, severity: 'warn' });
    }

    // 3. No control: experiment count >0 but no refuting evidence at all
    if (h.experimentIds.length >= 2 && !h.evidence.some(e => e.direction === '-refute')) {
      fallacies.push({ code: 'no_control', description: HypothesisStore.FALLACIES.no_control, severity: 'warn' });
    }

    // 4. Simpson's paradox: confidence ~0.5 with strong evidence in both directions
    const strongSupport = h.evidence.filter(e => e.direction === '+support' && e.strength >= 0.7).length;
    const strongRefute = h.evidence.filter(e => e.direction === '-refute' && e.strength >= 0.7).length;
    if (strongSupport >= 2 && strongRefute >= 2 && h.confidence > 0.4 && h.confidence < 0.6) {
      fallacies.push({ code: 'simpsons_paradox', description: HypothesisStore.FALLACIES.simpsons_paradox, severity: 'error' });
    }

    // 5. Overfitting: hypothesis is testing but has very high confidence
    if (h.status === 'testing' && h.confidence > 0.9 && h.evidence.length < 5) {
      fallacies.push({ code: 'overfitting', description: HypothesisStore.FALLACIES.overfitting, severity: 'warn' });
    }

    // 6. Circular reasoning: evidence description contains hypothesis label
    for (const e of h.evidence) {
      if (e.description.toLowerCase().includes(h.label.toLowerCase().slice(0, 20))) {
        fallacies.push({ code: 'circular_reasoning', description: HypothesisStore.FALLACIES.circular_reasoning, severity: 'error' });
        break;
      }
    }

    // 7. Survival bias: resolved as supported, but only 1 experiment
    if (h.status === 'supported' && h.experimentIds.length <= 1) {
      fallacies.push({ code: 'survival_bias', description: HypothesisStore.FALLACIES.survival_bias, severity: 'warn' });
    }

    return fallacies;
  }

  /** Run fallacies detection across all active hypotheses and return a report. */
  auditFallacies(): Record<string, Array<{ code: string; description: string; severity: 'warn' | 'error' }>> {
    const report: Record<string, Array<{ code: string; description: string; severity: 'warn' | 'error' }>> = {};
    for (const h of this.list()) {
      const fallacies = this.detectFallacies(h.id);
      if (fallacies.length > 0) {
        report[h.label] = fallacies;
      }
    }
    return report;
  }
}

let _hstore: HypothesisStore | null = null;
export function getHypothesisStore(): HypothesisStore {
  if (!_hstore) _hstore = new HypothesisStore();
  return _hstore;
}
