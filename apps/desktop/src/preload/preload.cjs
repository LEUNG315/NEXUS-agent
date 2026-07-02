const { contextBridge, ipcRenderer } = require('electron');

const IPC_CHANNELS = {
  CHAT_STREAM: 'chat:stream',
  CHAT_STOP: 'chat:stop',
  PROVIDER_LIST: 'provider:list',
  PROVIDER_CREATE: 'provider:create',
  PROVIDER_UPDATE: 'provider:update',
  PROVIDER_DELETE: 'provider:delete',
  VAULT_LOCK: 'vault:lock',
  VAULT_UNLOCK: 'vault:unlock',
  VAULT_STATUS: 'vault:status',
  VAULT_STORE_KEY: 'vault:store-key',
  VAULT_GET_KEY: 'vault:get-key',
  SESSION_LIST: 'session:list',
  SESSION_CREATE: 'session:create',
  SESSION_DELETE: 'session:delete',
  SESSION_GET_MESSAGES: 'session:get-messages',
  KNOWLEDGE_IMPORT: 'knowledge:import',
  KNOWLEDGE_LIST: 'knowledge:list',
  KNOWLEDGE_DELETE: 'knowledge:delete',
  KNOWLEDGE_SEARCH: 'knowledge:search',
  EXPORT_SESSION: 'export:session',
  SKILL_LIST: 'skill:list',
  SKILL_CREATE: 'skill:create',
  SKILL_UPDATE: 'skill:update',
  SKILL_DELETE: 'skill:delete',
  DASHBOARD_STATS: 'dashboard:stats',
};

let streamPortCallback = null;

// Listen for the MessagePort from main process
ipcRenderer.on('chat:stream-port', (event) => {
  const port = event.ports[0];
  if (!port) return;

  port.onmessage = (msg) => {
    if (streamPortCallback) {
      streamPortCallback(msg.data);
      if (msg.data.type === 'done' || msg.data.type === 'error') {
        port.close();
      }
    }
  };
  port.start();
});

contextBridge.exposeInMainWorld('api', {
  chat: {
    stream: (request) => ipcRenderer.send(IPC_CHANNELS.CHAT_STREAM, request),
    stop: () => ipcRenderer.send(IPC_CHANNELS.CHAT_STOP),
    onStreamEvent: (callback) => {
      streamPortCallback = callback;
      return () => { streamPortCallback = null; };
    },
  },
  provider: {
    list: () => ipcRenderer.invoke(IPC_CHANNELS.PROVIDER_LIST),
    create: (config) => ipcRenderer.invoke(IPC_CHANNELS.PROVIDER_CREATE, config),
    update: (config) => ipcRenderer.invoke(IPC_CHANNELS.PROVIDER_UPDATE, config),
    delete: (id) => ipcRenderer.invoke(IPC_CHANNELS.PROVIDER_DELETE, id),
  },
  vault: {
    status: () => ipcRenderer.invoke(IPC_CHANNELS.VAULT_STATUS),
    unlock: (masterPassword) => ipcRenderer.invoke(IPC_CHANNELS.VAULT_UNLOCK, { masterPassword }),
    lock: () => ipcRenderer.invoke(IPC_CHANNELS.VAULT_LOCK),
    storeKey: (credential) => ipcRenderer.invoke(IPC_CHANNELS.VAULT_STORE_KEY, credential),
    getKey: (providerId) => ipcRenderer.invoke(IPC_CHANNELS.VAULT_GET_KEY, providerId),
  },
  session: {
    list: () => ipcRenderer.invoke(IPC_CHANNELS.SESSION_LIST),
    create: (session) => ipcRenderer.invoke(IPC_CHANNELS.SESSION_CREATE, session),
    delete: (id) => ipcRenderer.invoke(IPC_CHANNELS.SESSION_DELETE, id),
    getMessages: (id) => ipcRenderer.invoke(IPC_CHANNELS.SESSION_GET_MESSAGES, id),
  },
  knowledge: {
    import: (filePath) => ipcRenderer.invoke(IPC_CHANNELS.KNOWLEDGE_IMPORT, filePath),
    list: () => ipcRenderer.invoke(IPC_CHANNELS.KNOWLEDGE_LIST),
    delete: (id) => ipcRenderer.invoke(IPC_CHANNELS.KNOWLEDGE_DELETE, id),
    search: (query) => ipcRenderer.invoke(IPC_CHANNELS.KNOWLEDGE_SEARCH, query),
  },
  export: {
    session: (sessionId) => ipcRenderer.invoke(IPC_CHANNELS.EXPORT_SESSION, sessionId),
  },
  dashboard: {
    stats: () => ipcRenderer.invoke(IPC_CHANNELS.DASHBOARD_STATS),
  },
});
