import React, { useState } from 'react';
import { ipc } from '../../lib/ipc.js';

interface ApiKeyDialogProps {
  providerId: string;
  providerName: string;
  onClose: () => void;
}

export const ApiKeyDialog: React.FC<ApiKeyDialogProps> = ({
  providerId,
  providerName,
  onClose,
}) => {
  const [apiKey, setApiKey] = useState('');
  const [label, setLabel] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSave = async () => {
    if (!apiKey.trim()) return;

    setSaving(true);
    setError(null);

    try {
      const vaultStatus = await ipc.vault.status();
      if (vaultStatus.locked) {
        setError('Vault is locked. Please unlock it first.');
        setSaving(false);
        return;
      }

      await ipc.vault.storeKey({
        providerId,
        key: apiKey.trim(),
        label: label.trim() || providerName,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save API key');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-content" onClick={(e) => e.stopPropagation()}>
        <h3>Set API Key — {providerName}</h3>
        <p className="modal-hint">
          Your API key will be encrypted and stored in the vault.
        </p>
        <div className="form-group">
          <label htmlFor="api-key-input">API Key</label>
          <input
            id="api-key-input"
            type="password"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            placeholder="sk-... or sk-ant-..."
            autoFocus
          />
        </div>
        <div className="form-group">
          <label htmlFor="api-key-label">Label (optional)</label>
          <input
            id="api-key-label"
            type="text"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder={providerName}
          />
        </div>
        {error && <p className="error-message">{error}</p>}
        <div className="modal-actions">
          <button className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button
            className="btn-primary"
            onClick={handleSave}
            disabled={!apiKey.trim() || saving}
          >
            {saving ? 'Encrypting...' : 'Save'}
          </button>
        </div>
      </div>
    </div>
  );
};
