// CheckpointManager — file checkpoints before edits, supports /undo
// Ported from open-claude-code core/checkpoints.mjs
import { mkdirSync, writeFileSync, readFileSync, readdirSync, unlinkSync, existsSync } from 'node:fs';
import { resolve, relative, basename } from 'node:path';
import { randomBytes } from 'node:crypto';
import { getAuditLogger } from '../security/AuditLogger.js';

interface Checkpoint {
  id: string;
  filePath: string;
  relativePath: string;
  content: string;
  timestamp: string;
  size: number;
}

export class CheckpointManager {
  private checkpointDir: string;
  private history: string[] = [];
  maxCheckpoints = 50;

  constructor(baseDir = process.cwd()) {
    this.checkpointDir = resolve(baseDir, '.nexus', 'checkpoints');
    mkdirSync(this.checkpointDir, { recursive: true });
    this.loadHistory();
  }

  /** Save a file checkpoint before editing. Returns checkpoint ID. */
  save(filePath: string): string | null {
    const absPath = resolve(filePath);
    try {
      const content = readFileSync(absPath, 'utf-8');
      const id = `ckpt_${Date.now()}_${randomBytes(4).toString('hex')}`;

      const checkpoint: Checkpoint = {
        id,
        filePath: absPath,
        relativePath: relative(process.cwd(), absPath),
        content,
        timestamp: new Date().toISOString(),
        size: content.length,
      };

      const ckptFile = resolve(this.checkpointDir, `${id}.json`);
      writeFileSync(ckptFile, JSON.stringify(checkpoint));
      this.history.push(id);

      getAuditLogger().logCheckpoint(checkpoint.relativePath, 'save');

      while (this.history.length > this.maxCheckpoints) {
        const old = this.history.shift()!;
        try { unlinkSync(resolve(this.checkpointDir, `${old}.json`)); } catch { /* gone */ }
      }
      return id;
    } catch {
      return null;
    }
  }

  /** Undo the most recent checkpoint. Returns info about the restored file. */
  undo(): { filePath: string; restored: boolean } | null {
    if (this.history.length === 0) return null;
    const id = this.history.pop()!;
    const ckptFile = resolve(this.checkpointDir, `${id}.json`);
    try {
      const checkpoint: Checkpoint = JSON.parse(readFileSync(ckptFile, 'utf-8'));
      writeFileSync(checkpoint.filePath, checkpoint.content, 'utf-8');
      try { unlinkSync(ckptFile); } catch { /* ok */ }
      getAuditLogger().logCheckpoint(checkpoint.relativePath, 'undo');
      return { filePath: checkpoint.filePath, restored: true };
    } catch {
      return { filePath: id, restored: false };
    }
  }

  /** Undo a specific checkpoint by ID. */
  undoById(id: string): { filePath: string; restored: boolean } | null {
    const idx = this.history.indexOf(id);
    if (idx === -1) return null;
    this.history.splice(idx, 1);
    const ckptFile = resolve(this.checkpointDir, `${id}.json`);
    try {
      const checkpoint: Checkpoint = JSON.parse(readFileSync(ckptFile, 'utf-8'));
      writeFileSync(checkpoint.filePath, checkpoint.content, 'utf-8');
      try { unlinkSync(ckptFile); } catch { /* ok */ }
      return { filePath: checkpoint.filePath, restored: true };
    } catch {
      return { filePath: id, restored: false };
    }
  }

  /** List all checkpoints, newest first. */
  list(): Array<{ id: string; file: string; timestamp: string; size: number }> {
    const result: Array<{ id: string; file: string; timestamp: string; size: number }> = [];
    for (let i = this.history.length - 1; i >= 0; i--) {
      const ckptFile = resolve(this.checkpointDir, `${this.history[i]}.json`);
      try {
        const cp: Checkpoint = JSON.parse(readFileSync(ckptFile, 'utf-8'));
        result.push({ id: cp.id, file: cp.relativePath, timestamp: cp.timestamp, size: cp.size });
      } catch { /* skip corrupted */ }
    }
    return result;
  }

  private loadHistory(): void {
    try {
      if (!existsSync(this.checkpointDir)) return;
      const files = readdirSync(this.checkpointDir)
        .filter(f => f.endsWith('.json'))
        .map(f => ({
          name: f,
          time: f.replace('ckpt_', '').split('_')[0],
        }))
        .sort((a, b) => a.time.localeCompare(b.time))
        .map(f => f.name.replace('.json', ''));

      // Cap at max
      while (files.length > this.maxCheckpoints) {
        try { unlinkSync(resolve(this.checkpointDir, `${files.shift()!}.json`)); } catch { /* ok */ }
      }
      this.history = files;
    } catch { /* empty */ }
  }
}

// Module singleton
let instance: CheckpointManager | null = null;
export function getCheckpointManager(): CheckpointManager {
  if (!instance) instance = new CheckpointManager();
  return instance;
}
