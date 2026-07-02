// BackgroundTaskTracker — tracks running background tasks for TaskOutput, TaskStop, Monitor, Bash tools
import type { ChildProcess } from 'node:child_process';

export interface BackgroundTask {
  taskId: string;
  child: ChildProcess;
  stdout: string;
  stderr: string;
  status: 'running' | 'done' | 'error';
  startTime: number;
  endTime?: number;
  exitCode?: number | null;
}

export class BackgroundTaskTracker {
  private tasks: Map<string, BackgroundTask> = new Map();
  private cleanupInterval: ReturnType<typeof setInterval>;

  constructor() {
    this.cleanupInterval = setInterval(() => this.cleanup(), 60_000);
  }

  track(taskId: string, child: ChildProcess): BackgroundTask {
    const task: BackgroundTask = {
      taskId,
      child,
      stdout: '',
      stderr: '',
      status: 'running',
      startTime: Date.now(),
    };

    child.stdout?.on('data', (data: Buffer) => {
      task.stdout += data.toString();
    });

    child.stderr?.on('data', (data: Buffer) => {
      task.stderr += data.toString();
    });

    child.on('close', (code) => {
      task.status = code === 0 ? 'done' : 'error';
      task.endTime = Date.now();
      task.exitCode = code;
    });

    child.on('error', () => {
      task.status = 'error';
      task.endTime = Date.now();
    });

    this.tasks.set(taskId, task);
    return task;
  }

  get(taskId: string): BackgroundTask | undefined {
    return this.tasks.get(taskId);
  }

  stop(taskId: string): boolean {
    const task = this.tasks.get(taskId);
    if (!task || task.status !== 'running') return false;
    task.child.kill();
    task.status = 'error';
    task.endTime = Date.now();
    return true;
  }

  list(): BackgroundTask[] {
    return Array.from(this.tasks.values());
  }

  private cleanup(): void {
    const now = Date.now();
    for (const [id, task] of this.tasks) {
      if (task.status !== 'running' && now - (task.endTime ?? task.startTime) > 300_000) {
        this.tasks.delete(id);
      }
    }
  }

  destroy(): void {
    clearInterval(this.cleanupInterval);
    for (const task of this.tasks.values()) {
      if (task.status === 'running') {
        task.child.kill();
      }
    }
    this.tasks.clear();
  }
}

// Module-level singleton
let instance: BackgroundTaskTracker | null = null;

export function getBackgroundTaskTracker(): BackgroundTaskTracker {
  if (!instance) {
    instance = new BackgroundTaskTracker();
  }
  return instance;
}

export function setBackgroundTaskTracker(tracker: BackgroundTaskTracker): void {
  instance = tracker;
}
