import type {
  ChatRequest,
  ProviderConnection,
  UnifiedMessage,
  WorkflowContext,
  WorkflowDefinition,
  WorkflowEvent,
} from '@nexus-ai/shared';
import type { HarnessEngine } from '../engine/HarnessEngine.js';

const MAX_STEPS = 50;

// ── Budget tracking (OMC-style DSL) ──────────────────────────

export interface TokenBudget {
  /** Total token target (null if no budget set). */
  readonly total: number | null;
  /** Tokens spent so far across all workflow steps. */
  spent(): number;
  /** Remaining budget (0 if exceeded). */
  remaining(): number;
}

class BudgetImpl implements TokenBudget {
  private _spent = 0;
  constructor(readonly total: number | null) {}
  spent(): number { return this._spent; }
  remaining(): number {
    if (this.total === null) return Infinity;
    return Math.max(0, this.total - this._spent);
  }
  add(tokens: number): void { this._spent += tokens; }
}

// ── Variable resolution ──────────────────────────────────────

function resolveVariables(
  template: string,
  variables: Record<string, string>,
  stepOutputs: Map<string, string>,
): string {
  return template.replace(/\$\{(\w+)\}/g, (_match, name: string) => {
    if (name in variables) return variables[name];
    if (stepOutputs.has(name)) return stepOutputs.get(name)!;
    return `\${${name}}`;
  });
}

function buildSystemMessage(
  workflow: WorkflowDefinition,
  stepOutputs: Map<string, string>,
): string {
  const parts: string[] = [
    `You are executing a workflow: "${workflow.name}"`,
    workflow.description,
  ];

  if (stepOutputs.size > 0) {
    parts.push('', '## Previous Step Outputs', '');
    for (const [stepId, output] of stepOutputs) {
      parts.push(`### ${stepId}`, output, '');
    }
  }

  return parts.join('\n');
}

function buildMessages(
  workflow: WorkflowDefinition,
  context: WorkflowContext,
  stepInstruction: string,
  stepOutputs: Map<string, string>,
): UnifiedMessage[] {
  const systemContent = buildSystemMessage(workflow, stepOutputs);

  return [
    {
      id: crypto.randomUUID(),
      sessionId: context.sessionId,
      role: 'system',
      content: systemContent,
      createdAt: new Date().toISOString(),
    },
    {
      id: crypto.randomUUID(),
      sessionId: context.sessionId,
      role: 'user',
      content: stepInstruction,
      createdAt: new Date().toISOString(),
    },
  ];
}

// ── WorkflowEngine ───────────────────────────────────────────

export class WorkflowEngine {
  private _logMessages: string[] = [];
  private _currentPhase: string | null = null;
  private _budget: BudgetImpl | null = null;

  constructor(private harnessEngine: HarnessEngine) {}

  // ── OMC-style DSL ──────────────────────────────────────────

  /** Set or get the token budget for this workflow run. */
  budget(total?: number): TokenBudget {
    if (total !== undefined) {
      this._budget = new BudgetImpl(total);
    }
    return this._budget ?? new BudgetImpl(null);
  }

  /** Emit a progress log message visible to the user. */
  log(message: string): void {
    this._logMessages.push(message);
  }

  /** Get all log messages emitted during this workflow run. */
  getLogs(): string[] {
    return [...this._logMessages];
  }

  /** Start a new phase group. Subsequent steps are grouped under this label. */
  phase(name: string): void {
    this._currentPhase = name;
    this._logMessages.push(`[phase] ${name}`);
  }

  /** Get the current phase name. */
  getCurrentPhase(): string | null {
    return this._currentPhase;
  }

  /** Check if budget is exhausted. */
  private checkBudget(): boolean {
    if (!this._budget) return true;
    return this._budget.remaining() > 0;
  }

  // ── Main execution ─────────────────────────────────────────

