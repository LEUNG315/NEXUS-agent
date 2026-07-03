import type { ProviderConnection, ChatSession, UnifiedMessage, HarnessStreamEvent, ChatRequest, KnowledgeDocument, KnowledgeCitation, DashboardStatsResponse, EvolutionStatsResponse, MemoryTierStatsResponse, SettingsState } from '@nexus-ai/shared';

type DesktopApi = {
  chat: {
    stream: (request: ChatRequest) => void;
    stop: () => void;
    onStreamEvent: (callback: (event: HarnessStreamEvent) => void) => () => void;
  };
  provider: {
    list: () => Promise<ProviderConnection[]>;
    create: (config: ProviderConnection) => Promise<ProviderConnection>;
    update: (config: ProviderConnection) => Promise<ProviderConnection>;
    delete: (id: string) => Promise<{ deleted: string }>;
  };
  vault: {
    status: () => Promise<{ locked: boolean }>;
    unlock: (masterPassword: string) => Promise<{ success: boolean }>;
    lock: () => Promise<{ success: boolean }>;
    storeKey: (credential: { providerId: string; key: string; label: string }) => Promise<{ success: boolean }>;
    getKey: (providerId: string) => Promise<{ key: string } | null>;
  };
  session: {
    list: () => Promise<ChatSession[]>;
    create: (session: ChatSession) => Promise<ChatSession>;
    delete: (id: string) => Promise<{ deleted: string }>;
    getMessages: (id: string) => Promise<UnifiedMessage[]>;
  };
  knowledge: {
    import: (filePath: string) => Promise<KnowledgeDocument>;
    list: () => Promise<KnowledgeDocument[]>;
    delete: (id: string) => Promise<{ deleted: string }>;
    search: (query: string) => Promise<KnowledgeCitation[]>;
  };
  export: {
    session: (sessionId: string) => Promise<{ success: boolean; path?: string }>;
  };
  dashboard: {
    stats: () => Promise<DashboardStatsResponse>;
    evolution: () => Promise<EvolutionStatsResponse>;
    memory: () => Promise<MemoryTierStatsResponse>;
  };
  settings: {
    get: () => Promise<SettingsState>;
    update: (update: Partial<SettingsState>) => Promise<SettingsState>;
  };
  on: (channel: string, callback: (...args: any[]) => void) => () => void;
};

function getApi(): DesktopApi {
  if (typeof window === 'undefined' || !('api' in window)) {
    throw new Error('window.api is not available — are you running inside Electron?');
  }
  return (window as unknown as { api: DesktopApi }).api;
}

export const ipc = {
  get chat() { return getApi().chat; },
  get provider() { return getApi().provider; },
  get vault() { return getApi().vault; },
  get session() { return getApi().session; },
  get knowledge() { return getApi().knowledge; },
  get dashboard() { return getApi().dashboard; },
  get settings() { return getApi().settings; },
  get on() { return getApi().on; },
};
