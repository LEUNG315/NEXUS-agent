// AgentDispatcher — DAG-based parallel agent dispatch and lifecycle management
// Phase 10.1: Takes a dependency graph of tasks, dispatches nodes as their
// dependencies complete, manages spawn/await/cancel lifecycle.

import type { AgentConfig, AgentResult, AgentEvent, ProviderConnection, ActiveProvider } from '@nexus-ai/shared';
import type { AgentManager } from './AgentManager.js';
import type { HarnessEngine } from '../engine/HarnessEngine.js';

export interface TaskNode {
  id: string;
  description: string;
  agentType: string;
  dependsOn: string[];        // TaskNode IDs that must complete first
  context?: string;           // Additional context to inject
}

export interface TaskResult {
  nodeId: string;
  result: AgentResult | null;
  error?: string;
  durationMs: number;
}

export interface DispatchResult {
  results: TaskResult[];
  totalDurationMs: number;
  cancelled: boolean;
}

export class AgentDispatcher {
  private running: Map<string, AbortController> = new Map();

  constructor(
    private agentManager: AgentManager,
    private harnessEngine: HarnessEngine,
    private connections: ProviderConnection[],
    private getApiKey: (credId: string) => string,
    private activeProvider: ActiveProvider,
  ) {}

  /** Execute a DAG of tasks. Dispatches nodes as their dependencies resolve.
   *  Parallel nodes run concurrently; dependent nodes wait for predecessors. */
  async dispatch(
    tasks: TaskNode[],
    opts?: { timeoutMs?: number; onProgress?: (nodeId: string, status: string) => void },
  ): Promise<DispatchResult> {
    const startTime = Date.now();
    const results = new Map<string, TaskResult>();
    const completed = new Set<string>();
    let cancelled = false;
    const timeoutMs = opts?.timeoutMs ?? 300_000;

    // Build dependency graph
    const remaining = new Set(tasks.map(t => t.id));
    const nodeMap = new Map(tasks.map(t => [t.id, t]));

    while (remaining.size > 0) {
      // Find nodes whose dependencies are all satisfied
      const ready = Array.from(remaining).filter(id => {
        const node = nodeMap.get(id);
        if (!node) return false;
        return node.dependsOn.every(dep => completed.has(dep));
      });

      if (ready.length === 0) {
        // Circular dependency or all remaining nodes have unsatisfied deps
        const unresolvable = Array.from(remaining).join(', ');
        throw new Error(`Unresolvable dependencies: ${unresolvable}`);
      }

      // Dispatch all ready nodes in parallel
      const batch = ready.map(nodeId => this.executeNode(nodeId, nodeMap, results, completed, opts));
      await Promise.all(batch);

      // Remove completed from remaining
      for (const id of ready) {
        remaining.delete(id);
      }

      // Check for cancellation
      if (this.running.size === 0 && remaining.size > 0) {
        cancelled = true;
        break;
      }
    }

    return {
      results: Array.from(results.values()),
      totalDurationMs: Date.now() - startTime,
      cancelled,
    };
  }

  private async executeNode(
    nodeId: string,
    nodeMap: Map<string, TaskNode>,
    results: Map<string, TaskResult>,
    completed: Set<string>,
    opts?: { onProgress?: (nodeId: string, status: string) => void },
  ): Promise<void> {
    const node = nodeMap.get(nodeId);
    if (!node) return;

    opts?.onProgress?.(nodeId, 'running');
    const start = Date.now();

    // Build context from dependencies' results
    const depContext = node.dependsOn
      .map(depId => {
        const depResult = results.get(depId);
        if (!depResult?.result) return null;
        return `[${depId}]: ${depResult.result.output?.slice(0, 500) ?? '(no output)'}`;
      })
      .filter(Boolean)
      .join('\n');

    const prompt = depContext
      ? `Context from previous tasks:\n${depContext}\n\nYour task: ${node.description}`
      : node.description;

    const config: AgentConfig = {
      type: node.agentType as AgentConfig['type'],
      prompt,
    };

    try {
      const abortController = new AbortController();
      this.running.set(nodeId, abortController);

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
      const result: TaskResult = {
        nodeId,
        result: doneEvent ? (doneEvent as { type: 'agent-done'; result: AgentResult }).result : null,
        durationMs: Date.now() - start,
      };
      results.set(nodeId, result);
      completed.add(nodeId);
      opts?.onProgress?.(nodeId, 'done');
    } catch (err) {
      results.set(nodeId, {
        nodeId,
        result: null,
        error: err instanceof Error ? err.message : String(err),
        durationMs: Date.now() - start,
      });
      opts?.onProgress?.(nodeId, 'error');
    } finally {
      this.running.delete(nodeId);
    }
  }

  /** Cancel a running task node. */
  cancelNode(nodeId: string): boolean {
    const controller = this.running.get(nodeId);
    if (!controller) return false;
    controller.abort();
    return true;
  }

  /** Cancel all running tasks. */
  cancelAll(): void {
    for (const [id, controller] of this.running) {
      controller.abort();
    }
    this.running.clear();
  }

  /** Check if any tasks are currently running. */
  get isRunning(): boolean {
    return this.running.size > 0;
  }

  /** Get IDs of currently running tasks. */
  get runningNodes(): string[] {
    return Array.from(this.running.keys());
  }
}
