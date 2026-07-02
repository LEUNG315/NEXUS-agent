export interface MemoryEntry {
  id: string;
  sessionId: string;
  content: string;
  importance: number;
  category: MemoryCategory;
  scope: MemoryScope;
  createdAt: string;
  metadata?: Record<string, unknown>;
}

export type MemoryCategory = 'fact' | 'preference' | 'decision' | 'summary' | 'pattern' | 'bug' | 'insight' | 'error';
export type MemoryScope = 'session' | 'cross-session' | 'profile';

export interface SessionMemory {
  sessionId: string;
  entries: MemoryEntry[];
  summary?: string;
}

export interface MemoryProfile {
  preferences: Record<string, string>;
  facts: string[];
  recentDecisions: string[];
}

export interface MemorySummarizeRequest {
  sessionId: string;
  messages: Array<{ role: string; content: string }>;
}