  async *execute(
    workflow: WorkflowDefinition,
    context: WorkflowContext,
    providers: ProviderConnection[],
    getApiKey: (providerId: string) => string,
  ): AsyncGenerator<WorkflowEvent> {
    this._logMessages = [];
    this._currentPhase = null;

    const steps = workflow.steps.slice(0, MAX_STEPS);

    if (workflow.steps.length > MAX_STEPS) {
      yield {
        type: 'workflow-error',
        error: `Workflow has ${workflow.steps.length} steps; maximum is ${MAX_STEPS}. Only the first ${MAX_STEPS} steps will execute.`,
      };
    }

    const stepOutputs = new Map<string, string>();

    for (const step of steps) {
      if (!this.checkBudget()) {
        yield { type: 'workflow-error', error: 'Token budget exhausted' };
        break;
      }

      const instruction = resolveVariables(
        step.instruction,
        context.variables,
        stepOutputs,
      );

      const messages = buildMessages(workflow, context, instruction, stepOutputs);

      const request: ChatRequest = {
        sessionId: context.sessionId,
        messages,
        providerId: context.providerId,
        modelId: context.modelId,
      };

      const phaseLabel = this._currentPhase ? `[${this._currentPhase}] ` : '';
      yield {
        type: 'step-start',
        stepId: step.id,
        instruction: `${phaseLabel}${instruction}`,
      };

      let stepText = '';
      let stepError: string | null = null;

      // Step timeout: 120s per step
      const stepTimeout = new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error(`Step "${step.id}" timed out after 120s`)), 120_000),
      );

      try {
        const streamIterable = this.harnessEngine.processStream(request, providers, getApiKey);

        let done = false;
        while (!done) {
          const result = await Promise.race([
            streamIterable.next().then(r => ({ type: 'stream' as const, value: r })),
            stepTimeout.catch(err => ({ type: 'timeout' as const, error: err })),
          ]);

          if (result.type === 'timeout') {
            stepError = result.error instanceof Error ? result.error.message : String(result.error);
            yield { type: 'step-error', stepId: step.id, error: stepError! };
            break;
          }

          const { value: next, done: isDone } = result.value;
          done = isDone ?? false;

          if (next) {
            const event = next.value;
            if (event.type === 'text-delta') {
              stepText += event.content;
            } else if (event.type === 'error') {
              stepError = event.error.message;
              yield { type: 'step-error', stepId: step.id, error: stepError! };
              break;
            } else if (event.type === 'done') {
              // Track token budget
              if (this._budget && event.usage) {
                this._budget.add(event.usage.totalTokens);
              }
            }
          }
        }
      } catch (err) {
        stepError = err instanceof Error ? err.message : String(err);
        yield { type: 'step-error', stepId: step.id, error: stepError };
      }

      // Record output even on error (for error isolation)
      if (stepText.length > 0) {
        stepOutputs.set(step.id, stepText);
        yield { type: 'step-output', stepId: step.id, output: stepText };
      } else if (stepError) {
        stepOutputs.set(step.id, `ERROR: ${stepError}`);
      }
    }

    // Build summary
    const summaryParts: string[] = [];
    for (const step of steps) {
      const output = stepOutputs.get(step.id);
      summaryParts.push(
        `## Step: ${step.id}\n**Expected**: ${step.expectedOutput}\n**Result**: ${output ?? '(no output or error)'}`,
      );
    }

    yield { type: 'workflow-done', summary: summaryParts.join('\n\n') };
  }

  /** Execute independent steps in parallel. Returns outputs keyed by step ID. */
  async executeParallel(
    workflow: WorkflowDefinition,
    context: WorkflowContext,
    providers: ProviderConnection[],
    getApiKey: (providerId: string) => string,
  ): Promise<Map<string, string>> {
    const outputs = new Map<string, string>();

    const results = await Promise.all(
      workflow.steps.map(async (step) => {
        const messages = buildMessages(workflow, context, step.instruction, new Map());
        const request: ChatRequest = {
          sessionId: context.sessionId, messages,
          providerId: context.providerId, modelId: context.modelId,
        };
        try {
          let text = '';
          for await (const event of this.harnessEngine.processStream(request, providers, getApiKey)) {
            if (event.type === 'text-delta') text += event.content;
            if (event.type === 'error') return { stepId: step.id, output: '', error: event.error.message };
            if (event.type === 'done' && this._budget && event.usage) {
              this._budget.add(event.usage.totalTokens);
            }
          }
          return { stepId: step.id, output: text, error: null };
        } catch (err) {
          return { stepId: step.id, output: '', error: err instanceof Error ? err.message : String(err) };
        }
      })
    );

    for (const r of results) {
      if (r) outputs.set(r.stepId, r.error ? `ERROR: ${r.error}` : r.output);
    }
    return outputs;
  }

  /** Execute items through a pipeline of stages. Stage N+1 starts as soon as item completes stage N. */
  async executePipeline<T>(
    items: T[],
    stages: Array<(item: T, prevResult?: string) => Promise<string>>,
  ): Promise<Array<{ item: T; results: string[] }>> {
    const results: Array<{ item: T; results: string[] }> = [];

    for (const item of items) {
      const itemResults: string[] = [];
      let prevResult: string | undefined;
      for (let i = 0; i < stages.length; i++) {
        try {
          this.log(`Pipeline item ${i + 1}/${stages.length}`);
          prevResult = await stages[i](item, prevResult);
          itemResults.push(prevResult);
        } catch (err) {
          itemResults.push(`ERROR: ${err instanceof Error ? err.message : String(err)}`);
          break;
        }
      }
      results.push({ item, results: itemResults });
    }

    return results;
  }
}

