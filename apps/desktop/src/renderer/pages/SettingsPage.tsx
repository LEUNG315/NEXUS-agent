import React, { useState, useEffect } from 'react';
import { ProviderManager } from '../components/settings/ProviderManager.js';
import { ApiKeyDialog } from '../components/settings/ApiKeyDialog.js';
import { useProviderStore } from '../stores/providerStore.js';
import { useSettingsStore, type PermissionMode, type SandboxMode } from '../stores/settingsStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { ipc } from '../lib/ipc.js';

const PERMISSION_MODES: { value: PermissionMode; label: string; desc: string }[] = [
  { value: 'default', label: 'Default', desc: 'Ask for permission on writes and network' },
  { value: 'plan', label: 'Plan', desc: 'Read-only planning mode, no writes allowed' },
  { value: 'acceptEdits', label: 'Accept Edits', desc: 'Auto-accept file edits, ask for others' },
  { value: 'strict', label: 'Strict', desc: 'Ask for every tool use' },
  { value: 'auto', label: 'Auto', desc: 'Auto-approve all tool uses' },
  { value: 'bypass', label: 'Bypass', desc: 'Skip all permission checks' },
];

const SANDBOX_MODES: { value: SandboxMode; label: string; desc: string }[] = [
  { value: 'off', label: 'Off', desc: 'Commands run directly on the host' },
  { value: 'warn', label: 'Warn', desc: 'Warn on dangerous commands but allow' },
  { value: 'strict', label: 'Strict', desc: 'All bash runs in Docker sandbox' },
];

