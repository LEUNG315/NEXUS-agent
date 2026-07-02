import React from 'react';
import { useProviderStore } from '../../stores/providerStore.js';

export const ModelSelector: React.FC = () => {
  const providers = useProviderStore((s) => s.providers);
  const activeProviderId = useProviderStore((s) => s.activeProviderId);
  const setActiveProvider = useProviderStore((s) => s.setActiveProvider);

  const activeProvider = providers.find((p) => p.id === activeProviderId);

  if (providers.length === 0) {
    return (
      <div className="model-selector empty">
        <span>No providers configured</span>
        <a href="#" onClick={() => window.dispatchEvent(new CustomEvent('nav', { detail: 'settings' }))}>
          Add one
        </a>
      </div>
    );
  }

  return (
    <div className="model-selector">
      <select
        value={activeProviderId ?? ''}
        onChange={(e) => setActiveProvider(e.target.value)}
      >
        <option value="" disabled>
          Select a provider
        </option>
        {providers
          .filter((p) => p.enabled)
          .map((p) => (
            <optgroup key={p.id} label={p.name}>
              {p.models.map((m) => (
                <option key={`${p.id}:${m.id}`} value={p.id}>
                  {m.name}
                </option>
              ))}
            </optgroup>
          ))}
      </select>
    </div>
  );
};
