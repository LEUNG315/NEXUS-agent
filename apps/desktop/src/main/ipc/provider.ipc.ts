import { ipcMain } from 'electron';
import { IPC_CHANNELS } from '@nexus-ai/shared';
import type { ProviderConnection } from '@nexus-ai/shared';
import { ProviderRepository } from '@nexus-ai/storage';

let providerRepo: ProviderRepository | null = null;

export function setProviderRepository(repo: ProviderRepository): void {
  providerRepo = repo;
}

export function registerProviderIpc(): void {
  ipcMain.handle(IPC_CHANNELS.PROVIDER_LIST, async (): Promise<ProviderConnection[]> => {
    if (!providerRepo) return [];
    return providerRepo.list();
  });

  ipcMain.handle(
    IPC_CHANNELS.PROVIDER_CREATE,
    async (_event, config: ProviderConnection): Promise<ProviderConnection> => {
      if (!providerRepo) throw new Error('Storage not initialized');
      return providerRepo.create(config);
    },
  );

  ipcMain.handle(
    IPC_CHANNELS.PROVIDER_UPDATE,
    async (_event, config: ProviderConnection): Promise<ProviderConnection | undefined> => {
      if (!providerRepo) throw new Error('Storage not initialized');
      return providerRepo.update(config);
    },
  );

  ipcMain.handle(
    IPC_CHANNELS.PROVIDER_DELETE,
    async (_event, id: string): Promise<{ deleted: string }> => {
      if (!providerRepo) throw new Error('Storage not initialized');
      providerRepo.delete(id);
      return { deleted: id };
    },
  );
}
