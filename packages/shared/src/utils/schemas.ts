import { z } from 'zod';

// Chat schemas
export const MessageRoleSchema = z.enum(['user', 'assistant', 'system', 'tool']);

export const UnifiedMessageSchema = z.object({
  id: z.string(),
  sessionId: z.string(),
  role: MessageRoleSchema,
  content: z.string(),
  createdAt: z.string(),
});

export const ChatRequestSchema = z.object({
  sessionId: z.string(),
  message: z.string(),
  providerId: z.string(),
  modelId: z.string(),
  credentialId: z.string().optional(),
  skillId: z.string().optional(),
});

// Provider schemas
export const ProviderTypeSchema = z.enum([
  'openai',
  'anthropic',
  'gemini',
  'openrouter',
  'deepseek',
  'ollama',
]);

export const ModelInfoSchema = z.object({
  id: z.string(),
  name: z.string(),
  contextWindow: z.number(),
  maxOutputTokens: z.number(),
  supportsVision: z.boolean(),
  supportsTools: z.boolean(),
  tier: z.enum(['fast', 'balanced', 'capable']),
  pricing: z.object({
    inputPer1k: z.number(),
    outputPer1k: z.number(),
  }),
});

export const ProviderConnectionSchema = z.object({
  id: z.string(),
  name: z.string(),
  type: ProviderTypeSchema,
  baseUrl: z.string(),
  enabled: z.boolean(),
  models: z.array(ModelInfoSchema),
  createdAt: z.string(),
  updatedAt: z.string(),
});

// Vault schemas
export const VaultUnlockRequestSchema = z.object({
  masterPassword: z.string().min(1, 'Master password is required'),
});

export const ApiKeyCredentialSchema = z.object({
  connectionId: z.string(),
  key: z.string().min(1, 'API key is required'),
  label: z.string(),
});
