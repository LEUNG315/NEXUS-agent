export type ProviderType = 'openai' | 'anthropic' | 'gemini' | 'openrouter' | 'deepseek' | 'ollama';

export type ModelTier = 'fast' | 'balanced' | 'capable';

export type RoutingStrategy = 'manual' | 'cheapest' | 'fastest' | 'smart';

export interface ProviderConnection {
  id: string;
  name: string;
  type: ProviderType;
  baseUrl: string;
  enabled: boolean;
  models: ModelInfo[];
  createdAt: string;
  updatedAt: string;
}

export interface ModelInfo {
  id: string;
  name: string;
  contextWindow: number;
  maxOutputTokens: number;
  supportsVision: boolean;
  supportsTools: boolean;
  tier: ModelTier;
  pricing: {
    inputPer1k: number;
    outputPer1k: number;
  };
}

export interface ApiKeyCredential {
  id: string;
  connectionId: string;
  label: string;
  createdAt: string;
}

export interface ActiveProvider {
  connectionId: string;
  credentialId: string;
  modelId: string;
  effort?: import('./chat.js').ThinkingEffort;
  thinkingBudget?: number;
}
