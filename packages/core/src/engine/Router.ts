import type { ProviderConnection, ModelInfo, RoutingStrategy, ChatRequest, ModelTier } from '@nexus-ai/shared';
import { HarnessError, HarnessErrorCode } from '@nexus-ai/shared';

export interface RoutingResult {
  provider: ProviderConnection;
  model: ModelInfo;
  reason: string;
}

/**
 * Intent classification labels — used by semantic router to select models.
 */
export type IntentLabel = 'experiment' | 'analysis' | 'implementation' | 'exploration' | 'conversation' | 'debugging';

export interface IntentClassification {
  intent: IntentLabel;
  confidence: number;
  rationale: string;
}

export class Router {
  private strategy: RoutingStrategy = 'smart';
  private _classifyFn?: (messages: Array<{ role: string; content: string }>) => Promise<IntentClassification | null>;
  private preferredTier: ModelTier | null = null;

  setStrategy(strategy: RoutingStrategy): void {
    this.strategy = strategy;
  }

  getStrategy(): RoutingStrategy {
    return this.strategy;
  }

  /** Set a mode-based model tier preference. Overrides intent-based tier selection. */
  setModePreference(tier: ModelTier | null): void {
    this.preferredTier = tier;
  }

  /** Inject a model-based classifier for semantic routing.
   *  When not set, falls back to keyword heuristics. */
  setIntentClassifier(fn: (messages: Array<{ role: string; content: string }>) => Promise<IntentClassification | null>): void {
    this._classifyFn = fn;
  }

  /** Classify user intent — either via injected model classifier or keyword fallback. */
  async classifyIntent(messages: Array<{ role: string; content: string }>): Promise<IntentClassification> {
    if (this._classifyFn) {
      const result = await this._classifyFn(messages);
      if (result) return result;
    }
    return this.heuristicClassify(messages);
  }

  /** Keyword-based heuristic fallback. Used when no model-based classifier is available. */
  private heuristicClassify(messages: Array<{ role: string; content: string }>): IntentClassification {
    const content = messages
      .filter(m => m.role === 'user')
      .map(m => m.content)
      .join(' ');

    const signals: Array<{ intent: IntentLabel; keywords: RegExp; weight: number }> = [
      { intent: 'experiment', keywords: /\b(experiment|run|train|evaluate|sweep|hyperparameter|ablation|baseline|reproduce|benchmark|dataset|metrics|checkpoint|convergence)\b/i, weight: 1 },
      { intent: 'analysis', keywords: /\b(analyze|explain|compare|understand|why|what is|how does|trade.?off|implication|visualize|plot|chart|statistic)\b/i, weight: 1 },
      { intent: 'implementation', keywords: /\b(implement|coding|code|function|class|refactor|rewrite|build|create|add\b|change|modify|optimize|setup|configure|deploy)\b/i, weight: 1 },
      { intent: 'debugging', keywords: /\b(debug|fix|error|bug|crash|fails?|broken|wrong|incorrect|stack trace|exception|traceback)\b/i, weight: 1 },
      { intent: 'exploration', keywords: /\b(find|search|grep|locate|where|browse|explore|look|show|list|read)\b/i, weight: 0.5 },
      { intent: 'conversation', keywords: /\b(hi|hello|hey|thanks|ok|yes|no|who are you)\b/i, weight: 1 },
    ];

    const scores = new Map<IntentLabel, number>();
    scores.set('experiment', 0);
    scores.set('analysis', 0);
    scores.set('implementation', 0);
    scores.set('debugging', 0);
    scores.set('exploration', 0);
    scores.set('conversation', 0);

    for (const signal of signals) {
      const matches = content.match(signal.keywords);
      if (matches) {
        scores.set(signal.intent, (scores.get(signal.intent) ?? 0) + matches.length * signal.weight);
      }
    }

    // Length-based adjustment
    if (content.length > 2000) {
      scores.set('analysis', (scores.get('analysis') ?? 0) + 1);
      scores.set('implementation', (scores.get('implementation') ?? 0) + 1);
    }

    let bestIntent: IntentLabel = 'exploration';
    let bestScore = 0;
    for (const [intent, score] of scores) {
      if (score > bestScore) { bestScore = score; bestIntent = intent; }
    }

    return { intent: bestIntent, confidence: Math.min(bestScore / 5, 1), rationale: `Keyword heuristic: ${bestScore} points` };
  }

