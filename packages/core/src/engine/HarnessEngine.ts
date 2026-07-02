import type {
  ChatRequest,
  HarnessStreamEvent,
  ProviderConnection,
  UnifiedMessage,
  ToolCall,
} from '@nexus-ai/shared';
import { HarnessError, HarnessErrorCode, READ_ONLY_TOOL_NAMES } from '@nexus-ai/shared';
import type { ProviderFactory } from '../providers/ProviderFactory.js';
import type { ContextAssembler } from './ContextAssembler.js';
import type { Router, RoutingResult } from './Router.js';
import type { UsageTracker } from '../policy/UsageTracker.js';
import type { ToolExecutor } from '../tools/ToolExecutor.js';
import type { HookManager } from '../hooks/HookManager.js';
import type { FallbackManager } from '../policy/FallbackManager.js';
import type { RateLimiter } from '../policy/RateLimiter.js';
import { getMetricsCollector } from '../policy/MetricsCollector.js';
import { getAuditLogger } from '../security/AuditLogger.js';
import { getCacheBreakDetector } from './CacheBreakDetector.js';

// Read-only tools — single source of truth from shared/constants/tools.ts.
// Imported via @nexus-ai/shared. Partition and speculative execution use this set.

const MAX_TOOL_ROUNDS_DEFAULT = 10;
const DEFAULT_OUTPUT_BUDGET = 8192;
const MAX_OUTPUT_BUDGET = 65536;

// ── Retry helpers ──────────────────────────────────────────

function sleep(ms: number): Promise<void> { return new Promise(r => setTimeout(r, ms)); }
function jitter(maxMs = 500): number { return Math.floor(Math.random() * maxMs); }

export interface RetryConfig {
  maxRetries: number;
  baseDelayMs: number;
  maxDelayMs: number;
}

const DEFAULT_RETRY: RetryConfig = { maxRetries: 3, baseDelayMs: 1000, maxDelayMs: 30000 };

function isRecoverable(err: unknown): boolean {
  if (err instanceof HarnessError) return err.recoverable === true;
  // Network errors, stream disconnects, and AbortErrors should trigger retry
  if (err instanceof TypeError) return true; // fetch() network errors
  if (err instanceof Error && err.name === 'AbortError') return true;
  if (err && typeof err === 'object' && 'type' in err && (err as any).type === 'error') return true;
  return false;
}

/** Merge duplicate tool outputs so the model doesn't see N copies of the same result.
 *  Uses toolCallId in the key to avoid collapsing results from different tool calls
 *  that happen to produce identical output (which would break OpenAI's
 *  requirement that every tool_call have a corresponding tool_result message). */
function deduplicateToolResults(results: Array<{ toolCallId: string; output: string; error?: string }>): Array<{ toolCallId: string; output: string; error?: string }> {
  const seen = new Map<string, { first: typeof results[0]; count: number }>();
  const order: string[] = [];
  for (const r of results) {
    // Include toolCallId prefix so different tool calls with the same output are never collapsed
    const contentFingerprint = (r.output || r.error || '').slice(0, 100);
    const key = r.toolCallId.slice(0, 8) + '::' + contentFingerprint;
    const existing = seen.get(key);
    if (existing) {
      existing.count++;
    } else {
      seen.set(key, { first: r, count: 1 });
      order.push(key);
    }
  }
  return order.map(key => {
    const { first, count } = seen.get(key)!;
    if (count > 1) {
      return { ...first, output: `${first.output}\n\n[${count} tools returned the same output — deduplicated]` };
    }
    return first;
  });
}

export interface ConfirmationHandler {
  requestConfirmation(toolCall: ToolCall): Promise<boolean>;
}

export class HarnessEngine {
  private retryConfig: RetryConfig;
  private fallbackMgr?: FallbackManager;
  private rateLimiter?: RateLimiter;
  private abortSignal?: AbortSignal;
  /** Per-execution tool whitelist (enforced at tool execution layer for agent isolation). */
  private activeToolWhitelist?: Set<string>;
  /** Per-agent MCP server scope (server names to restrict to). */
  private activeMcpServers?: Set<string>;
  /** Current traceId for span linkage. */
  private activeTraceId?: string;
  /** Max tool rounds per request. Configurable via constructor opts. */
  private maxToolRounds: number = MAX_TOOL_ROUNDS_DEFAULT;

  constructor(
    private providerFactory: ProviderFactory,
    private contextAssembler: ContextAssembler,
    private router: Router,
    private usageTracker: UsageTracker,
    private toolExecutor?: ToolExecutor,
    private confirmationHandler?: ConfirmationHandler,
    private hookManager?: HookManager,
    opts?: { retry?: Partial<RetryConfig>; fallbackManager?: FallbackManager; rateLimiter?: RateLimiter; abortSignal?: AbortSignal; maxToolRounds?: number; reproducibleSeed?: number },
  ) {
    this.retryConfig = { ...DEFAULT_RETRY, ...opts?.retry };
    this.fallbackMgr = opts?.fallbackManager;
    this.rateLimiter = opts?.rateLimiter;
    this.abortSignal = opts?.abortSignal;
    if (opts?.maxToolRounds !== undefined) this.maxToolRounds = opts.maxToolRounds;
  }

