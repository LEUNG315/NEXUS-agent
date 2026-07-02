import { ipcMain } from 'electron';
import { IPC_CHANNELS } from '@nexus-ai/shared';
import type { Vault } from '@nexus-ai/storage';

let vault: Vault | null = null;

export function setVault(v: Vault): void {
  vault = v;
}

export function getVault(): Vault | null {
  return vault;
}

export function registerVaultIpc(): void {
  ipcMain.handle(IPC_CHANNELS.VAULT_STATUS, async () => {
    if (!vault) return { locked: true };
    return { locked: vault.isLocked() };
  });

  ipcMain.handle(
    IPC_CHANNELS.VAULT_UNLOCK,
    async (_event, request: { masterPassword: string }) => {
      if (!vault) throw new Error('Vault not initialized');
      await vault.unlock(request.masterPassword);
      return { success: true };
    },
  );

  ipcMain.handle(IPC_CHANNELS.VAULT_LOCK, async () => {
    if (vault) vault.lock();
    return { success: true };
  });

  ipcMain.handle(
    IPC_CHANNELS.VAULT_STORE_KEY,
    async (
      _event,
      credential: { providerId: string; key: string; label: string },
    ) => {
      if (!vault) throw new Error('Vault not initialized');
      await vault.storeKey(credential.providerId, credential.key);
      return { success: true };
    },
  );

  ipcMain.handle(
    IPC_CHANNELS.VAULT_GET_KEY,
    async (_event, providerId: string) => {
      if (!vault || vault.isLocked()) return null;
      const key = vault.getKey(providerId);
      return key ? { key } : null;
    },
  );
}
