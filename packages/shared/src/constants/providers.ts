import type { ProviderConnection, ProviderType, ModelInfo } from '../types/provider.js';

export const KNOWN_PROVIDERS: Array<{
  type: ProviderType;
  defaultName: string;
  defaultBaseUrl: string;
  models: ModelInfo[];
}> = [
  {
    type: 'openai',
    defaultName: 'OpenAI',
    defaultBaseUrl: 'https://api.openai.com/v1',
    models: [
      {
        id: 'gpt-4o',
        name: 'GPT-4o',
        contextWindow: 128000,
        maxOutputTokens: 16384,
        supportsVision: true,
        supportsTools: true,
        tier: 'capable',
        pricing: { inputPer1k: 0.0025, outputPer1k: 0.01 },
      },
      {
        id: 'gpt-4o-mini',
        name: 'GPT-4o Mini',
        contextWindow: 128000,
        maxOutputTokens: 16384,
        supportsVision: true,
        supportsTools: true,
        tier: 'fast',
        pricing: { inputPer1k: 0.00015, outputPer1k: 0.0006 },
      },
      {
        id: 'gpt-4-turbo',
        name: 'GPT-4 Turbo',
        contextWindow: 128000,
        maxOutputTokens: 4096,
        supportsVision: true,
        supportsTools: true,
        tier: 'capable',
        pricing: { inputPer1k: 0.01, outputPer1k: 0.03 },
      },
    ],
  },
  {
    type: 'anthropic',
    defaultName: 'Anthropic',
    defaultBaseUrl: 'https://api.anthropic.com/v1',
    models: [
      {
        id: 'claude-sonnet-4-20250514',
        name: 'Claude Sonnet 4',
        contextWindow: 200000,
        maxOutputTokens: 16384,
        supportsVision: true,
        supportsTools: true,
        tier: 'balanced',
        pricing: { inputPer1k: 0.003, outputPer1k: 0.015 },
      },
      {
        id: 'claude-opus-4-20250514',
        name: 'Claude Opus 4',
        contextWindow: 200000,
        maxOutputTokens: 16384,
        supportsVision: true,
        supportsTools: true,
        tier: 'capable',
        pricing: { inputPer1k: 0.015, outputPer1k: 0.075 },
      },
      {
        id: 'claude-haiku-4-5-20251001',
        name: 'Claude Haiku 4.5',
        contextWindow: 200000,
        maxOutputTokens: 16384,
        supportsVision: true,
        supportsTools: true,
        tier: 'fast',
        pricing: { inputPer1k: 0.001, outputPer1k: 0.005 },
      },
    ],
  },
  {
    type: 'deepseek',
    defaultName: 'DeepSeek',
    defaultBaseUrl: 'https://api.deepseek.com',
    models: [
      {
        id: 'deepseek-chat',
        name: 'DeepSeek V4.1 (Flash)',
        contextWindow: 128000,
        maxOutputTokens: 16384,
        supportsVision: true,
        supportsTools: true,
        tier: 'fast',
        pricing: { inputPer1k: 0.00014, outputPer1k: 0.00028 },
      },
    ],
  },
];

export function getProviderDefaults(type: ProviderType) {
  return KNOWN_PROVIDERS.find((p) => p.type === type);
}

export function createDefaultProviderConnection(type: ProviderType): ProviderConnection {
  const defaults = getProviderDefaults(type);
  return {
    id: crypto.randomUUID(),
    name: defaults?.defaultName ?? type,
    type,
    baseUrl: defaults?.defaultBaseUrl ?? '',
    enabled: false,
    models: defaults?.models ?? [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}