  setPermissionMode(mode: import('../tools/ToolPermissionManager.js').PermissionMode): void {
    this.toolExecutor?.setPermissionMode(mode);
  }

  async *processStream(
    request: ChatRequest,
    connections: ProviderConnection[],
    getApiKey: (credentialId: string) => string,
    runOpts?: { toolWhitelist?: string[]; mcpServers?: string[] },
  ): AsyncGenerator<HarnessStreamEvent> {
    if (runOpts?.toolWhitelist && runOpts.toolWhitelist.length > 0) {
      this.activeToolWhitelist = new Set(runOpts.toolWhitelist);
    } else {
      this.activeToolWhitelist = undefined;
    }
    // Store MCP server scope for filtering MCP tools per agent
    if (runOpts?.mcpServers) {
      this.activeMcpServers = new Set(runOpts.mcpServers);
    } else {
      this.activeMcpServers = undefined;
    }
    // Inject traceId into tool executor for cross-layer audit linkage
    const traceId = crypto.randomUUID();
    if (this.toolExecutor) (this.toolExecutor as any).traceId = traceId;
    this.activeTraceId = traceId;

    // ── Reproducible execution: lock non-deterministic parameters ──
    if (request.reproducible) {
      request.temperature = request.temperature ?? 0;
      request.effort = request.effort ?? 'off'; // no thinking variance
      // Lock tool versions via a version hash of all registered tools
      const toolRegistry = this.toolExecutor?.getToolRegistry?.();
      if (toolRegistry) {
        const toolVersions = toolRegistry.list().map(t => `${t.definition.name}@${JSON.stringify(t.definition).length}`);
        (request as any)._toolVersionHash = [...toolVersions].sort().join('|');
      }
      if (!(request as any)._seed) (request as any)._seed = Date.now() % 100000;
    }

    // ── Cost cap: check experiment budget before starting ──
    if (request.costCap !== undefined || request.experimentBudget) {
      this._checkCostCap(request, traceId);
    }

    // Start root interaction span for this request
    const audit = getAuditLogger();
    const rootSpanId = audit.startSpan(`interaction`, 'interaction', traceId, undefined, {
      sessionId: request.sessionId ?? '',
      modelId: request.modelId ?? '',
      reproducible: request.reproducible ? 'locked' : 'free',
      costCap: request.costCap?.toString() ?? 'none',
    });
    void this.hookManager?.fireEvent('SessionStart', { sessionId: request.sessionId });
    try {
      yield* this.processStreamInternal(request, connections, getApiKey, 0, null, traceId);
      audit.endSpan(rootSpanId, 'ok');
    } catch (err) {
      audit.endSpan(rootSpanId, 'error', { error: err instanceof Error ? err.message : String(err) });
      throw err;
    } finally {
      if (this.toolExecutor) (this.toolExecutor as any).traceId = undefined;
      this.activeTraceId = undefined;
      void this.hookManager?.fireEvent('SessionEnd', { sessionId: request.sessionId });
      // ── Stop hook verification ──
      if (this.hookManager) {
        this.hookManager.stopHook(request.sessionId).then(result => {
          if (!result.approved) {
            getAuditLogger().logError(`Stop hook blocked: ${result.reason ?? 'no reason given'}`, 'stop-hook', request.sessionId, traceId);
          }
        });
      }
    }
  }

  /** Check cost cap before tool round execution. */
  private _checkCostCap(request: ChatRequest, traceId: string): void {
    if (!request.costCap && !request.experimentBudget) return;
    const stats = this.usageTracker.getSessionStats ? this.usageTracker.getSessionStats(request.sessionId) : null;
    if (stats && request.costCap && (stats.totalCost ?? 0) >= request.costCap) {
      throw new HarnessError(HarnessErrorCode.UNKNOWN,
        `Cost cap exceeded: $${(stats.totalCost ?? 0).toFixed(4)} >= $${request.costCap}`,
        { statusCode: 402, recoverable: false });
    }
    if (request.experimentBudget) {
      const budgetStats = this.usageTracker.getBudgetStats ? this.usageTracker.getBudgetStats(request.experimentBudget) : null;
      if (budgetStats && budgetStats.spent >= budgetStats.limit) {
        throw new HarnessError(HarnessErrorCode.UNKNOWN,
          `Experiment budget exhausted: $${budgetStats.spent.toFixed(2)} / $${budgetStats.limit.toFixed(2)}`,
          { statusCode: 402, recoverable: false });
      }
    }
  }

