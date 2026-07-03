// GitTimeMachine — snapshot and rollback for safe tool execution
// Creates git commits before write operations for instant rollback on failure.

import { execSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

export interface GitSnapshot {
  id: string;
  hash: string;
  message: string;
  timestamp: number;
  parentHash: string | null;
}

export class GitTimeMachine {
  private snapshots: GitSnapshot[] = [];
  private workDir: string;
  private enabled: boolean;
  private counter = 0;

  constructor(workDir?: string) {
    this.workDir = workDir ?? process.cwd();
    this.enabled = this.checkGitRepo();
  }

  get isEnabled(): boolean { return this.enabled; }
  get snapshotCount(): number { return this.snapshots.length; }

  /** Create a pre-operation snapshot. Returns the snapshot or null if git is unavailable. */
  createSnapshot(message?: string): GitSnapshot | null {
    if (!this.enabled) return null;

    try {
      this.counter++;
      const hash = execSync('git rev-parse --short HEAD', { cwd: this.workDir, encoding: 'utf-8', timeout: 5_000 }).trim();
      const parentHash = this.snapshots.length > 0
        ? this.snapshots[this.snapshots.length - 1].hash
        : null;
      const msg = message ?? `nexus-snapshot-${this.counter}`;

      // Stage all changes
      execSync('git add -A', { cwd: this.workDir, timeout: 10_000 });
      // Create commit (allow empty in case nothing changed)
      try {
        execSync(`git commit -m "${msg.replace(/"/g, '\\"')}"`, { cwd: this.workDir, timeout: 10_000 });
      } catch {
        // No changes to commit — that's fine, return the current hash as snapshot
        execSync('git commit --allow-empty -m "nexus-snapshot-${this.counter} (no changes)"', { cwd: this.workDir, timeout: 10_000 });
      }

      const newHash = execSync('git rev-parse --short HEAD', { cwd: this.workDir, encoding: 'utf-8', timeout: 5_000 }).trim();

      const snap: GitSnapshot = {
        id: `snap-${this.counter}`,
        hash: newHash,
        message: msg,
        timestamp: Date.now(),
        parentHash,
      };
      this.snapshots.push(snap);
      return snap;
    } catch (err) {
      return null;
    }
  }

  /** Rollback to the most recent snapshot. Restores file state and resets git. */
  restoreSnapshot(snapshotId?: string): boolean {
    if (!this.enabled || this.snapshots.length === 0) return false;

    try {
      let target: GitSnapshot;
      if (snapshotId) {
        const found = this.snapshots.find(s => s.id === snapshotId);
        if (!found) return false;
        target = found;
      } else {
        target = this.snapshots[this.snapshots.length - 1];
      }

      // Hard reset to the snapshot hash
      execSync(`git reset --hard ${target.hash}`, { cwd: this.workDir, timeout: 10_000 });
      // Clean untracked files
      execSync('git clean -fd', { cwd: this.workDir, timeout: 10_000 });

      // Remove snapshots after the restored one
      const idx = this.snapshots.findIndex(s => s.id === target.id);
      if (idx >= 0) {
        this.snapshots = this.snapshots.slice(0, idx + 1);
      }
      return true;
    } catch {
      return false;
    }
  }

  /** Restore to the state before the first snapshot was taken (the initial parent). */
  restoreToBaseline(): boolean {
    if (!this.enabled || this.snapshots.length === 0) return false;
    const first = this.snapshots[0];
    if (!first.parentHash) return false;

    try {
      execSync(`git reset --hard ${first.parentHash}`, { cwd: this.workDir, timeout: 10_000 });
      execSync('git clean -fd', { cwd: this.workDir, timeout: 10_000 });
      this.snapshots = [];
      return true;
    } catch {
      return false;
    }
  }

  /** List all snapshots. */
  listSnapshots(): GitSnapshot[] {
    return [...this.snapshots];
  }

  /** Discard all snapshots (no rollback, just clear tracking). */
  clearSnapshots(): void {
    this.snapshots = [];
    this.counter = 0;
  }

  private checkGitRepo(): boolean {
    try {
      const gitDir = resolve(this.workDir, '.git');
      if (!existsSync(gitDir)) return false;
      execSync('git rev-parse --git-dir', { cwd: this.workDir, encoding: 'utf-8', timeout: 3_000 });
      return true;
    } catch {
      return false;
    }
  }
}
