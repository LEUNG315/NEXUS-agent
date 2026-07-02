import type {
  ChatRequest,
  HarnessStreamEvent,
  UnifiedMessage,
  ModelInfo,
  ProviderConnection,
  ProviderType,
} from '@nexus-ai/shared';
import { HarnessError } from '@nexus-ai/shared';

// ── Retry config ──────────────────────────────────────────

export interface RetryOptions {
  maxRetries?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  shouldRetry?: (error: unknown, attempt: number) => boolean;
}

const DEFAULT_RETRY: Required<Omit<RetryOptions, 'shouldRetry'>> = {
  maxRetries: 3, baseDelayMs: 1000, maxDelayMs: 30000,
};

/**
 * BaseProvider — abstract base class for all AI provider implementations.
 *
 * ## Subclassing Guide (Plugin Provider Registration)
 *
 * To add a new provider (e.g., for a self-hosted model or third-party API):
 *
 * 1. Extend this class and implement all abstract methods:
 *    - `providerType`: return a unique ProviderType string
 *    - `completeStream()`: yield HarnessStreamEvent chunks from the API
 *    - `complete()`: return a single UnifiedMessage for non-streaming calls
 *    - `listModels()`: return available models with contextWindow/pricing
 *    - `countTokens()`: token counting implementation
 *    - `validateConfig()`: return true if provider config is valid
 *
 * 2. Register with ProviderFactory via `factory.registerCustomProvider(type, ctor)`:
 *    ```
 *    const factory = new ProviderFactory();
 *    factory.registerCustomProvider('my-provider', MyProvider);
 *    ```
 *
 * 3. Use `withRetry()` for resilient API calls with exponential backoff + jitter.
 *
 * 4. Throw `HarnessError` with appropriate error codes for known failure modes.
 */
export abstract class BaseProvider {
  abstract readonly providerType: ProviderType;

  abstract completeStream(request: ChatRequest): AsyncGenerator<HarnessStreamEvent>;

  abstract complete(request: ChatRequest): Promise<UnifiedMessage>;

  abstract listModels(): ModelInfo[];

  abstract countTokens(text: string): number;

  abstract validateConfig(config: ProviderConnection): boolean;

  // ── Unified retry with exponential backoff + jitter ────────

  protected async withRetry<T>(
    fn: () => Promise<T>,
    opts?: RetryOptions,
  ): Promise<T> {
    const maxRetries = opts?.maxRetries ?? DEFAULT_RETRY.maxRetries;
    const baseDelayMs = opts?.baseDelayMs ?? DEFAULT_RETRY.baseDelayMs;
    const maxDelayMs = opts?.maxDelayMs ?? DEFAULT_RETRY.maxDelayMs;
    const shouldRetry = opts?.shouldRetry ?? this.defaultShouldRetry.bind(this);

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        return await fn();
      } catch (err) {
        if (attempt >= maxRetries || !shouldRetry(err, attempt)) throw err;
        const delay = Math.min(
          baseDelayMs * Math.pow(2, attempt) + Math.random() * 500,
          maxDelayMs,
        );
        await new Promise(r => setTimeout(r, delay));
      }
    }
    throw new Error('unreachable');
  }

  /** Default retry logic: retry recoverable errors, 429 rate limits, 5xx server errors. */
  protected defaultShouldRetry(err: unknown, _attempt: number): boolean {
    if (err instanceof HarnessError) return err.recoverable === true;
    if (err instanceof Response) {
      return err.status === 429 || err.status >= 500;
    }
    return false;
  }

  // ── SSE stream parser ──────────────────────────────────────

  protected async *parseSSEStream(response: Response): AsyncGenerator<string> {
    if (!response.body) return;

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const chunks = buffer.split('\n\n');
        buffer = chunks.pop() ?? '';

        for (const chunk of chunks) {
          const lines = chunk.split('\n');
          for (const line of lines) {
            const trimmed = line.trim();
            if (trimmed.startsWith('data: ')) {
              const data = trimmed.slice(6).trim();
              if (data === '[DONE]') continue;
              yield data;
            }
          }
        }
      }

      if (buffer.trim()) {
        const lines = buffer.split('\n');
        for (const line of lines) {
          const trimmed = line.trim();
          if (trimmed.startsWith('data: ')) {
            const data = trimmed.slice(6).trim();
            if (data === '[DONE]') continue;
            yield data;
          }
        }
      }
    } finally {
      reader.releaseLock();
    }
  }
}
