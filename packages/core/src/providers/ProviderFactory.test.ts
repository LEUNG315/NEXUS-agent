import { describe, it, expect } from 'vitest';
import { ProviderFactory } from './ProviderFactory.js';
import { BaseProvider } from './BaseProvider.js';
import { OpenAIProvider } from './OpenAIProvider.js';
import { AnthropicProvider } from './AnthropicProvider.js';
import type { ProviderConnection, HarnessStreamEvent, UnifiedMessage, ModelInfo } from '@nexus-ai/shared';

// Custom provider stub for testing plugin registration
class TestCustomProvider extends BaseProvider {
  readonly providerType = 'test-custom' as any;
  async *completeStream(): AsyncGenerator<HarnessStreamEvent> {}
  async complete(): Promise<UnifiedMessage> { return { id: '', sessionId: '', role: 'assistant', content: 'ok', createdAt: '' }; }
  listModels(): ModelInfo[] { return []; }
  countTokens(): number { return 0; }
  validateConfig(): boolean { return true; }
}

function makeConfig(type: 'openai' | 'anthropic'): ProviderConnection {
  return {
    id: 'test-provider',
    name: 'Test',
    type,
    baseUrl: type === 'openai' ? 'https://api.openai.com/v1' : 'https://api.anthropic.com/v1',
    enabled: true,
    models: [
      {
        id: type === 'openai' ? 'gpt-4o' : 'claude-sonnet-4-20250514',
        name: 'Test Model',
        contextWindow: 128000,
        maxOutputTokens: 4096,
        supportsVision: false,
        supportsTools: true,
        tier: 'balanced',
        pricing: { inputPer1k: 0.001, outputPer1k: 0.005 },
      },
    ],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

const apiKeyGetter = () => 'test-api-key';

describe('ProviderFactory', () => {
  const factory = new ProviderFactory();

  it('creates OpenAIProvider for type openai', () => {
    const provider = factory.create(makeConfig('openai'), apiKeyGetter);
    expect(provider).toBeInstanceOf(OpenAIProvider);
    expect(provider.providerType).toBe('openai');
  });

  it('creates AnthropicProvider for type anthropic', () => {
    const provider = factory.create(makeConfig('anthropic'), apiKeyGetter);
    expect(provider).toBeInstanceOf(AnthropicProvider);
    expect(provider.providerType).toBe('anthropic');
  });

  it('throws for unknown provider type', () => {
    const config = { ...makeConfig('openai'), type: 'unknown-type' as 'openai' };
    expect(() => factory.create(config, apiKeyGetter)).toThrow(
      'Unknown provider type',
    );
  });

  // ── Custom provider registration (plugin extensions) ──────

  it('accepts and uses custom provider via registerCustomProvider', () => {
    const factory2 = new ProviderFactory();
    factory2.registerCustomProvider('test-custom', TestCustomProvider);

    const config = { ...makeConfig('openai'), type: 'test-custom' as any };
    const provider = factory2.create(config, apiKeyGetter);
    expect(provider).toBeInstanceOf(TestCustomProvider);
    expect(provider.providerType).toBe('test-custom');
  });

  it('lists custom providers in getRegisteredTypes', () => {
    const factory2 = new ProviderFactory();
    factory2.registerCustomProvider('test-custom', TestCustomProvider);
    expect(factory2.getRegisteredTypes()).toContain('test-custom');
  });

  it('unregisters custom provider', () => {
    const factory2 = new ProviderFactory();
    factory2.registerCustomProvider('test-custom', TestCustomProvider);
    expect(factory2.unregisterCustomProvider('test-custom')).toBe(true);
    expect(factory2.unregisterCustomProvider('test-custom')).toBe(false);
    expect(factory2.getRegisteredTypes()).not.toContain('test-custom');
  });

  it('custom provider overrides built-in if registered with same type key', () => {
    const factory2 = new ProviderFactory();
    factory2.registerCustomProvider('openai', TestCustomProvider);

    const config = makeConfig('openai');
    const provider = factory2.create(config, apiKeyGetter);
    expect(provider).toBeInstanceOf(TestCustomProvider);
    expect(provider.providerType).toBe('test-custom');
  });
});
