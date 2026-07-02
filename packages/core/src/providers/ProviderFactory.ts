import type { ProviderConnection } from '@nexus-ai/shared';
import { HarnessError, HarnessErrorCode } from '@nexus-ai/shared';
import { BaseProvider } from './BaseProvider.js';
import { OpenAIProvider } from './OpenAIProvider.js';
import { AnthropicProvider } from './AnthropicProvider.js';
import { GeminiProvider } from './GeminiProvider.js';
import { DeepSeekProvider } from './DeepSeekProvider.js';
import { OpenRouterProvider } from './OpenRouterProvider.js';
import { OllamaProvider } from './OllamaProvider.js';

// ── Provider type detection from model name ────────────────────
// Patterned after nano-claude-code's detect_provider()

const MODEL_PREFIXES: Array<[string, string]> = [
  ['claude-', 'anthropic'],
  ['gpt-', 'openai'],
  ['o1', 'openai'],
  ['o3', 'openai'],
  ['o4', 'openai'],
  ['gemini-', 'gemini'],
  ['deepseek-', 'deepseek'],
  ['moonshot-', 'openrouter'],
  ['kimi-', 'openrouter'],
  ['qwen', 'openrouter'],
  ['qwq-', 'openrouter'],
  ['glm-', 'openrouter'],
  ['llama', 'ollama'],
  ['mistral', 'ollama'],
  ['mixtral', 'ollama'],
  ['phi', 'ollama'],
  ['gemma', 'ollama'],
  ['codellama', 'ollama'],
  ['deepseek-r1', 'ollama'],
];

type ProviderConstructor = new (config: ProviderConnection, apiKeyGetter: () => string) => BaseProvider;

export class ProviderFactory {
  private customProviders = new Map<string, ProviderConstructor>();

  /** Register a custom provider implementation (for plugins / third-party extensions). */
  registerCustomProvider(type: string, ctor: ProviderConstructor): void {
    this.customProviders.set(type, ctor);
  }

  /** Unregister a custom provider. */
  unregisterCustomProvider(type: string): boolean {
    return this.customProviders.delete(type);
  }

  /** List built-in + custom provider types. */
  getRegisteredTypes(): string[] {
    return ['openai', 'anthropic', 'gemini', 'deepseek', 'openrouter', 'ollama', ...this.customProviders.keys()];
  }

  create(config: ProviderConnection, apiKeyGetter: () => string): BaseProvider {
    // Check custom providers first (plugins can override)
    const CustomCtor = this.customProviders.get(config.type);
    if (CustomCtor) return new CustomCtor(config, apiKeyGetter);

    switch (config.type) {
      case 'openai': return new OpenAIProvider(config, apiKeyGetter);
      case 'anthropic': return new AnthropicProvider(config, apiKeyGetter);
      case 'gemini': return new GeminiProvider(config, apiKeyGetter);
      case 'deepseek': return new DeepSeekProvider(config, apiKeyGetter);
      case 'openrouter': return new OpenRouterProvider(config, apiKeyGetter);
      case 'ollama': return new OllamaProvider(config, apiKeyGetter);
      default:
        throw new HarnessError(
          HarnessErrorCode.PROVIDER_NOT_FOUND,
          `Unknown provider type: ${config.type}. Registered: ${this.getRegisteredTypes().join(', ')}`,
          { statusCode: 400, recoverable: false },
        );
    }
  }

  /** Detect provider type from model ID string. From nano-claude-code. */
  detectProviderFromModel(modelId: string): string {
    // Handle 'provider/model' explicit format
    if (modelId.includes('/')) {
      return modelId.split('/')[0];
    }
    const lower = modelId.toLowerCase();
    for (const [prefix, provider] of MODEL_PREFIXES) {
      if (lower.startsWith(prefix)) return provider;
    }
    return 'openai'; // fallback
  }

  /** Strip 'provider/' prefix from model ID. */
  bareModel(modelId: string): string {
    return modelId.includes('/') ? modelId.split('/')[1] : modelId;
  }
}
