import { contextBridge, ipcRenderer } from 'electron';
import { IPC_CHANNELS } from '@nexus-ai/shared';
import type { ProviderConnection, ChatSession, UnifiedMessage, HarnessStreamEvent, ChatRequest, KnowledgeDocument, KnowledgeCitation, DashboardStatsResponse, SettingsState } from '@nexus-ai/shared';

let streamPortCallback: ((event: HarnessStreamEvent) => void) | null = null;

// Listen for the MessagePort from main process
ipcRenderer.on('chat:stream-port', (event) => {
  const port = event.ports[0];
  if (!port) return;

  port.onmessage = (msg: MessageEvent<HarnessStreamEvent>) => {
    if (streamPortCallback) {
      streamPortCallback(msg.data as HarnessStreamEvent);
      if (msg.data.type === 'done' || msg.data.type === 'error') {
        port.close();
      }
    }
  };
  port.start();
});

const api = {
  // Chat — uses MessageChannel for streaming
  chat: {
    stream: (request: ChatRequest) => {
      ipcRenderer.send(IPC_CHANNELS.CHAT_STREAM, request);
    },
    stop: () => {
      ipcRenderer.send(IPC_CHANNELS.CHAT_STOP);
    },
    onStreamEvent: (callback: (event: HarnessStreamEvent) => void) => {
      streamPortCallback = callback;
      return () => {
        streamPortCallback = null;
      };
    },
  },

  // Provider
  provider: {
    list: (): Promise<ProviderConnection[]> =>
      ipcRenderer.invoke(IPC_CHANNELS.PROVIDER_LIST),
    create: (config: ProviderConnection): Promise<ProviderConnection> =>
      ipcRenderer.invoke(IPC_CHANNELS.PROVIDER_CREATE, config),
    update: (config: ProviderConnection): Promise<ProviderConnection> =>
      ipcRenderer.invoke(IPC_CHANNELS.PROVIDER_UPDATE, config),
    delete: (id: string): Promise<{ deleted: string }> =>
      ipcRenderer.invoke(IPC_CHANNELS.PROVIDER_DELETE, id),
  },

  // Vault
  vault: {
    status: (): Promise<{ locked: boolean }> =>
      ipcRenderer.invoke(IPC_CHANNELS.VAULT_STATUS),
    unlock: (masterPassword: string): Promise<{ success: boolean }> =>
      ipcRenderer.invoke(IPC_CHANNELS.VAULT_UNLOCK, { masterPassword }),
    lock: (): Promise<{ success: boolean }> =>
      ipcRenderer.invoke(IPC_CHANNELS.VAULT_LOCK),
    storeKey: (credential: { providerId: string; key: string; label: string }): Promise<{ success: boolean }> =>
      ipcRenderer.invoke(IPC_CHANNELS.VAULT_STORE_KEY, credential),
    getKey: (providerId: string): Promise<{ key: string } | null> =>
      ipcRenderer.invoke(IPC_CHANNELS.VAULT_GET_KEY, providerId),
  },

  // Session
  session: {
    list: (): Promise<ChatSession[]> =>
      ipcRenderer.invoke(IPC_CHANNELS.SESSION_LIST),
    create: (session: Partial<ChatSession>): Promise<ChatSession> =>
      ipcRenderer.invoke(IPC_CHANNELS.SESSION_CREATE, session),
    delete: (id: string): Promise<{ deleted: string }> =>
      ipcRenderer.invoke(IPC_CHANNELS.SESSION_DELETE, id),
    getMessages: (id: string): Promise<UnifiedMessage[]> =>
      ipcRenderer.invoke(IPC_CHANNELS.SESSION_GET_MESSAGES, id),
  },

  // Knowledge
  knowledge: {
    import: (filePath: string): Promise<KnowledgeDocument> =>
      ipcRenderer.invoke(IPC_CHANNELS.KNOWLEDGE_IMPORT, filePath),
    list: (): Promise<KnowledgeDocument[]> =>
      ipcRenderer.invoke(IPC_CHANNELS.KNOWLEDGE_LIST),
    delete: (id: string): Promise<{ deleted: string }> =>
      ipcRenderer.invoke(IPC_CHANNELS.KNOWLEDGE_DELETE, id),
    search: (query: string): Promise<KnowledgeCitation[]> =>
      ipcRenderer.invoke(IPC_CHANNELS.KNOWLEDGE_SEARCH, query),
  },

  // Export
  export: {
    session: (sessionId: string): Promise<{ success: boolean; path?: string }> =>
      ipcRenderer.invoke(IPC_CHANNELS.EXPORT_SESSION, sessionId),
  },

  // Dashboard
  dashboard: {
    stats: (): Promise<DashboardStatsResponse> =>
      ipcRenderer.invoke(IPC_CHANNELS.DASHBOARD_STATS),
  },

  // Settings
  settings: {
    get: (): Promise<SettingsState> =>
      ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_GET),
    update: (update: Partial<SettingsState>): Promise<SettingsState> =>
      ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_UPDATE, update),
  },

  // Events from main process
  on: (channel: string, callback: (...args: any[]) => void) => {
    const validChannels = [
      'notification',
      'toggle-sidebar',
      'new-session',
      'update-available',
      'update-progress',
      'update-downloaded',
      'update-error',
    ];
    if (validChannels.includes(channel)) {
      const listener = (_event: Electron.IpcRendererEvent, ...args: any[]) => callback(...args);
      ipcRenderer.on(channel, listener);
      return () => {
        ipcRenderer.removeListener(channel, listener);
      };
    }
    return () => {};
  },
};

contextBridge.exposeInMainWorld('api', api);

export type DesktopApi = typeof api;