  private async *processStreamInternal(
    request: ChatRequest,
    connections: ProviderConnection[],
    getApiKey: (credentialId: string) => string,
    round: number,
    fallbackModelId: string | null,
    traceId: string,
  ): AsyncGenerator<HarnessStreamEvent> {
    // Check abort signal at each tool round boundary
    if (this.abortSignal?.aborted) {
      yield { type: 'error' as const, error: new HarnessError(HarnessErrorCode.UNKNOWN, 'Request aborted', { statusCode: 499, recoverable: false }) };
      return;
    }

    if (round >= this.maxToolRounds) {
      yield { type: 'error', error: new HarnessError(HarnessErrorCode.UNKNOWN, 'Maximum tool call rounds exceeded', { statusCode: 500, recoverable: false }) };
      return;
    }

    // 1. Assemble context (Insert-then-Compress: record user input, consume idle-compacted messages)
    let enrichedRequest: ChatRequest;
    try {
      this.contextAssembler.recordUserInput();
      // Pass layered tool definitions for cache optimization
      const toolRegistry = this.toolExecutor?.getToolRegistry?.();
      const layeredTools = toolRegistry?.getLayeredDefinitions?.();
      enrichedRequest = await this.contextAssembler.assemble(request, {
        highFreqTools: layeredTools?.highFreq,
        lowFreqTools: layeredTools?.lowFreq,
      });

      // Propagate abort signal + reproducible mode to providers
      if (this.abortSignal) (enrichedRequest as any).signal = this.abortSignal;
      if (request.reproducible) (enrichedRequest as any).reproducible = true;

      // Phase 1 cache break detection: snapshot key dimensions before request
      const breakDetector = getCacheBreakDetector();
      breakDetector.snapshot({
        prefixHash: enrichedRequest.prefixHash ?? '',
        toolCount: (layeredTools?.highFreq?.length ?? 0) + (layeredTools?.lowFreq?.length ?? 0),
        toolNames: [
          ...(layeredTools?.highFreq?.map(t => t.name) ?? []),
          ...(layeredTools?.lowFreq?.map(t => t.name) ?? []),
        ],
        modelId: enrichedRequest.modelId,
        claudeMdContent: enrichedRequest.systemPrompt,
        planMode: request.planMode,
        thinkingEffort: request.effort,
        sessionId: request.sessionId,
        messageCount: request.messages.length,
        skillPrompt: request.skillPrompt,
        highFreqToolCount: layeredTools?.highFreq?.length ?? 0,
      });
      // Notify caller when compaction occurred
      const compactionResult = this.contextAssembler.getCompactionResult();
      if (compactionResult.compacted) {
        yield {
          type: 'context-compacted',
          result: {
            level: compactionResult.level,
            preTokens: compactionResult.preTokens,
            postTokens: compactionResult.postTokens,
            compactCount: compactionResult.compactCount,
          },
        };
      }
    } catch (err) {
      yield { type: 'error', error: new HarnessError(HarnessErrorCode.UNKNOWN, `Context assembly failed: ${err instanceof Error ? err.message : String(err)}`, { statusCode: 500, recoverable: false }) };
      return;
    }

    // 2. Select provider
    let connectionConfig: ProviderConnection;
    try {
      connectionConfig = this.router.selectProvider(enrichedRequest.providerId, connections);
    } catch (err) {
      yield { type: 'error', error: err instanceof HarnessError ? err : new HarnessError(HarnessErrorCode.PROVIDER_NOT_FOUND, `Failed to select provider: ${err instanceof Error ? err.message : String(err)}`, { statusCode: 404, recoverable: false }) };
      return;
    }

    // 3. Get API key
    let apiKey: string;
    try {
      apiKey = getApiKey(enrichedRequest.credentialId ?? connectionConfig.id);
    } catch (err) {
      yield { type: 'error', error: new HarnessError(HarnessErrorCode.PROVIDER_AUTH_ERROR, `Failed to get API key: ${err instanceof Error ? err.message : String(err)}`, { statusCode: 401, recoverable: false }) };
      return;
    }
    if (!apiKey) {
      yield { type: 'error', error: new HarnessError(HarnessErrorCode.PROVIDER_AUTH_ERROR, `API key not available for: ${connectionConfig.id}`, { statusCode: 401, recoverable: false }) };
      return;
    }

    // 4. Model selection with fallback support + semantic routing
    let modelId = fallbackModelId ?? enrichedRequest.modelId;
    let routingResult: RoutingResult;
    if (this.router.getStrategy() === 'smart') {
      // Classify intent for smart routing, then select model by intent
      const intent = await this.router.classifyIntent(enrichedRequest.messages as Array<{ role: string; content: string }>);
      routingResult = this.router.selectModelWithIntent(connectionConfig, { ...enrichedRequest, modelId }, intent);
    } else {
      routingResult = this.router.selectModel(connectionConfig, { ...enrichedRequest, modelId });
    }
    modelId = routingResult.model.id;

    // 5. Rate limit check — per-model tracking
    if (this.rateLimiter) {
      // Apply per-model rate limiting before global check
      const modelKey = `${connectionConfig.id}:${modelId}`;
      while (!this.rateLimiter.allowModelRequest(modelKey)) {
        if (this.abortSignal?.aborted) {
          yield { type: 'error', error: new HarnessError(HarnessErrorCode.UNKNOWN, 'Request aborted while waiting for rate limiter', { statusCode: 499, recoverable: false }) };
          return;
        }
        await sleep(200);
      }
      this.rateLimiter.recordModelRequest(modelKey);
      if (this.rateLimiter.getModelStats) {
        const modelStats = this.rateLimiter.getModelStats(modelKey);
        getAuditLogger().logPermission(`rate_limit:${modelKey}`, `qps=${modelStats?.currentQps?.toFixed(1)}`, enrichedRequest.sessionId, traceId);
      }
    }

    // ── Cost-aware downgrade: if budget >80% spent, switch to cheaper model ──
    if ((enrichedRequest as any).costCap || (enrichedRequest as any).experimentBudget) {
      const stats = this.usageTracker.getSessionStats ? this.usageTracker.getSessionStats(request.sessionId) : null;
      const costCap = (enrichedRequest as any).costCap as number | undefined;
      if (stats && costCap && stats.totalCost >= costCap * 0.8) {
        const cheaperModel = this.fallbackMgr?.getNextFallback(connectionConfig.id, modelId, connections);
        if (cheaperModel) {
          modelId = cheaperModel;
          const newRouting = this.router.selectModel(connectionConfig, { ...enrichedRequest, modelId });
          routingResult = newRouting;
          getAuditLogger().logCompaction(0, 0, `cost-downgrade:${modelId}→${cheaperModel}`, enrichedRequest.sessionId, traceId);
          yield { type: 'context-compacted', result: { level: `Cost downgrade: ${routingResult.model.name}`, preTokens: Math.round(stats.totalCost * 10000) / 10000, postTokens: 0, compactCount: 0 } };
        }
      }
    }

    // ── Slot reservation: default 8K output cap ──────────
    const outputBudget = enrichedRequest.maxTokens ?? DEFAULT_OUTPUT_BUDGET;

    // 6. Create provider and stream with retry
    const provider = this.providerFactory.create(connectionConfig, () => apiKey);
    const toolCalls: ToolCall[] = [];
    const specResults = new Map<string, Promise<{ toolCallId: string; output: string; error?: string; needsConfirmation?: boolean }>>();
    let assistantContent = '';
    let finalUsage = undefined;
    let retryAttempt = 0;
    let currentModelId = modelId;

    while (retryAttempt <= this.retryConfig.maxRetries) {
      if (this.abortSignal?.aborted) {
        yield { type: 'error', error: new HarnessError(HarnessErrorCode.UNKNOWN, 'Request aborted', { statusCode: 499, recoverable: false }) };
        return;
      }

      try {
        const streamRequest: ChatRequest = { ...enrichedRequest, modelId: currentModelId, maxTokens: outputBudget, effort: enrichedRequest.effort };

        for await (const event of provider.completeStream(streamRequest)) {
          // Check abort during stream — allows mid-response cancellation
          if (this.abortSignal?.aborted) {
            yield { type: 'error' as const, error: new HarnessError(HarnessErrorCode.UNKNOWN, 'Request aborted', { statusCode: 499, recoverable: false }) };
            return;
          }

          if (event.type === 'error') {
            // Check if recoverable → retry
            const err = event.error;
            if (retryAttempt < this.retryConfig.maxRetries && isRecoverable(err)) {
              retryAttempt++;
              const delay = Math.min(this.retryConfig.baseDelayMs * Math.pow(2, retryAttempt) + jitter(), this.retryConfig.maxDelayMs);
              await sleep(delay);
              // Try fallback model
              const nextModel = this.fallbackMgr?.getNextFallback(connectionConfig.id, currentModelId, connections);
              if (nextModel) {
                currentModelId = nextModel;
                const fbProvider = this.fallbackMgr?.findProviderForModel(nextModel, connections);
                if (fbProvider) connectionConfig = fbProvider;
              }
              break; // break inner for-await, retry outer while
            }
            // Non-recoverable: report error and yield
            if (err instanceof HarnessError && err.code === 'PROVIDER_RATE_LIMIT' && this.rateLimiter) {
              this.rateLimiter.reportRateLimit?.(60);
            }
            yield event;
            return;
          }

          if (event.type === 'tool-call-start') {
            toolCalls.push(event.toolCall);
            yield event;

            // Speculative execution: start read-only tools immediately during streaming
            // (from cc-source analysis — hides LLM latency for independent reads)
            if (READ_ONLY_TOOL_NAMES.has(event.toolCall.name) && this.toolExecutor) {
              const tc = event.toolCall;
              // Check hooks first
              if (this.hookManager) {
                this.hookManager.checkPreToolUse(tc.name, tc.arguments).then(block => {
                  if (block) {
                    void this.hookManager?.fireEvent('PostToolUseFailure', { toolName: tc.name, toolArgs: tc.arguments, error: `Blocked by hook ${block.hookId}` });
                  }
                });
              }
              // Fire speculative execution (non-blocking — result collected later)
              const specPromise = this.toolExecutor.execute(tc);
              specPromise.then(result => {
                if (!result.error) {
                  void this.hookManager?.fireEvent('PostToolUse', { toolName: tc.name, toolArgs: tc.arguments, toolResult: result.output });
                }
              });
              // Store the promise for collection at done event
              specResults.set(tc.id, specPromise);
            }
            continue;
          }


          if (event.type === 'thinking-delta') {
            yield event;
            continue;
          }

          if (event.type === 'text-delta') {
            assistantContent += event.content;
            yield event;
            // ── Output budget enforcement ──
            // Track cumulative output. Force-stop stream when exceeding budget.
            // This prevents runaway token generation on providers without native max_tokens support.
            if (assistantContent.length > outputBudget * 3) {
              yield { type: 'error' as const, error: new HarnessError(HarnessErrorCode.UNKNOWN, `Output budget exceeded (${assistantContent.length} chars > ${outputBudget * 3} char limit)`, { statusCode: 500, recoverable: false }) };
              return;
            }
            continue;
          }

          if (event.type === 'done') {
            finalUsage = event.usage;

            // Slot reservation: escalate output budget on length hit
            if (event.usage?.outputTokens && event.usage.outputTokens >= outputBudget * 0.9) {
              const escalatedRequest = { ...enrichedRequest, modelId: currentModelId, maxTokens: MAX_OUTPUT_BUDGET };
              // Continue with escalated budget in next round
              enrichedRequest = { ...enrichedRequest, maxTokens: MAX_OUTPUT_BUDGET };
            }

            // ── Partition algorithm: reads parallel, writes serial ──
            if (toolCalls.length > 0 && this.toolExecutor) {
              const toolResults = await this.executeToolPartition(toolCalls, specResults);

              // ── Execution degraded alert ──────────────────
              // When >50% of tools return errors (round > 1), yield a degradation event
              // so the TUI can alert the user that the model is struggling.
              const errorCount = toolResults.filter(r => r.error).length;
              if (round > 1 && toolResults.length > 0 && errorCount > toolResults.length / 2) {
                yield {
                  type: 'execution-degraded' as any,
                  errorCount, totalCount: toolResults.length,
                  message: `Tool execution degraded: ${errorCount}/${toolResults.length} tools failed this round.`,
                };
              }

              for (const tr of toolResults) {
                yield { type: 'tool-result', result: tr };
              }

              // ── Tool result dedup ──────────────────────────
              // Merge duplicate outputs (same content) from the same round.
              const dedupedResults = deduplicateToolResults(toolResults);

              const assistantMsg: UnifiedMessage = {
                id: crypto.randomUUID(), sessionId: enrichedRequest.sessionId,
                role: 'assistant', content: assistantContent, toolCalls: toolCalls, createdAt: new Date().toISOString(),
              };
              const toolMessages: UnifiedMessage[] = dedupedResults.map((r) => ({
                id: crypto.randomUUID(), sessionId: enrichedRequest.sessionId,
                role: 'tool' as const, content: r.output || r.error || '', toolResult: r, createdAt: new Date().toISOString(),
              }));

              const continuationRequest: ChatRequest = {
                ...enrichedRequest,
                messages: [...enrichedRequest.messages, assistantMsg, ...toolMessages],
              };

              // Check if >50% of tools returned errors → try fallback model next round
              let toolFallbackId: string | null = null;
              if (toolResults.length > 0 && errorCount > toolResults.length / 2) {
                toolFallbackId = this.fallbackMgr?.getNextFallback(connectionConfig.id, currentModelId, connections) ?? null;
              }

              this.usageTracker.trackUsage(enrichedRequest.sessionId, connectionConfig.id, currentModelId, event.usage);
              getMetricsCollector().recordRequest(event.usage.totalTokens, event.usage.cacheReadTokens ?? 0, 0, event.usage.cacheCreationTokens);

              // ── Cost cap: check before continuing to next round ──
              if ((enrichedRequest as any).costCap || (enrichedRequest as any).experimentBudget) {
                try { this._checkCostCap(enrichedRequest as any, traceId); } catch (err) { yield { type: 'error', error: err instanceof HarnessError ? err : new HarnessError(HarnessErrorCode.UNKNOWN, String(err), { statusCode: 402, recoverable: false }) }; return; }
              }

              // Cache hit ratio & prefix drift diagnostics (Phase 21)
              if (event.usage) {
                const totalInput = (event.usage.inputTokens ?? 0) + (event.usage.cacheReadTokens ?? 0);
                const cacheRatio = totalInput > 0 ? (event.usage.cacheReadTokens ?? 0) / totalInput : 0;
                const metrics = getMetricsCollector();
                metrics.recordCacheHitRatio(cacheRatio);
                if (enrichedRequest.prefixHash) {
                  metrics.recordPrefixHash(enrichedRequest.prefixHash);
                }
                // Phase 2 break detection: check for cache drop
                const breakResult = getCacheBreakDetector().detectBreak(event.usage.cacheReadTokens ?? 0);
                if (breakResult.broken) {
                  getAuditLogger().logError(
                    `Cache break: ${breakResult.cause} | drop=${breakResult.drop}t (${Math.round(breakResult.dropPercent * 100)}%)`,
                    'cache-break-detector',
                  );
                }
              }
              yield* this.processStreamInternal(continuationRequest, connections, getApiKey, round + 1, toolFallbackId, traceId);
              return;
            }

            // No tool calls — final done
            this.usageTracker.trackUsage(enrichedRequest.sessionId, connectionConfig.id, currentModelId, event.usage);
            getMetricsCollector().recordRequest(event.usage.totalTokens, event.usage.cacheReadTokens ?? 0, 0, event.usage.cacheCreationTokens);
            // Cache hit ratio & prefix drift diagnostics (Phase 21)
            if (event.usage) {
              const totalInput = (event.usage.inputTokens ?? 0) + (event.usage.cacheReadTokens ?? 0);
              const cacheRatio = totalInput > 0 ? (event.usage.cacheReadTokens ?? 0) / totalInput : 0;
              const metrics = getMetricsCollector();
              metrics.recordCacheHitRatio(cacheRatio);
              if (enrichedRequest.prefixHash) {
                metrics.recordPrefixHash(enrichedRequest.prefixHash);
              }
            }
            yield event;
            return;
          }

          yield event;
        }

        // If we got here because the for-await ended naturally (not via done/error)
        // The stream terminated prematurely. If we have content, yield it as partial result.
        if (assistantContent && retryAttempt === 0) {
          yield { type: 'text-delta' as const, content: '\n\n[Stream ended early — response may be incomplete.]' };
          yield { type: 'done' as const, usage: finalUsage ?? { inputTokens: 0, outputTokens: 0, totalTokens: 0, cacheReadTokens: 0 }, cost: 0 };
          return;
        }
        if (retryAttempt <= this.retryConfig.maxRetries) {
          retryAttempt++;
          const delay = Math.min(this.retryConfig.baseDelayMs * Math.pow(2, retryAttempt) + jitter(), this.retryConfig.maxDelayMs);
          await sleep(delay);
          const nextModel = this.fallbackMgr?.getNextFallback(connectionConfig.id, currentModelId, connections);
          if (nextModel) currentModelId = nextModel;
          continue;
        }
        // All retries exhausted without reaching done
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : (typeof err === 'object' && err !== null && 'message' in err ? String((err as any).message) : String(err));
        if (retryAttempt < this.retryConfig.maxRetries && isRecoverable(err)) {
          retryAttempt++;
          const delay = Math.min(this.retryConfig.baseDelayMs * Math.pow(2, retryAttempt) + jitter(), this.retryConfig.maxDelayMs);
          await sleep(delay);
          const nextModel = this.fallbackMgr?.getNextFallback(connectionConfig.id, currentModelId, connections);
          if (nextModel) currentModelId = nextModel;
          continue;
        }
        yield { type: 'error', error: new HarnessError(HarnessErrorCode.PROVIDER_API_ERROR, `Stream interrupted: ${errMsg}`, { statusCode: 500, recoverable: true }) };
        return;
      }
    }

    // If we exhausted all retry attempts without reaching done
    if (retryAttempt >= this.retryConfig.maxRetries) {
      // Preserve any content we already received
      if (assistantContent) {
        yield { type: 'text-delta' as const, content: '\n\n[Stream ended early — response may be incomplete.]' };
        yield { type: 'done' as const, usage: finalUsage ?? { inputTokens: 0, outputTokens: 0, totalTokens: 0, cacheReadTokens: 0 }, cost: 0 };
        return;
      }
      yield { type: 'error', error: new HarnessError(HarnessErrorCode.PROVIDER_API_ERROR, `All ${this.retryConfig.maxRetries} retries exhausted`, { statusCode: 500, recoverable: false }) };
    }
  }