export const SettingsPage: React.FC = () => {
  const vaultLocked = useSettingsStore((s) => s.vaultLocked);
  const setVaultLocked = useSettingsStore((s) => s.setVaultLocked);
  const theme = useSettingsStore((s) => s.theme);
  const setTheme = useSettingsStore((s) => s.setTheme);
  const permissionMode = useSettingsStore((s) => s.permissionMode);
  const setPermissionMode = useSettingsStore((s) => s.setPermissionMode);
  const sandboxMode = useSettingsStore((s) => s.sandboxMode);
  const setSandboxMode = useSettingsStore((s) => s.setSandboxMode);
  const auditEnabled = useSettingsStore((s) => s.auditEnabled);
  const setAuditEnabled = useSettingsStore((s) => s.setAuditEnabled);
  const autoUpdateEnabled = useSettingsStore((s) => s.autoUpdateEnabled);
  const setAutoUpdateEnabled = useSettingsStore((s) => s.setAutoUpdateEnabled);
  const compactThreshold = useSettingsStore((s) => s.compactThreshold);
  const setCompactThreshold = useSettingsStore((s) => s.setCompactThreshold);
  const maxTurns = useSettingsStore((s) => s.maxTurns);
  const setMaxTurns = useSettingsStore((s) => s.setMaxTurns);

  const activeModal = useUiStore((s) => s.activeModal);
  const setActiveModal = useUiStore((s) => s.setActiveModal);
  const providers = useProviderStore((s) => s.providers);
  const [masterPassword, setMasterPassword] = useState('');
  const [vaultError, setVaultError] = useState<string | null>(null);

  useEffect(() => {
    ipc.vault.status().then((s) => setVaultLocked(s.locked)).catch(console.error);
  }, [setVaultLocked]);

  // Load settings from backend on mount
  useEffect(() => {
    ipc.settings.get().then((s) => {
      setTheme(s.theme as 'light' | 'dark' | 'system');
      setPermissionMode(s.permissionMode);
      setSandboxMode(s.sandboxMode);
      setAuditEnabled(s.auditEnabled);
      setAutoUpdateEnabled(s.autoUpdateEnabled || true);
      setCompactThreshold(s.compactThreshold);
      setMaxTurns(s.maxTurns);
    }).catch(console.error);
  }, []);

  // Push settings to backend when they change
  useEffect(() => {
    ipc.settings.update({
      permissionMode,
      sandboxMode,
      auditEnabled,
      compactThreshold,
      maxTurns,
    }).catch(console.error);
  }, [permissionMode, sandboxMode, auditEnabled, compactThreshold, maxTurns]);

  const handleUnlock = async () => {
    setVaultError(null);
    try {
      await ipc.vault.unlock(masterPassword);
      setVaultLocked(false);
      setMasterPassword('');
    } catch (err) {
      setVaultError(err instanceof Error ? err.message : 'Failed to unlock vault');
    }
  };

  const handleLock = async () => {
    await ipc.vault.lock();
    setVaultLocked(true);
  };

  const apiKeyModal = activeModal?.startsWith('api-key:') ? activeModal : null;
  const providerId = apiKeyModal?.replace('api-key:', '') ?? '';
  const providerName = providers.find((p) => p.id === providerId)?.name ?? 'Unknown';

  return (
    <div className="settings-page">
      <h2>Settings</h2>

      <div className="settings-grid">
        <div className="settings-column">
          {/* Vault */}
          <div className="settings-section">
            <h3>Vault</h3>
            {vaultLocked ? (
              <div className="vault-unlock">
                <p style={{ fontSize: '13px', color: 'var(--text-secondary)', marginBottom: '8px' }}>
                  The vault stores your API keys encrypted with a master password.
                </p>
                <div className="form-group">
                  <label htmlFor="master-password">Master Password</label>
                  <input
                    id="master-password"
                    type="password"
                    value={masterPassword}
                    onChange={(e) => setMasterPassword(e.target.value)}
                    placeholder="Enter master password"
                    onKeyDown={(e) => e.key === 'Enter' && handleUnlock()}
                  />
                </div>
                {vaultError && <p className="error-message">{vaultError}</p>}
                <button className="btn-primary" onClick={handleUnlock} disabled={!masterPassword}>
                  Unlock Vault
                </button>
              </div>
            ) : (
              <div className="vault-unlocked">
                <p style={{ fontSize: '13px', color: 'var(--text-secondary)', marginBottom: '8px' }}>
                  Vault is unlocked. Your API keys are accessible.
                </p>
                <button className="btn-secondary" onClick={handleLock}>
                  Lock Vault
                </button>
              </div>
            )}
          </div>

          {/* Appearance */}
          <div className="settings-section">
            <h3>Appearance</h3>
            <div className="settings-subsection">
              <h4>Theme</h4>
              <select
                className="settings-select"
                value={theme}
                onChange={(e) => setTheme(e.target.value as 'light' | 'dark' | 'system')}
              >
                <option value="dark">Dark</option>
                <option value="light">Light</option>
                <option value="system">System</option>
              </select>
            </div>
          </div>

          {/* Permission */}
          <div className="settings-section">
            <h3>Permissions</h3>
            <div className="settings-subsection">
              <h4>Permission Mode</h4>
              <select
                className="settings-select"
                value={permissionMode}
                onChange={(e) => setPermissionMode(e.target.value as PermissionMode)}
              >
                {PERMISSION_MODES.map((m) => (
                  <option key={m.value} value={m.value}>{m.label}</option>
                ))}
              </select>
              <p style={{ fontSize: '12px', color: 'var(--text-secondary)', marginTop: '4px' }}>
                {PERMISSION_MODES.find((m) => m.value === permissionMode)?.desc}
              </p>
            </div>
          </div>

          {/* Sandbox */}
          <div className="settings-section">
            <h3>Sandbox</h3>
            <div className="settings-subsection">
              <h4>Sandbox Mode</h4>
              <select
                className="settings-select"
                value={sandboxMode}
                onChange={(e) => setSandboxMode(e.target.value as SandboxMode)}
              >
                {SANDBOX_MODES.map((m) => (
                  <option key={m.value} value={m.value}>{m.label}</option>
                ))}
              </select>
              <p style={{ fontSize: '12px', color: 'var(--text-secondary)', marginTop: '4px' }}>
                {SANDBOX_MODES.find((m) => m.value === sandboxMode)?.desc}
              </p>
            </div>
          </div>
        </div>

        <div className="settings-column">
          {/* Behavior */}
          <div className="settings-section">
            <h3>Behavior</h3>

            <div className="settings-subsection">
              <div className="settings-toggle">
                <span>Audit Logging</span>
                <button
                  className={`toggle-switch ${auditEnabled ? 'on' : ''}`}
                  onClick={() => setAuditEnabled(!auditEnabled)}
                  role="switch"
                  aria-checked={auditEnabled}
                />
              </div>
              <p style={{ fontSize: '12px', color: 'var(--text-secondary)' }}>
                Record all tool calls and permission decisions to audit log.
              </p>
            </div>

            <div className="settings-subsection">
              <div className="settings-toggle">
                <span>Auto Update</span>
                <button
                  className={`toggle-switch ${autoUpdateEnabled ? 'on' : ''}`}
                  onClick={() => setAutoUpdateEnabled(!autoUpdateEnabled)}
                  role="switch"
                  aria-checked={autoUpdateEnabled}
                />
              </div>
              <p style={{ fontSize: '12px', color: 'var(--text-secondary)' }}>
                Automatically check for and download updates.
              </p>
            </div>

            <div className="settings-subsection">
              <h4>Compaction Threshold</h4>
              <div className="settings-slider">
                <input
                  type="range"
                  min="50"
                  max="95"
                  value={compactThreshold}
                  onChange={(e) => setCompactThreshold(parseInt(e.target.value, 10))}
                />
                <span className="settings-slider-value">{compactThreshold}%</span>
              </div>
              <p style={{ fontSize: '12px', color: 'var(--text-secondary)', marginTop: '4px' }}>
                Context usage percentage that triggers automatic compaction.
              </p>
            </div>

            <div className="settings-subsection">
              <h4>Max Turns</h4>
              <div className="settings-slider">
                <input
                  type="range"
                  min="10"
                  max="200"
                  step="10"
                  value={maxTurns}
                  onChange={(e) => setMaxTurns(parseInt(e.target.value, 10))}
                />
                <span className="settings-slider-value">{maxTurns}</span>
              </div>
              <p style={{ fontSize: '12px', color: 'var(--text-secondary)', marginTop: '4px' }}>
                Maximum number of agent turns per session in godmode/goal mode.
              </p>
            </div>
          </div>

          {/* Audit Log Preview */}
          {auditEnabled && (
            <div className="settings-section">
              <h3>Audit Log</h3>
              <div className="audit-log-preview">
                {'[2026-07-01T12:00:00Z] tool:read file:/src/index.ts → allow (plan mode)\n[2026-07-01T12:00:05Z] tool:write file:/src/index.ts → deny (plan mode)\n[2026-07-01T12:00:10Z] permission:provider:anthropic → allow\n...'}
              </div>
              <p style={{ fontSize: '11px', color: 'var(--text-secondary)', marginTop: '4px' }}>
                Audit logs are stored in .nexus/logs/audit.jsonl
              </p>
            </div>
          )}
        </div>
      </div>

      <div className="settings-section">
        <h3>Providers</h3>
        <ProviderManager />
      </div>

      {apiKeyModal && (
        <ApiKeyDialog
          providerId={providerId}
          providerName={providerName}
          onClose={() => setActiveModal(null)}
        />
      )}
    </div>
  );
};
