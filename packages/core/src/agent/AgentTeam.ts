// AgentTeam — multi-agent coordination with scheduling strategies
// Ported from open-claude-code agents/teams.mjs pattern.
// Phase 19: Added skill-match, load-balance, priority-chain strategies,
// timeout circuit breakers, result dedup, and auto-deep-dive.
import type { AgentConfig, AgentEvent, AgentResult, ProviderConnection, ActiveProvider, UnifiedMessage } from '@nexus-ai/shared';
import type { AgentManager } from './AgentManager.js';
import type { HarnessEngine } from '../engine/HarnessEngine.js';

export interface TeamConfig {
  name: string;
  agents: AgentConfig[];
  coordinator?: AgentConfig;
}

export interface Team {
  id: string;
  name: string;
  agents: Array<{ config: AgentConfig; agentId?: string }>;
  status: 'idle' | 'running' | 'done' | 'error';
}

export type SchedulingStrategy = 'skill-match' | 'load-balance' | 'priority-chain';

export interface ScheduleOptions {
  strategy?: SchedulingStrategy;
  timeoutMs?: number;       // per-agent timeout (default 5 min)
  deduplicate?: boolean;    // merge similar results
  autoDeepDive?: boolean;   // spawn follow-up if results insufficient
  maxRounds?: number;       // max deep-dive rounds (default 2)
}

const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000; // 5 min

export class AgentTeam {
  private teams: Map<string, Team> = new Map();

  constructor(
    private agentManager: AgentManager,
    private harnessEngine: HarnessEngine,
    private connections: ProviderConnection[],
    private getApiKey: (credId: string) => string,
    private activeProvider: ActiveProvider,
  ) {}

  /** Create a new agent team. */
  createTeam(name: string, agents: AgentConfig[]): Team {
    const team: Team = {
      id: crypto.randomUUID(),
      name,
      agents: agents.map(config => ({ config })),
      status: 'idle',
    };
    this.teams.set(team.id, team);
    return team;
  }

  /** Decompose a task and execute it across the team in parallel. */
  async executeParallel(teamId: string, task: string): Promise<Array<{ config: AgentConfig; result: AgentResult | null }>> {
    const team = this.teams.get(teamId);
    if (!team) throw new Error(`Team not found: ${teamId}`);

    team.status = 'running';

    const promptPrefix = `[Team: ${team.name}] ${task}`;
    const spawns = team.agents.map(async ({ config }) => {
      const prompt = `${promptPrefix}\n\nYour role: ${config.type}. Focus on your specialty.`;
      const events: AgentEvent[] = [];
      try {
        for await (const event of this.agentManager.spawn(
          { ...config, prompt },
          this.connections,
          this.getApiKey,
          this.activeProvider,
          this.harnessEngine,
        )) {
          events.push(event);
        }
        const doneEvent = events.find(e => e.type === 'agent-done');
        return { config, result: doneEvent ? (doneEvent as { type: 'agent-done'; result: AgentResult }).result : null };
      } catch (err) {
        return { config, result: null };
      }
    });

    const results = await Promise.all(spawns);
    team.status = 'done';
    return results;
  }