  // ── Partition: reads parallel, writes serial ────────────────

  private async executeToolPartition(toolCalls: ToolCall[], specResults?: Map<string, Promise<{ toolCallId: string; output: string; error?: string; needsConfirmation?: boolean }>>): Promise<Array<{ toolCallId: string; output: string; error?: string }>> {
    const audit = getAuditLogger();
    // ── Sibling abort: cancel remaining parallel reads when a write/critical tool fails ──
    const siblingAbort = new AbortController();

    // Tool whitelist enforcement (agent isolation — execute layer)
    const filtered = this.activeToolWhitelist
      ? toolCalls.filter(tc => this.activeToolWhitelist!.has(tc.name))
      : toolCalls;

    // Blocked tools get an error result immediately
    const blocked = this.activeToolWhitelist
      ? toolCalls.filter(tc => !this.activeToolWhitelist!.has(tc.name))
      : [];
    const blockedResults: Array<{ toolCallId: string; output: string; error?: string }> =
      blocked.map(tc => ({ toolCallId: tc.id, output: '', error: `Tool not available in current mode: ${tc.name}` }));

    // MCP server scoping: when activeMcpServers is set, move out-of-scope tools to blocked
    if (this.activeMcpServers && this.activeMcpServers.size > 0) {
      for (let i = filtered.length - 1; i >= 0; i--) {
        const tc = filtered[i];
        if ((tc.name === 'mcp-call' || tc.name === 'mcpCall') && tc.arguments) {
          const serverName = (tc.arguments as any).server ?? (tc.arguments as any).serverName ?? '';
          if (serverName && !this.activeMcpServers.has(serverName)) {
            filtered.splice(i, 1);
            blocked.push(tc);
            blockedResults.push({ toolCallId: tc.id, output: '', error: `MCP server '${serverName}' not in agent scope` });
          }
        }
      }
    }

    const reads: ToolCall[] = [];
    const writes: ToolCall[] = [];

    for (const tc of filtered) {
      if (READ_ONLY_TOOL_NAMES.has(tc.name)) {
        reads.push(tc);
      } else {
        writes.push(tc);
      }
    }

    const results: Array<{ toolCallId: string; output: string; error?: string }> = [];

    // Check for speculative results: await pre-executed read tool results
    for (const tc of reads) {
      if (specResults?.has(tc.id)) {
        const specPromise = specResults.get(tc.id)!;
        try {
          const specResult = await specPromise;
          results.push(specResult);
        } catch {
          results.push({ toolCallId: tc.id, output: '', error: 'Speculative execution failed' });
        }
      }
    }

    // PreToolUse hooks + middleware chain + confirmation for ALL tools first
    const processTool = async (tc: ToolCall): Promise<{ tc: ToolCall; blocked?: string; denied?: boolean; blockedOnUserMs?: number }> => {
      if (this.hookManager) {
        // Run native hooks (shell/http/prompt types)
        const block = await this.hookManager.checkPreToolUse(tc.name, tc.arguments);
        if (block) return { tc, blocked: `Blocked by hook ${block.hookId}: ${block.stderr || block.stdout}` };
        // Run middleware chain (in-process plugin functions)
        const mwResult = await this.hookManager.preToolUse(tc.name, tc.arguments);
        if (mwResult === null) return { tc, blocked: 'Blocked by plugin middleware' };
      }
      const needsConfirm = this.needsConfirmation(tc);
      if (needsConfirm && this.confirmationHandler) {
        const confirmStart = Date.now();
        const approved = await this.confirmationHandler.requestConfirmation(tc);
        const blockedOnUserMs = Date.now() - confirmStart;
        return { tc, denied: !approved, blockedOnUserMs: approved ? blockedOnUserMs : undefined };
      }
      return { tc };
    };

    // Execute reads in parallel (reuse speculative results if available)
    if (reads.length > 0) {
      const readChecks = await Promise.all(reads.map(processTool));
      // Reads with spec results skip execution
      const withSpec = new Set<string>();
      for (const tc of reads) { if (specResults?.has(tc.id)) withSpec.add(tc.id); }

      const needsExecution = readChecks.filter(r => !r.blocked && !r.denied && !withSpec.has(r.tc.id));
      // Execute reads in parallel with concurrency cap and abort signal
      const readResults = needsExecution.length > 0
        ? await this.toolExecutor!.executeBatch(needsExecution.map(r => r.tc), { abortSignal: siblingAbort.signal })
        : [];

      let execIdx = 0;
      for (const check of readChecks) {
        // Log blocked-on-user span if permission was requested
        if (check.blockedOnUserMs !== undefined && this.activeTraceId) {
          const spanId = audit.startSpan(`confirm:${check.tc.name}`, 'blocked_on_user', this.activeTraceId);
          audit.endSpan(spanId, 'ok', {
            toolName: check.tc.name,
            latencyMs: check.blockedOnUserMs,
            outcome: check.denied ? 'denied' : 'approved',
          });
        }

        if (check.blocked) {
          results.push({ toolCallId: check.tc.id, output: '', error: check.blocked });
        } else if (check.denied) {
          results.push({ toolCallId: check.tc.id, output: '', error: 'User denied' });
        } else if (withSpec.has(check.tc.id)) {
          // Use speculative result (already resolved by now)
          try {
            const spec = await specResults!.get(check.tc.id)!;
            results.push(spec);
          } catch {
            results.push({ toolCallId: check.tc.id, output: '', error: 'Speculative execution failed' });
          }
        } else {
          const res = readResults[execIdx++];
          results.push(res);
          if (res.error && !res.needsConfirmation) {
            void this.hookManager?.fireEvent('PostToolUseFailure', { toolName: check.tc.name, toolArgs: check.tc.arguments, error: res.error });
          } else if (!res.needsConfirmation) {
            void this.hookManager?.fireEvent('PostToolUse', { toolName: check.tc.name, toolArgs: check.tc.arguments, toolResult: res.output });
          }
        }
      }
    }

    // Execute writes serially
    for (const tc of writes) {
      const check = await processTool(tc);

      // Log blocked-on-user span if permission was requested
      if (check.blockedOnUserMs !== undefined && this.activeTraceId) {
        const spanId = audit.startSpan(`confirm:${check.tc.name}`, 'blocked_on_user', this.activeTraceId);
        audit.endSpan(spanId, 'ok', {
          toolName: check.tc.name,
          latencyMs: check.blockedOnUserMs,
          outcome: check.denied ? 'denied' : 'approved',
        });
      }

      if (check.blocked) {
        results.push({ toolCallId: tc.id, output: '', error: check.blocked });
        void this.hookManager?.fireEvent('PostToolUseFailure', { toolName: tc.name, toolArgs: tc.arguments, error: check.blocked });
        continue;
      }
      if (check.denied) {
        results.push({ toolCallId: tc.id, output: '', error: 'User denied' });
        void this.hookManager?.fireEvent('PostToolUseFailure', { toolName: tc.name, toolArgs: tc.arguments, error: 'User denied' });
        continue;
      }
      const res = await this.toolExecutor!.execute(tc);
      results.push(res);
      // ── Sibling abort on write/terminal tool failure ───────────
      // When a write fails, cancel in-progress parallel reads to save resources.
      if (res.error && !res.needsConfirmation) {
        siblingAbort.abort();
        void this.hookManager?.fireEvent('PostToolUseFailure', { toolName: tc.name, toolArgs: tc.arguments, error: res.error });
        void this.hookManager?.postToolUse(tc.name, tc.arguments, '', res.error);
      } else if (!res.needsConfirmation) {
        void this.hookManager?.fireEvent('PostToolUse', { toolName: tc.name, toolArgs: tc.arguments, toolResult: res.output });
        void this.hookManager?.postToolUse(tc.name, tc.arguments, res.output);
      }
    }

    // Metrics: track all tool results
    const metrics = getMetricsCollector();
    const allResults = [...results, ...blockedResults];
    for (const r of allResults) {
      metrics.recordToolCall();
      if (r.error) metrics.recordToolError();
    }

    // Sort results back to original order (including blocked tools)
    const resultMap = new Map(allResults.map(r => [r.toolCallId, r]));
    return toolCalls.map(tc => resultMap.get(tc.id) ?? { toolCallId: tc.id, output: '', error: 'Tool execution skipped', errorCode: 'EXECUTION_FAILED' as import('@nexus-ai/shared').ToolErrorCode });
  }

