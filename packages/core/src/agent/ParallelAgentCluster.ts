// ParallelAgentCluster — detect parallelizable subtasks and execute them concurrently
// Phase 10.2: Enhances the Agent tool with automatic parallelism detection.
// Each subtask gets its own agent; results are merged when all complete.

import type { AgentConfig, AgentResult, AgentEvent, ProviderConnection, ActiveProvider } from '@nexus-ai/shared';
import type { AgentManager } from './AgentManager.js';
import type { HarnessEngine } from '../engine/HarnessEngine.js';

export interface Subtask {
  id: string;
  description: string;
  agentType: string;
  /** Files/scope this subtask is responsible for. Used for conflict detection. */
  scope?: string[];
}

export interface ClusterResult {
  subtaskId: string;
  agentType: string;
  result: AgentResult | null;
  error?: string;
  durationMs: number;
}

export interface ClusterRunResult {
  results: ClusterResult[];
  mergedOutput: string;
  totalDurationMs: number;
  parallelism: number;
}

export class ParallelAgentCluster {
  constructor(
    private agentManager: AgentManager,
    private harnessEngine: HarnessEngine,
    private connections: ProviderConnection[],
    private getApiKey: (credId: string) => string,
    private activeProvider: ActiveProvider,
  ) {}

  /** Detect whether a set of subtasks can run in parallel.
   *  Subtasks with overlapping scopes may conflict — run those sequentially. */
  detectParallelism(subtasks: Subtask[]): { parallel: Subtask[][]; sequential: Subtask[] } {
    const parallel: Subtask[][] = [];
    const sequential: Subtask[] = [];
    const currentBatch: Subtask[] = [];
    const seenScopes = new Set<string>();

    for (const task of subtasks) {
      const hasScopeConflict = task.scope?.some(s => seenScopes.has(s));
      if (hasScopeConflict && currentBatch.length > 0) {
        parallel.push([...currentBatch]);
        currentBatch.length = 0;
        seenScopes.clear();
        sequential.push(task);
      } else if (!task.scope || task.scope.length === 0) {
        // No scope defined — safe to parallelize
        currentBatch.push(task);
        task.scope?.forEach(s => seenScopes.add(s));
      } else {
        currentBatch.push(task);
        task.scope?.forEach(s => seenScopes.add(s));
      }
    }

    if (currentBatch.length > 0) {
      parallel.push(currentBatch);
    }

    return { parallel, sequential };
  }

  /** Run all subtasks, parallelizing where possible. */
  async run(
    subtasks: Subtask[],
    opts?: { maxConcurrency?: number },
  ): Promise<ClusterRunResult> {
    const startTime = Date.now();
    const maxConcurrency = opts?.maxConcurrency ?? 6;
    const allResults: ClusterResult[] = [];

    const { parallel, sequential } = this.detectParallelism(subtasks);

    // Run parallel batches
    for (const batch of parallel) {
      // Cap concurrency within each batch
      const chunks = this.chunkArray(batch, maxConcurrency);
      for (const chunk of chunks) {
        const spawns = chunk.map(task => this.runSubtask(task));
        const results = await Promise.all(spawns);
        allResults.push(...results);
      }
    }

    // Run sequential tasks one at a time
    for (const task of sequential) {
      const result = await this.runSubtask(task);
      allResults.push(result);
    }

    // Merge all outputs
    const mergedOutput = this.mergeOutputs(allResults);

    return {
      results: allResults,
      mergedOutput,
      totalDurationMs: Date.now() - startTime,
      parallelism: parallel.flat().length,
    };
  }

  /** Run subtasks concurrently with a barrier — all must complete. */
  async runConcurrently(
    subtasks: Subtask[],
    opts?: { maxConcurrency?: number },
  ): Promise<ClusterResult[]> {
    const maxConcurrency = opts?.maxConcurrency ?? 6;
    const results: ClusterResult[] = [];
    const chunks = this.chunkArray(subtasks, maxConcurrency);

    for (const chunk of chunks) {
      const batch = await Promise.all(chunk.map(task => this.runSubtask(task)));
      results.push(...batch);
    }

    return results;
  }

  private async runSubtask(task: Subtask): Promise<ClusterResult> {
    const start = Date.now();
    const config: AgentConfig = {
      type: task.agentType as AgentConfig['type'],
      prompt: task.description,
    };

    try {
      const events: AgentEvent[] = [];
      for await (const event of this.agentManager.spawn(
        config,
        this.connections,
        this.getApiKey,
        this.activeProvider,
        this.harnessEngine,
      )) {
        events.push(event);
      }

      const doneEvent = events.find(e => e.type === 'agent-done');
      return {
        subtaskId: task.id,
        agentType: task.agentType,
        result: doneEvent ? (doneEvent as { type: 'agent-done'; result: AgentResult }).result : null,
        durationMs: Date.now() - start,
      };
    } catch (err) {
      return {
        subtaskId: task.id,
        agentType: task.agentType,
        result: null,
        error: err instanceof Error ? err.message : String(err),
        durationMs: Date.now() - start,
      };
    }
  }

  private mergeOutputs(results: ClusterResult[]): string {
    const parts: string[] = [];
    for (const r of results) {
      if (r.error) {
        parts.push(`[${r.subtaskId} (${r.agentType})] ERROR: ${r.error}`);
      } else if (r.result?.output) {
        parts.push(`[${r.subtaskId} (${r.agentType})] ${r.result.output.slice(0, 1000)}`);
      } else {
        parts.push(`[${r.subtaskId} (${r.agentType})] No output`);
      }
    }
    return parts.join('\n\n---\n\n');
  }

  private chunkArray<T>(arr: T[], size: number): T[][] {
    const chunks: T[][] = [];
    for (let i = 0; i < arr.length; i += size) {
      chunks.push(arr.slice(i, i + size));
    }
    return chunks;
  }
}
