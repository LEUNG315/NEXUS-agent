export interface AppSettings {
  theme: 'light' | 'dark' | 'system';
  language: string;
  defaultProvider?: string;
  defaultModel?: string;
  maxContextTokens: number;
  workspacePath: string;
  dataPath: string;
}

export interface HarnessConfig {
  providersPath: string;
  vaultPath: string;
  maxRetries: number;
  requestTimeout: number;
  rateLimitPerMinute: number;
}

export interface StorageConfig {
  dbPath: string;
  knowledgePath: string;
  logsPath: string;
  cachePath: string;
}

export interface UiPreferences {
  sidebarOpen: boolean;
  fontSize: 'small' | 'medium' | 'large';
  showTokenCount: boolean;
  showTimestamps: boolean;
  enterToSend: boolean;
}