  async complete(request: ChatRequest, connections: ProviderConnection[], getApiKey: (credentialId: string) => string) {
    const toolRegistry = this.toolExecutor?.getToolRegistry?.();
    const layeredTools = toolRegistry?.getLayeredDefinitions?.();
    const enrichedRequest = await this.contextAssembler.assemble(request, {
      highFreqTools: layeredTools?.highFreq,
      lowFreqTools: layeredTools?.lowFreq,
    });
    const connectionConfig = this.router.selectProvider(enrichedRequest.providerId, connections);
    const apiKey = getApiKey(enrichedRequest.credentialId ?? connectionConfig.id);
    if (!apiKey) throw new HarnessError(HarnessErrorCode.PROVIDER_AUTH_ERROR, `API key not available for: ${connectionConfig.id}`, { statusCode: 401, recoverable: false });
    const routingResult = this.router.selectModel(connectionConfig, enrichedRequest);
    const provider = this.providerFactory.create(connectionConfig, () => apiKey);
    const result = await provider.complete({ ...enrichedRequest, modelId: routingResult.model.id });
    if (result.tokenUsage) {
      this.usageTracker.trackUsage(enrichedRequest.sessionId, connectionConfig.id, enrichedRequest.modelId, result.tokenUsage);
      getMetricsCollector().recordRequest(result.tokenUsage.totalTokens, result.tokenUsage.cacheReadTokens ?? 0, 0, result.tokenUsage.cacheCreationTokens);
    }
    return result;
  }

  private needsConfirmation(toolCall: ToolCall): boolean {
    if (!this.toolExecutor) return false;
    const manifest = this.toolExecutor.getToolRegistry()?.get(toolCall.name);
    if (!manifest) return false;
    return manifest.definition.requiresConfirmation === true;
  }
}