  /**
   * Select the best provider+model based on the current strategy.
   * Falls back to manual selection when strategy is 'manual'.
   */
  selectProvider(
    providerId: string,
    connections: ProviderConnection[],
    request?: ChatRequest,
  ): ProviderConnection {
    const connection = connections.find((p) => p.id === providerId && p.enabled);

    if (!connection) {
      throw new HarnessError(
        HarnessErrorCode.PROVIDER_NOT_FOUND,
        `Provider not found or disabled: ${providerId}`,
        { statusCode: 404, recoverable: false },
      );
    }

    return connection;
  }

  /**
   * Select the best model for a given provider based on routing strategy.
   * 'smart' uses intent classification (model-based when available, keyword fallback).
   */
  async selectModelAsync(
    connection: ProviderConnection,
    request?: ChatRequest,
  ): Promise<RoutingResult> {
    if (this.strategy === 'manual') {
      const model = connection.models[0];
      if (!model) throw new HarnessError(HarnessErrorCode.PROVIDER_NOT_FOUND, `No models available for provider: ${connection.id}`, { statusCode: 404, recoverable: false });
      return { provider: connection, model, reason: 'Manual selection' };
    }

    if (this.strategy === 'cheapest') {
      const model = this.pickCheapest(connection.models);
      return { provider: connection, model, reason: 'Cheapest model selected' };
    }

    if (this.strategy === 'fastest') {
      const model = this.pickFastest(connection.models);
      return { provider: connection, model, reason: 'Fastest model selected' };
    }

    return this.smartSelect(connection, request);
  }

  /** Select model using an already-classified intent (bypasses keyword heuristics). */
  selectModelWithIntent(
    connection: ProviderConnection,
    request?: ChatRequest,
    intent?: IntentClassification | null,
  ): RoutingResult {
    if (this.strategy === 'manual') {
      const model = connection.models[0];
      if (!model) throw new HarnessError(HarnessErrorCode.PROVIDER_NOT_FOUND, `No models available for provider: ${connection.id}`, { statusCode: 404, recoverable: false });
      return { provider: connection, model, reason: 'Manual selection' };
    }
    if (this.strategy === 'cheapest') {
      const model = this.pickCheapest(connection.models);
      return { provider: connection, model, reason: 'Cheapest model selected' };
    }
    if (this.strategy === 'fastest') {
      const model = this.pickFastest(connection.models);
      return { provider: connection, model, reason: 'Fastest model selected' };
    }
    return this.smartSelect(connection, request, intent);
  }

  selectModel(
    connection: ProviderConnection,
    request?: ChatRequest,
  ): RoutingResult {
    if (this.strategy === 'manual') {
      const model = connection.models[0];
      if (!model) throw new HarnessError(HarnessErrorCode.PROVIDER_NOT_FOUND, `No models available for provider: ${connection.id}`, { statusCode: 404, recoverable: false });
      return { provider: connection, model, reason: 'Manual selection' };
    }

    if (this.strategy === 'cheapest') {
      const model = this.pickCheapest(connection.models);
      return { provider: connection, model, reason: 'Cheapest model selected' };
    }

    if (this.strategy === 'fastest') {
      const model = this.pickFastest(connection.models);
      return { provider: connection, model, reason: 'Fastest model selected' };
    }

    // 'smart' strategy: analyze request complexity
    return this.smartSelect(connection, request);
  }

