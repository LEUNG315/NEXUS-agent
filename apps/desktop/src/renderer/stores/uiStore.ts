import { create } from 'zustand';

interface UiState {
  activePage: 'chat' | 'knowledge' | 'settings' | 'dashboard' | 'diff' | 'stream';
  sidebarOpen: boolean;
  activeModal: string | null;

  setPage: (page: 'chat' | 'knowledge' | 'settings' | 'dashboard' | 'diff' | 'stream') => void;
  setSidebarOpen: (open: boolean) => void;
  setActiveModal: (modal: string | null) => void;
}

export const useUiStore = create<UiState>((set) => ({
  activePage: 'chat',
  sidebarOpen: true,
  activeModal: null,

  setPage: (page) => set({ activePage: page }),
  setSidebarOpen: (open) => set({ sidebarOpen: open }),
  setActiveModal: (modal) => set({ activeModal: modal }),
}));
