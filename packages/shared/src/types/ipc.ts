// IPC channel name constants

export const IPC_CHANNELS = {
  // Chat
  CHAT_STREAM: 'chat:stream',
  CHAT_STOP: 'chat:stop',

  // Provider
  PROVIDER_LIST: 'provider:list',
  PROVIDER_CREATE: 'provider:create',
  PROVIDER_UPDATE: 'provider:update',
  PROVIDER_DELETE: 'provider:delete',

  // Vault
  VAULT_LOCK: 'vault:lock',
  VAULT_UNLOCK: 'vault:unlock',
  VAULT_STATUS: 'vault:status',
  VAULT_STORE_KEY: 'vault:store-key',
  VAULT_GET_KEY: 'vault:get-key',

  // Session
  SESSION_LIST: 'session:list',
  SESSION_CREATE: 'session:create',
  SESSION_DELETE: 'session:delete',
  SESSION_GET_MESSAGES: 'session:get-messages',

  // Knowledge
  KNOWLEDGE_IMPORT: 'knowledge:import',
  KNOWLEDGE_LIST: 'knowledge:list',
  KNOWLEDGE_DELETE: 'knowledge:delete',
  KNOWLEDGE_SEARCH: 'knowledge:search',

  // Export
  EXPORT_SESSION: 'export:session',

  // Skills
  SKILL_LIST: 'skill:list',
  SKILL_CREATE: 'skill:create',
  SKILL_UPDATE: 'skill:update',
  SKILL_DELETE: 'skill:delete',

  // Dashboard
  DASHBOARD_STATS: 'dashboard:stats',
  DASHBOARD_EVOLUTION: 'dashboard:evolution',
  DASHBOARD_MEMORY: 'dashboard:memory',

  // Settings
  SETTINGS_UPDATE: 'settings:update',
  SETTINGS_GET: 'settings:get',
} as const;

export type IpcChannel = (typeof IPC_CHANNELS)[keyof typeof IPC_CHANNELS];

export interface SettingsState {
  theme?: 'light' | 'dark' | 'system';
  permissionMode: 'default' | 'auto' | 'plan' | 'acceptEdits' | 'bypass' | 'strict';
  sandboxMode: 'off' | 'warn' | 'strict';
  auditEnabled: boolean;
  autoUpdateEnabled?: boolean;
  compactThreshold: number;
  maxTurns: number;
}

// Request/Response types for each channel
export interface ChatStreamRequest {
  sessionId: string;
  message: string;
  providerId: string;
  modelId: string;
  skillId?: string;
}

export interface ProviderListResponse {
  connections: import('./provider.js').ProviderConnection[];
}

export interface VaultStatusResponse {
  locked: boolean;
}

export interface VaultUnlockRequest {
  masterPassword: string;
}

export interface DashboardStatsResponse {
  totalTokens: number;
  totalCost: number;
  requestCount: number;
  activeSessions: number;
  cacheHitRatio: number;
  cacheHitTrend: Array<{ date: string; ratio: number }>;
  usageByModel: Array<{ modelId: string; tokens: number; cost: number }>;
  sessionBreakdown: Array<{
    sessionId: string;
    sessionTitle: string;
    tokens: number;
    cost: number;
    messageCount: number;
  }>;
  dailyUsage: Array<{ date: string; tokens: number }>;
}

export interface EvolutionStatsResponse {
  experienceCount: number;
  lessonCount: number;
  confirmedLessons: number;
  activeRules: number;
  generatedTools: number;
  successRate: number;
  topTags: Array<{ tag: string; count: number }>;
  recentLessons: Array<{
    condition: string;
    recommendation: string;
    confidence: number;
    createdAt: string;
  }>;
}

export interface MemoryTierStatsResponse {
  tiers: Array<{
    tier: 'L1' | 'L2' | 'L3' | 'L4';
    label: string;
    entryCount: number;
    lastHitAt: string | null;
    hitRate: number;
    storageBytes: number;
  }>;
}
