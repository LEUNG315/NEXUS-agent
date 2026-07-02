// SessionCheckpointManager — session-level snapshots for /rewind and crash recovery
import { mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, unlinkSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { getStateStore } from './StateStore.js';
import { getAuditLogger } from '../security/AuditLogger.js';

export interface SessionCheckpoint {
  id: string;
  timestamp: string;
  messageCount: number;
  sessionId: string;
  // File state: map of filePath → lastModified time at checkpoint
  fileSnapshots: Array<{ path: string; mtime: string; size: number }>;
  // State snapshot: embedded for fast restore
  todoCount: number;
  planTitle: string | null;
  pendingApprovalCount: number;
  agentTaskCount: number;
  // Full state blob for restore
  stateSnapshot: any;
}

export class SessionCheckpointManager {
  private checkpointDir: string;
  private maxCheckpoints = 20;

  constructor(baseDir = process.cwd()) {
    this.checkpointDir = resolve(baseDir, '.nexus', 'checkpoints');
    mkdirSync(this.checkpointDir, { recursive: true });
  }

  /** Create a session checkpoint. Returns checkpoint ID. */
  create(sessionId: string, messageCount: number): SessionCheckpoint | null {
    try {
      const id = `session-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const state = getStateStore().getFullState();

      // Collect file snapshots from checkpoint dir
      const fileSnapshots: Array<{ path: string; mtime: string; size: number }> = [];
      const files = readdirSync(this.checkpointDir).filter(f => f.startsWith('ckpt_'));
      for (const f of files) {
        try {
          const s = statSync(resolve(this.checkpointDir, f));
          fileSnapshots.push({ path: f, mtime: s.mtime.toISOString(), size: s.size });
        } catch { /* file gone */ }
      }

      const checkpoint: SessionCheckpoint = {
        id,
        timestamp: new Date().toISOString(),
        messageCount,
        sessionId,
        fileSnapshots: fileSnapshots.slice(0, 50),
        todoCount: state.todoList.length,
        planTitle: state.activePlan?.title ?? null,
        pendingApprovalCount: state.pendingApprovals.length,
        agentTaskCount: state.agentTasks.length,
        stateSnapshot: state,
      };

      const ckptFile = resolve(this.checkpointDir, `${id}.json`);
      writeFileSync(ckptFile, JSON.stringify(checkpoint, null, 2), 'utf-8');
      getStateStore().setLastCheckpoint(id);
      getAuditLogger().logCheckpoint(id, 'save', sessionId);

      // Cap checkpoints
      this.pruneOld();
      return checkpoint;
    } catch {
      return null;
    }
  }

  /** List all session checkpoints, newest first. */
  list(): Array<{ id: string; timestamp: string; messageCount: number; todoCount: number; planTitle: string | null }> {
    try {
      if (!existsSync(this.checkpointDir)) return [];
      return readdirSync(this.checkpointDir)
        .filter(f => f.startsWith('session-') && f.endsWith('.json'))
        .map(f => {
          try {
            const ckpt: SessionCheckpoint = JSON.parse(readFileSync(resolve(this.checkpointDir, f), 'utf-8'));
            return { id: ckpt.id, timestamp: ckpt.timestamp, messageCount: ckpt.messageCount, todoCount: ckpt.todoCount, planTitle: ckpt.planTitle };
          } catch { return null; }
        })
        .filter((x): x is NonNullable<typeof x> => x !== null)
        .sort((a, b) => b.timestamp.localeCompare(a.timestamp));
    } catch {
      return [];
    }
  }

  /** Get full checkpoint by ID. */
  get(id: string): SessionCheckpoint | null {
    try {
      const ckptFile = resolve(this.checkpointDir, `${id}.json`);
      if (!existsSync(ckptFile)) return null;
      return JSON.parse(readFileSync(ckptFile, 'utf-8'));
    } catch {
      return null;
    }
  }

  /** Restore state from a checkpoint with mode control.
   *  - 'all' (default): restore both state AND file checkpoints
   *  - 'files-only': restore only file checkpoints, keep conversation state
   *  - 'conv-only': restore only todo/plan/approvals, keep file state */
  restore(id: string, mode: 'all' | 'files-only' | 'conv-only' = 'all'): SessionCheckpoint | null {
    const ckpt = this.get(id);
    if (!ckpt) return null;
    try {
      if (mode === 'all' || mode === 'conv-only') {
        if (ckpt.stateSnapshot) {
          getStateStore().restoreFullState(ckpt.stateSnapshot);
        }
      }
      // files-only: file checkpoints are handled by the existing CheckpointManager which
      // was synchronized at checkpoint time. The caller handles file restore separately.
      getAuditLogger().logCheckpoint(id, 'undo', ckpt.sessionId);
      return ckpt;
    } catch {
      return null;
    }
  }

  /** Delete a checkpoint. */
  delete(id: string): void {
    try {
      const ckptFile = resolve(this.checkpointDir, `${id}.json`);
      if (existsSync(ckptFile)) unlinkSync(ckptFile);
    } catch { /* ok */ }
  }

  /** Get the latest checkpoint. */
  getLatest(): SessionCheckpoint | null {
    const list = this.list();
    if (list.length === 0) return null;
    return this.get(list[0].id);
  }

  private pruneOld(): void {
    try {
      const files = readdirSync(this.checkpointDir)
        .filter(f => f.startsWith('session-') && f.endsWith('.json'))
        .sort()
        .reverse();
      while (files.length > this.maxCheckpoints) {
        try { unlinkSync(resolve(this.checkpointDir, files.pop()!)); } catch { /* ok */ }
      }
    } catch { /* ok */ }
  }
}

// Module singleton
let instance: SessionCheckpointManager | null = null;
export function getSessionCheckpointManager(): SessionCheckpointManager {
  if (!instance) instance = new SessionCheckpointManager();
  return instance;
}
