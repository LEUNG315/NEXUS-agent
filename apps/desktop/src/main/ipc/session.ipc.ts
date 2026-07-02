import { ipcMain } from 'electron';
import { IPC_CHANNELS } from '@nexus-ai/shared';
import type { ChatSession, UnifiedMessage } from '@nexus-ai/shared';
import { SessionRepository, MessageRepository } from '@nexus-ai/storage';

let sessionRepo: SessionRepository | null = null;
let messageRepo: MessageRepository | null = null;

export function setRepositories(session: SessionRepository, message: MessageRepository): void {
  sessionRepo = session;
  messageRepo = message;
}

export function registerSessionIpc(): void {
  ipcMain.handle(IPC_CHANNELS.SESSION_LIST, async (): Promise<ChatSession[]> => {
    if (!sessionRepo) return [];
    return sessionRepo.list();
  });

  ipcMain.handle(
    IPC_CHANNELS.SESSION_CREATE,
    async (_event, session: ChatSession): Promise<ChatSession> => {
      if (!sessionRepo) throw new Error('Storage not initialized');
      return sessionRepo.create(session);
    },
  );

  ipcMain.handle(
    IPC_CHANNELS.SESSION_DELETE,
    async (_event, id: string): Promise<{ deleted: string }> => {
      if (!sessionRepo) throw new Error('Storage not initialized');
      messageRepo?.deleteBySession(id);
      sessionRepo.delete(id);
      return { deleted: id };
    },
  );

  ipcMain.handle(
    IPC_CHANNELS.SESSION_GET_MESSAGES,
    async (_event, id: string): Promise<UnifiedMessage[]> => {
      if (!messageRepo) return [];
      return messageRepo.getBySession(id);
    },
  );
}