  /** Execute with scheduling strategy, timeouts, dedup, and auto-deep-dive. */
  async execute(
    teamId: string,
    task: string,
    opts: ScheduleOptions = {},
  ): Promise<Array<{ config: AgentConfig; result: AgentResult | null }>> {
    const team = this.teams.get(teamId);
    if (!team) throw new Error(`Team not found: ${teamId}`);

    const strategy = opts.strategy ?? 'skill-match';
    const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const maxRounds = opts.maxRounds ?? 2;

    let results: Array<{ config: AgentConfig; result: AgentResult | null }>;

    switch (strategy) {
      case 'load-balance':
        results = await this.executeLoadBalanced(team, task, timeoutMs);
        break;
      case 'priority-chain':
        results = await this.executePriorityChain(team, task, timeoutMs);
        break;
      case 'skill-match':
      default:
        results = await this.executeSkillMatched(team, task, timeoutMs);
        break;
    }

    // Dedup: merge similar results
    if (opts.deduplicate) {
      results = this.deduplicateResults(results);
    }

    // Auto deep-dive: if too few meaningful results, spawn follow-up
    if (opts.autoDeepDive) {
      const meaningfulCount = results.filter(r => r.result?.output && r.result.output.length > 20).length;
      if (meaningfulCount < 2 && maxRounds > 0) {
        const refinedTask = `Previous investigation of "${task}" yielded limited results. Dig deeper: what was missed? What alternative approaches could work?`;
        const round2 = await this.execute(teamId, refinedTask, {
          ...opts,
          maxRounds: maxRounds - 1,
          strategy: 'skill-match',
        });
        results = [...results, ...round2];
      }
    }

    team.status = 'done';
    return results;
  }

  // ── Scheduling strategies ─────────────────────

  /** Skill-match: assign task to agents whose description matches the task best. */
  private async executeSkillMatched(
    team: Team,
    task: string,
    timeoutMs: number,
  ): Promise<Array<{ config: AgentConfig; result: AgentResult | null }>> {
    const taskLower = task.toLowerCase();

    // Score agents by description overlap with task
    const scored = team.agents.map(({ config }) => {
      const descWords = new Set(config.type.toLowerCase().split(/\s+/));
      const taskWords = taskLower.split(/\s+/);
      const score = taskWords.filter(w => descWords.has(w)).length;
      return { config, score };
    });

    // Sort by relevance score descending, include all agents
    scored.sort((a, b) => b.score - a.score);

    const spawns = scored.map(({ config }) => () =>
      this.spawnWithTimeout(config, task, timeoutMs)
    );

    return Promise.all(spawns.map(fn => fn()));
  }

  /** Load-balance: distribute task evenly, all agents get a chunk. */
  private async executeLoadBalanced(
    team: Team,
    task: string,
    timeoutMs: number,
  ): Promise<Array<{ config: AgentConfig; result: AgentResult | null }>> {
    const total = team.agents.length;
    if (total <= 1) return this.executeSkillMatched(team, task, timeoutMs);

    const spawns = team.agents.map(({ config }, i) => () => {
      const chunkPrompt = `[Part ${i + 1}/${total}] ${task}\n\nFocus on your portion of this task. Be concise and specific.`;
      return this.spawnWithTimeout(config, chunkPrompt, timeoutMs);
    });

    return Promise.all(spawns.map(fn => fn()));
  }

  /** Priority-chain: execute agents sequentially by dependency chain. */
  private async executePriorityChain(
    team: Team,
    task: string,
    timeoutMs: number,
  ): Promise<Array<{ config: AgentConfig; result: AgentResult | null }>> {
    const results: Array<{ config: AgentConfig; result: AgentResult | null }> = [];
    let accumulatedContext = task;

    for (const { config } of team.agents) {
      const prompt = `Previous findings:\n${accumulatedContext.slice(0, 1000)}\n\nYour role (${config.type}): build on these findings. What else needs investigation?`;
      const spawnResult = await this.spawnWithTimeout(config, prompt, timeoutMs);
      results.push(spawnResult);

      if (spawnResult.result?.output) {
        accumulatedContext += `\n[${config.type}] found: ${spawnResult.result.output.slice(0, 300)}`;
      }
    }

    return results;
  }

  // ── Timeout circuit breaker ───────────────────

