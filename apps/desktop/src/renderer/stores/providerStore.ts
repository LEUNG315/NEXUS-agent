import { create } from 'zustand';
import type { ProviderConnection } from '@nexus-ai/shared';

interface ProviderState {
  providers: ProviderConnection[];
  activeProviderId: string | null;

  setProviders: (providers: ProviderConnection[]) => void;
  addProvider: (provider: ProviderConnection) => void;
  updateProvider: (provider: ProviderConnection) => void;
  removeProvider: (id: string) => void;
  setActiveProvider: (id: string) => void;
}

export const useProviderStore = create<ProviderState>((set) => ({
  providers: [],
  activeProviderId: null,

  setProviders: (providers) => set({ providers }),
  addProvider: (provider) =>
    set((s) => ({ providers: [...s.providers, provider] })),
  updateProvider: (provider) =>
    set((s) => ({
      providers: s.providers.map((p) => (p.id === provider.id ? provider : p)),
    })),
  removeProvider: (id) =>
    set((s) => ({
      providers: s.providers.filter((p) => p.id !== id),
      activeProviderId: s.activeProviderId === id ? null : s.activeProviderId,
    })),
  setActiveProvider: (id) => set({ activeProviderId: id }),
}));
