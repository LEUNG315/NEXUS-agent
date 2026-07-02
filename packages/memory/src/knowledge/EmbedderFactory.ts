import { Embedder, type EmbedderConfig } from './Embedder.js';
import { LocalEmbedder } from './LocalEmbedder.js';

/**
 * Creates an embedder instance based on the specified mode.
 *
 * - `api` mode uses OpenAI-compatible embedding APIs (requires config with apiKey)
 * - `local` mode uses @xenova/transformers for offline, local embeddings
 *
 * @param mode - 'api' or 'local'
 * @param config - Required for 'api' mode; optional for 'local' (model name can be overridden)
 */
export function createEmbedder(
  mode: 'api' | 'local',
  config?: EmbedderConfig & { localModel?: string },
): Embedder | LocalEmbedder {
  if (mode === 'api') {
    if (!config?.apiKey) {
      throw new Error(
        'API mode requires an apiKey. Provide config with { apiKey: "..." } or use local mode.',
      );
    }
    return new Embedder(config);
  }

  if (mode === 'local') {
    return new LocalEmbedder(config?.localModel);
  }

  // TypeScript exhaustiveness — should never reach here
  throw new Error(`Unknown embedder mode: ${mode}`);
}

/**
 * Auto-detects which embedding mode to use based on API key availability.
 *
 * @param hasApiKey - Whether an API key is configured
 * @returns 'api' if a key exists, 'local' otherwise
 */
export function autoDetectMode(hasApiKey: boolean): 'api' | 'local' {
  return hasApiKey ? 'api' : 'local';
}