  private smartSelect(
    connection: ProviderConnection,
    request?: ChatRequest,
    intent?: IntentClassification | null,
  ): RoutingResult {
    const models = connection.models;
    if (models.length === 0) throw new HarnessError(HarnessErrorCode.PROVIDER_NOT_FOUND, `No models available for provider: ${connection.id}`, { statusCode: 404, recoverable: false });

    const byTier = {
      fast: models.filter(m => m.tier === 'fast'),
      balanced: models.filter(m => m.tier === 'balanced'),
      capable: models.filter(m => m.tier === 'capable'),
    };

    // Mode preference overrides intent-based selection
    const effectiveTier = this.preferredTier;

    let model: ModelInfo;
    let reason: string;

    if (effectiveTier) {
      // Mode-driven: pick the best model at the preferred tier
      model = byTier[effectiveTier][0]
        ?? byTier.capable[0] ?? byTier.balanced[0] ?? byTier.fast[0] ?? models[0];
      reason = `Mode preference → ${effectiveTier} tier (${model.name})`;
    } else {
      // Intent-driven fallback (original logic)
      const label = intent?.intent;
      if (label === 'experiment' || label === 'analysis') {
        model = byTier.capable[0] ?? byTier.balanced[0] ?? byTier.fast[0] ?? models[0];
        reason = `${label} intent → ${model.tier} tier (${model.name}, confidence=${(intent?.confidence ?? 0).toFixed(2)})`;
      } else if (label === 'implementation' || label === 'debugging') {
        model = byTier.balanced[0] ?? byTier.capable[0] ?? byTier.fast[0] ?? models[0];
        reason = `${label} intent → ${model.tier} tier (${model.name})`;
      } else if (label === 'exploration' || label === 'conversation') {
        model = this.pickCheapest(models);
        reason = `${label} intent → fast/cheap (${model.name})`;
      } else {
        const complexity = request ? this.estimateComplexity(request.messages) : 'simple';
        switch (complexity) {
          case 'complex':
            model = byTier.capable[0] ?? byTier.balanced[0] ?? byTier.fast[0] ?? models[0];
            reason = `Complex task → ${model.tier} tier (${model.name})`;
            break;
          case 'moderate':
            model = byTier.balanced[0] ?? byTier.capable[0] ?? byTier.fast[0] ?? models[0];
            reason = `Moderate task → ${model.tier} tier (${model.name})`;
            break;
          case 'simple':
          default:
            model = this.pickCheapest(models);
            reason = `Simple task → fast/cheap model (${model.name})`;
            break;
        }
      }
    }

    return { provider: connection, model, reason };
  }

  /**
   * Analyze the user's message to estimate task complexity.
   * @deprecated Use classifyIntent() for new code. Kept for backward compatibility.
   */
  estimateComplexity(messages: Array<{ role: string; content: string }>): 'simple' | 'moderate' | 'complex' {
    const userContent = messages
      .filter((m) => m.role === 'user')
      .map((m) => m.content)
      .join(' ');

    let score = 0;

    if (userContent.length > 2000) score += 2;
    else if (userContent.length > 500) score += 1;

    const codePatterns = /```|function\s|class\s|import\s|const\s|let\s|var\s|interface\s|type\s|async\s|await\s|export\s|import\s/;
    if (codePatterns.test(userContent)) score += 3;

    const deepKeywords = /\b(explain|analyze|debug|refactor|optimize|review|design|architecture|implement|compare|evaluate|reason|why|how does|what is the best|trade.?off|implication)\b/i;
    const matches = userContent.match(deepKeywords);
    if (matches) score += matches.length;

    const simplePatterns = /\b(hi|hello|hey|thanks|ok|yes|no|what time|how are you|who are you|what can you do)\b/i;
    if (simplePatterns.test(userContent)) score -= 2;

    if (score >= 5) return 'complex';
    if (score >= 2) return 'moderate';
    return 'simple';
  }

  private pickCheapest(models: ModelInfo[]): ModelInfo {
    if (models.length === 0) throw new HarnessError(HarnessErrorCode.PROVIDER_NOT_FOUND, 'No models available for provider', { statusCode: 404, recoverable: false });
    return [...models].sort(
      (a, b) =>
        a.pricing.inputPer1k +
        a.pricing.outputPer1k -
        (b.pricing.inputPer1k + b.pricing.outputPer1k),
    )[0];
  }

  private pickFastest(models: ModelInfo[]): ModelInfo {
    if (models.length === 0) throw new HarnessError(HarnessErrorCode.PROVIDER_NOT_FOUND, 'No models available for provider', { statusCode: 404, recoverable: false });
    return [...models].sort((a, b) => a.tier === 'fast' ? -1 : (b.tier === 'fast' ? 1 : 0))[0];
  }
}
