import { ipcMain } from 'electron';
import { IPC_CHANNELS } from '@nexus-ai/shared';
import type { KnowledgeEngine } from '@nexus-ai/memory';

let knowledgeEngine: KnowledgeEngine | null = null;

export function setKnowledgeEngine(engine: KnowledgeEngine): void {
  knowledgeEngine = engine;
}

export function registerKnowledgeIpc(): void {
  ipcMain.handle(IPC_CHANNELS.KNOWLEDGE_IMPORT, async (_event, filePath: string) => {
    if (!knowledgeEngine) throw new Error('Knowledge engine not initialized');
    return knowledgeEngine.importDocument(filePath);
  });

  ipcMain.handle(IPC_CHANNELS.KNOWLEDGE_LIST, async () => {
    if (!knowledgeEngine) return [];
    return knowledgeEngine.listDocuments();
  });

  ipcMain.handle(IPC_CHANNELS.KNOWLEDGE_DELETE, async (_event, id: string) => {
    if (!knowledgeEngine) throw new Error('Knowledge engine not initialized');
    await knowledgeEngine.deleteDocument(id);
    return { deleted: id };
  });

  ipcMain.handle(IPC_CHANNELS.KNOWLEDGE_SEARCH, async (_event, query: string) => {
    if (!knowledgeEngine) return [];
    return knowledgeEngine.search(query);
  });
}
