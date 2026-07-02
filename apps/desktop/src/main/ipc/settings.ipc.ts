import { ipcMain } from 'electron';
import { IPC_CHANNELS } from '@nexus-ai/shared';
import type { SettingsState } from '@nexus-ai/shared';
import type { HarnessEngine } from '@nexus-ai/core';

let engine: HarnessEngine | null = null;
let settings: SettingsState = {
  permissionMode: 'default',
  sandboxMode: 'off',
  auditEnabled: true,
  compactThreshold: 80,
  maxTurns: 50,
};

export function setEngineForSettings(e: HarnessEngine): void {
  engine = e;
  // Apply current settings to engine
  engine.setPermissionMode(settings.permissionMode);
}

export function registerSettingsIpc(): void {
  ipcMain.handle(
    IPC_CHANNELS.SETTINGS_GET,
    async (): Promise<SettingsState> => {
      return { ...settings };
    },
  );

  ipcMain.handle(
    IPC_CHANNELS.SETTINGS_UPDATE,
    async (_event, update: Partial<SettingsState>): Promise<SettingsState> => {
      Object.assign(settings, update);

      // Apply to engine
      if (update.permissionMode && engine) {
        engine.setPermissionMode(update.permissionMode);
      }

      return { ...settings };
    },
  );
}