  private async spawnWithTimeout(
    config: AgentConfig,
    prompt: string,
    timeoutMs: number,
  ): Promise<{ config: AgentConfig; result: AgentResult | null }> {
    const events: AgentEvent[] = [];
    let timedOut = false;

    try {
      const timeout = new Promise<never>((_, reject) => {
        setTimeout(() => { timedOut = true; reject(new Error('AGENT_TIMEOUT')); }, timeoutMs);
      });

      const spawnTask = async () => {
        for await (const event of this.agentManager.spawn(
          { ...config, prompt },
          this.connections,
          this.getApiKey,
          this.activeProvider,
          this.harnessEngine,
        )) {
          events.push(event);
        }
      };

      await Promise.race([spawnTask(), timeout]);
    } catch (err) {
      if (timedOut) {
        return {
          config,
          result: {
            agentId: 'timeout',
            type: config.type,
            output: `[TIMEOUT after ${timeoutMs}ms] Agent did not complete in time.`,
            toolCalls: 0,
            tokensUsed: 0,
            cost: 0,
            duration: timeoutMs,
          },
        };
      }
      return { config, result: null };
    }

    const doneEvent = events.find(e => e.type === 'agent-done');
    return {
      config,
      result: doneEvent ? (doneEvent as { type: 'agent-done'; result: AgentResult }).result : null,
    };
  }

  // ── Result dedup ──────────────────────────────

  private deduplicateResults(
    results: Array<{ config: AgentConfig; result: AgentResult | null }>,
  ): Array<{ config: AgentConfig; result: AgentResult | null }> {
    const deduped: Array<{ config: AgentConfig; result: AgentResult | null }> = [];
    const seen = new Set<string>();

    for (const r of results) {
      if (!r.result?.output) {
        deduped.push(r);
        continue;
      }

      const key = this.normalizeForDedup(r.result.output);
      if (seen.has(key)) {
        // Merge: annotate that multiple agents found the same thing
        const existing = deduped.find(d => d.result?.output && this.normalizeForDedup(d.result.output) === key);
        if (existing?.result) {
          existing.result.output += `\n[Also confirmed by: ${r.config.type}]`;
        }
        continue;
      }

      seen.add(key);
      deduped.push(r);
    }

    return deduped;
  }

  private normalizeForDedup(output: string): string {
    return output
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .replace(/[^a-z0-9 ]/g, '')
      .trim()
      .slice(0, 200);
  }

  // ── Coordination ──────────────────────────────

  /** Coordinate exec: assign task, collect results, synthesize with coordinator. */
  async coordinate(teamId: string, task: string): Promise<{ results: Array<{ config: AgentConfig; result: AgentResult | null }>; synthesis?: string }> {
    const parallelResults = await this.executeParallel(teamId, task);

    const team = this.teams.get(teamId);
    if (!team?.agents[0]) return { results: parallelResults };

    const summaryText = parallelResults
      .filter(r => r.result)
      .map(r => `[${r.config.type}]: ${r.result!.output?.slice(0, 500) ?? '(no output)'}`)
      .join('\n\n');

    const coordConfig: AgentConfig = {
      type: 'general-purpose',
      prompt: `Synthesize the findings from a team of agents working on: "${task}"\n\nAgent outputs:\n${summaryText}\n\nProvide a concise summary of findings, agreements, disagreements, and actionable next steps.`,
    };

    let synthesis = '';
    try {
      for await (const event of this.agentManager.spawn(
        coordConfig, this.connections, this.getApiKey, this.activeProvider, this.harnessEngine,
      )) {
        if (event.type === 'agent-delta') synthesis += event.content;
      }
    } catch { /* synthesis is best-effort */ }

    return { results: parallelResults, synthesis };
  }

  /** Broadcast a message to all agents in a team. */
  async broadcast(teamId: string, message: string): Promise<void> {
    const team = this.teams.get(teamId);
    if (!team) throw new Error(`Team not found: ${teamId}`);

    for (const { config } of team.agents) {
      void this.agentManager.spawn(
        { ...config, prompt: `[Broadcast from team ${team.name}]: ${message}` },
        this.connections, this.getApiKey, this.activeProvider, this.harnessEngine,
      );
    }
  }

  getTeam(teamId: string): Team | undefined {
    return this.teams.get(teamId);
  }

  listTeams(): Team[] {
    return Array.from(this.teams.values());
  }
}
