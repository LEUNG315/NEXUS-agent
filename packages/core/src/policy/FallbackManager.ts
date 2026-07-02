import type { ProviderConnection, ModelInfo } from '@nexus-ai/shared';

export interface FallbackRule {
  providerId: string;
  fallbackChain: string[]; // ordered list of model IDs
  maxRetries: number;
}

export class FallbackManager {
  private rules: Map<string, FallbackRule> = new Map();

  /**
   * Register a fallback chain for a provider.
   */
  setFallbackChain(providerId: string, chain: string[], maxRetries = 3): void {
    this.rules.set(providerId, { providerId, fallbackChain: chain, maxRetries });
  }

  /**
   * Returns ordered fallback model IDs for a given provider.
   * If no explicit chain is registered, builds a sensible default:
   * same provider cheaper models → different provider same type.
   */
  getFallbackChain(
    providerId: string,
    providers: ProviderConnection[],
  ): string[] {
    const explicit = this.rules.get(providerId);
    if (explicit) return explicit.fallbackChain;

    // Auto-build fallback chain
    return this.buildAutoChain(providerId, providers);
  }

  /**
   * Returns the max retry count for a provider's fallback chain.
   */
  getMaxRetries(providerId: string): number {
    return this.rules.get(providerId)?.maxRetries ?? 3;
  }

  /**
   * Finds the next model to try after a failure.
   */
  getNextFallback(
    providerId: string,
    currentModelId: string,
    providers: ProviderConnection[],
  ): string | null {
    const chain = this.getFallbackChain(providerId, providers);
    const idx = chain.indexOf(currentModelId);
    if (idx === -1 || idx >= chain.length - 1) return null;
    return chain[idx + 1];
  }

  /**
   * Finds the provider config for a given model ID.
   */
  findProviderForModel(
    modelId: string,
    providers: ProviderConnection[],
  ): ProviderConnection | null {
    return providers.find((p) => p.models.some((m) => m.id === modelId)) ?? null;
  }

  /**
   * Returns true if the error is retryable (rate limit, timeout, server error).
   */
  isRetryableError(errorCode: string): boolean {
    const retryableCodes = [
      'PROVIDER_RATE_LIMIT',
      'PROVIDER_TIMEOUT',
      'PROVIDER_API_ERROR',
    ];
    return retryableCodes.includes(errorCode);
  }

  private buildAutoChain(
    providerId: string,
    providers: ProviderConnection[],
  ): string[] {
    const provider = providers.find((p) => p.id === providerId);
    if (!provider?.enabled) return [];

    const chain: string[] = [];

    // Sort models by price (cheapest first as fallback)
    const sorted = [...provider.models].sort(
      (a, b) =>
        a.pricing.inputPer1k +
        a.pricing.outputPer1k -
        (b.pricing.inputPer1k + b.pricing.outputPer1k),
    );

    for (const model of sorted) {
      chain.push(model.id);
    }

    return chain;
  }
}
