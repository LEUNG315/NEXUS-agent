import { create } from 'zustand';
import type { ChatSession, UnifiedMessage } from '@nexus-ai/shared';

interface ChatState {
  sessions: ChatSession[];
  activeSessionId: string | null;
  messages: UnifiedMessage[];
  isStreaming: boolean;
  streamingContent: string;

  setSessions: (sessions: ChatSession[]) => void;
  setActiveSession: (id: string) => void;
  setMessages: (messages: UnifiedMessage[]) => void;
  addMessage: (message: UnifiedMessage) => void;
  setStreaming: (isStreaming: boolean) => void;
  appendStreamingContent: (content: string) => void;
  clearStreamingContent: () => void;
}

export const useChatStore = create<ChatState>((set) => ({
  sessions: [],
  activeSessionId: null,
  messages: [],
  isStreaming: false,
  streamingContent: '',

  setSessions: (sessions) => set({ sessions }),
  setActiveSession: (id) => set({ activeSessionId: id }),
  setMessages: (messages) => set({ messages }),
  addMessage: (message) => set((s) => ({ messages: [...s.messages, message] })),
  setStreaming: (isStreaming) => set({ isStreaming }),
  appendStreamingContent: (content) =>
    set((s) => ({ streamingContent: s.streamingContent + content })),
  clearStreamingContent: () => set({ streamingContent: '' }),
}));
