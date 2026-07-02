import React, { useEffect, useState } from 'react';
import { useProviderStore } from '../../stores/providerStore.js';
import { useUiStore } from '../../stores/uiStore.js';
import { createDefaultProviderConnection } from '@nexus-ai/shared';
import type { ProviderConnection, ProviderType } from '@nexus-ai/shared';
import { ipc } from '../../lib/ipc.js';

export const ProviderManager: React.FC = () => {
  const providers = useProviderStore((s) => s.providers);
  const setProviders = useProviderStore((s) => s.setProviders);
  const addProvider = useProviderStore((s) => s.addProvider);
  const updateProvider = useProviderStore((s) => s.updateProvider);
  const removeProvider = useProviderStore((s) => s.removeProvider);
  const setActiveModal = useUiStore((s) => s.setActiveModal);

  useEffect(() => {
    ipc.provider.list().then(setProviders).catch(console.error);
  }, [setProviders]);

  const handleAdd = async (type: ProviderType) => {
    const config = createDefaultProviderConnection(type);
    try {
      const created = await ipc.provider.create(config);
      addProvider(created);
    } catch (err) {
      console.error('Failed to add provider:', err);
    }
  };

  const handleToggle = async (provider: ProviderConnection) => {
    const updated = { ...provider, enabled: !provider.enabled, updatedAt: new Date().toISOString() };
    try {
      const result = await ipc.provider.update(updated);
      if (result) updateProvider(result);
    } catch (err) {
      console.error('Failed to toggle provider:', err);
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await ipc.provider.delete(id);
      removeProvider(id);
    } catch (err) {
      console.error('Failed to delete provider:', err);
    }
  };

  const handleSetApiKey = (providerId: string) => {
    setActiveModal(`api-key:${providerId}`);
  };

  return (
    <div className="provider-manager">
      <div className="provider-header">
        <h3>Providers</h3>
        <div className="provider-actions">
          <button className="btn-secondary" onClick={() => handleAdd('openai')}>
            Add OpenAI
          </button>
          <button className="btn-secondary" onClick={() => handleAdd('anthropic')}>
            Add Anthropic
          </button>
        </div>
      </div>

      {providers.length === 0 && (
        <p className="empty-state">No providers configured. Add a provider to start using AI models.</p>
      )}

      <div className="provider-list">
        {providers.map((provider) => (
          <div key={provider.id} className={`provider-card ${provider.enabled ? 'enabled' : 'disabled'}`}>
            <div className="provider-card-header">
              <span className="provider-name">{provider.name}</span>
              <span className={`provider-status ${provider.enabled ? 'on' : 'off'}`}>
                {provider.enabled ? 'Enabled' : 'Disabled'}
              </span>
            </div>
            <div className="provider-card-meta">
              <span>Type: {provider.type}</span>
              <span>URL: {provider.baseUrl}</span>
              <span>{provider.models.length} models</span>
            </div>
            <div className="provider-card-actions">
              <button onClick={() => handleToggle(provider)}>
                {provider.enabled ? 'Disable' : 'Enable'}
              </button>
              <button onClick={() => handleSetApiKey(provider.id)}>
                Set API Key
              </button>
              <button className="btn-danger" onClick={() => handleDelete(provider.id)}>
                Remove
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};
