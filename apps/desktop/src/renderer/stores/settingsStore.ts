import { create } from 'zustand';

export type PermissionMode = 'default' | 'plan' | 'acceptEdits' | 'strict' | 'auto' | 'bypass';
export type SandboxMode = 'off' | 'warn' | 'strict';

interface SettingsState {
  theme: 'light' | 'dark' | 'system';
  vaultLocked: boolean;
  permissionMode: PermissionMode;
  sandboxMode: SandboxMode;
  auditEnabled: boolean;
  autoUpdateEnabled: boolean;
  compactThreshold: number;
  maxTurns: number;

  setTheme: (theme: 'light' | 'dark' | 'system') => void;
  setVaultLocked: (locked: boolean) => void;
  setPermissionMode: (mode: PermissionMode) => void;
  setSandboxMode: (mode: SandboxMode) => void;
  setAuditEnabled: (enabled: boolean) => void;
  setAutoUpdateEnabled: (enabled: boolean) => void;
  setCompactThreshold: (threshold: number) => void;
  setMaxTurns: (turns: number) => void;
}

export const useSettingsStore = create<SettingsState>((set) => ({
  theme: 'dark',
  vaultLocked: true,
  permissionMode: 'default',
  sandboxMode: 'off',
  auditEnabled: true,
  autoUpdateEnabled: true,
  compactThreshold: 80,
  maxTurns: 50,

  setTheme: (theme) => set({ theme }),
  setVaultLocked: (locked) => set({ vaultLocked: locked }),
  setPermissionMode: (mode) => set({ permissionMode: mode }),
  setSandboxMode: (mode) => set({ sandboxMode: mode }),
  setAuditEnabled: (enabled) => set({ auditEnabled: enabled }),
  setAutoUpdateEnabled: (enabled) => set({ autoUpdateEnabled: enabled }),
  setCompactThreshold: (threshold) => set({ compactThreshold: threshold }),
  setMaxTurns: (turns) => set({ maxTurns: turns }),
}));