// ═══════════════════════════════════════════════════════════════
// Standalone DSL primitives (script sandbox compatible)
// ═══════════════════════════════════════════════════════════════

export interface AgentOpts {
  label?: string;
  phase?: string;
  schema?: object;
  model?: string;
  effort?: 'off' | 'quick' | 'deep' | 'research';
}
export type AgentFn = (prompt: string, opts?: AgentOpts) => Promise<any>;

export interface WorkflowRunResult {
  output: any;
  logs: string[];
  spentTokens: number;
}

/** Execute items through stages independently per item — NO barrier between stages.
 *  Item A can be in stage 3 while item B is in stage 1.
 *  Wall-clock = slowest single-item chain. */
export async function pipeline<T>(
  items: T[],
  ...stages: Array<(prev: any, item: T, index: number) => Promise<any>>
): Promise<(any | null)[]> {
  return Promise.all(
    items.map(async (item, index) => {
      let result: any = null;
      for (const stage of stages) {
        try { result = await stage(result, item, index); }
        catch { result = null; break; }
      }
      return result;
    })
  );
}

/** Execute tasks in parallel with a barrier — awaits all before returning.
 *  Throwing thunks resolve to null. */
export async function parallel<T>(thunks: Array<() => Promise<T>>): Promise<(T | null)[]> {
  return Promise.all(thunks.map(async (fn) => { try { return await fn(); } catch { return null; } }));
}

/** Run a script-based workflow in a sandbox with agent/parallel/pipeline/log/phase/budget available. */
export async function runWorkflow(
  script: string,
  agentFn: AgentFn,
  opts?: { budget?: number; args?: any },
): Promise<WorkflowRunResult> {
  let _spent = 0;
  const logs: string[] = [];
  const budgetTotal = opts?.budget ?? null;

  const sandbox = {
    agent: async (prompt: string, agentOpts?: AgentOpts) => {
      if (budgetTotal !== null && _spent >= budgetTotal) throw new Error('Budget exhausted');
      const result = await agentFn(prompt, agentOpts);
      _spent += 5000;
      return result;
    },
    parallel,
    pipeline,
    log: (msg: string) => { logs.push(msg); },
    phase: (_title: string) => {},
    budget: {
      total: budgetTotal,
      spent: () => _spent,
      remaining: () => budgetTotal !== null ? Math.max(0, budgetTotal - _spent) : Infinity,
    },
    args: opts?.args,
  };

  try {
    const fn = new Function(...Object.keys(sandbox), `return (async () => { ${script} })();`);
    const output = await fn(...Object.values(sandbox));
    return { output, logs, spentTokens: _spent };
  } catch (err) {
    logs.push(`Workflow error: ${err instanceof Error ? err.message : String(err)}`);
    return { output: null, logs, spentTokens: _spent };
  }
}

/** Loop until K consecutive rounds return nothing new. Default: 2 dry rounds, max 20 rounds. */
export async function loopUntilDry<T>(
  finder: () => Promise<T[]>,
  opts: { maxRounds?: number; dryRounds?: number; keyFn?: (item: T) => string } = {},
): Promise<T[]> {
  const maxRounds = opts.maxRounds ?? 20;
  const dryRounds = opts.dryRounds ?? 2;
  const keyFn = opts.keyFn ?? ((item: T) => JSON.stringify(item));
  const found: T[] = [];
  const seen = new Set<string>();
  let dry = 0;

  for (let round = 0; round < maxRounds; round++) {
    const batch = await finder();
    const fresh = batch.filter(f => !seen.has(keyFn(f)));
    if (fresh.length === 0) { dry++; if (dry >= dryRounds) break; }
    else { dry = 0; fresh.forEach(f => seen.add(keyFn(f))); found.push(...fresh); }
  }
  return found;
}
