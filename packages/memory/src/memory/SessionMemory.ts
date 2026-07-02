import type { MemoryEntry } from '@nexus-ai/shared';

const MAX_ENTRIES = 100;

/**
 * In-memory LRU cache for active session memory entries.
 * Keeps at most 100 entries per session, evicting least recently added.
 */
export class SessionMemory {
  private store = new Map<string, MemoryEntry[]>();

  get(sessionId: string): MemoryEntry[] {
    return this.store.get(sessionId) ?? [];
  }

  add(entry: MemoryEntry): void {
    let entries = this.store.get(entry.sessionId);
    if (!entries) {
      entries = [];
      this.store.set(entry.sessionId, entries);
    }

    // Update if already present, otherwise add
    const idx = entries.findIndex((e) => e.id === entry.id);
    if (idx >= 0) {
      entries[idx] = entry;
      // Move to end (most recently added)
      entries.push(entries.splice(idx, 1)[0]);
    } else {
      entries.push(entry);
      // Evict oldest if over max
      if (entries.length > MAX_ENTRIES) {
        entries.shift();
      }
    }
  }

  clear(sessionId: string): void {
    this.store.delete(sessionId);
  }

  updateImportance(entryId: string, importance: number): void {
    for (const entries of this.store.values()) {
      const entry = entries.find((e) => e.id === entryId);
      if (entry) {
        entry.importance = importance;
        return;
      }
    }
  }
}
