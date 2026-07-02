// ResumeManager — crash recovery and session resumption
import { existsSync, readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';

export interface ResumeResult {
  recovered: boolean;
  lastCheckpointId: string | null;
  lastActivity: string;
  unfinishedAgentTasks: number;
  pendingApprovals: number;
}

interface ApprovalsFile {
  entries?: Array<{ toolName: string; decision: string }>;
}

export class ResumeManager {
  private baseDir: string;

  constructor(baseDir?: string) {
    this.baseDir = baseDir ?? resolve(process.cwd(), '.nexus');
  }

  /** Check if there is recoverable state from a previous (possibly crashed) session. */
  check(): ResumeResult {
    const cpFile = resolve(this.baseDir, 'checkpoints', 'checkpoints.jsonl');
    let lastCkpt: { ts: string; file: string; sessionId: string } | null = null;
    let unfinishedAgents = 0;

    // Check checkpoints file
    if (existsSync(cpFile)) {
      try {
        const lines = readFileSync(cpFile, 'utf-8').trim().split('\n');
        if (lines.length > 0 && lines[0]) {
          lastCkpt = JSON.parse(lines[lines.length - 1]);
        }
      } catch { /* ignore */ }
    }

    // Check for running agent state
    const agentsDir = resolve(this.baseDir, 'agents');
    if (existsSync(agentsDir)) {
      try {
        const files = readdirSync(agentsDir).filter(f => f.endsWith('.json'));
        for (const f of files) {
          try {
            const data = JSON.parse(readFileSync(resolve(agentsDir, f), 'utf-8'));
            if (data.status === 'running') unfinishedAgents++;
          } catch { /* skip */ }
        }
      } catch { /* ignore */ }
    }

    // Check pending approvals
    let pendingApprovals = 0;
    const approvalsPath = resolve(this.baseDir, 'config', 'approvals.json');
    if (existsSync(approvalsPath)) {
      try {
        const approvals = JSON.parse(readFileSync(approvalsPath, 'utf-8'));
        // Pending approvals are those requiring confirmation not yet decided
        pendingApprovals = (approvals.pending?.length) ?? 0;
      } catch { /* ignore */ }
    }

    return {
      recovered: lastCkpt !== null || unfinishedAgents > 0,
      lastCheckpointId: lastCkpt?.ts ?? null,
      lastActivity: lastCkpt?.file ?? '',
      unfinishedAgentTasks: unfinishedAgents,
      pendingApprovals,
    };
  }

  /** Resume from the last checkpoint. */
  resume(): ResumeResult {
    // Mark the last checkpoint as a recovery point
    const cpFile = resolve(this.baseDir, 'checkpoints', 'checkpoints.jsonl');
    if (existsSync(cpFile)) {
      try {
        const lines = readFileSync(cpFile, 'utf-8').trim().split('\n');
        if (lines.length > 0) {
          const lastLine = lines[lines.length - 1];
          const entry = JSON.parse(lastLine);
          // Append a recovery marker
          lines.push(JSON.stringify({
            ts: new Date().toISOString(),
            file: `recovery:${entry.file ?? ''}`,
            sessionId: entry.sessionId ?? '',
            recovery: true,
          }));
          writeFileSync(cpFile, lines.join('\n') + '\n', 'utf-8');
        }
      } catch { /* ignore */ }
    }

    return this.check();
  }

  /** Clean up state (call on normal exit). */
  cleanup(): void {
    // Mark running agents as failed
    const agentsDir = resolve(this.baseDir, 'agents');
    if (existsSync(agentsDir)) {
      try {
        const files = readdirSync(agentsDir).filter(f => f.endsWith('.json'));
        for (const f of files) {
          try {
            const agentPath = resolve(agentsDir, f);
            const data = JSON.parse(readFileSync(agentPath, 'utf-8'));
            if (data.status === 'running') {
              data.status = 'failed';
              data.completedAt = new Date().toISOString();
              writeFileSync(agentPath, JSON.stringify(data, null, 2), 'utf-8');
            }
          } catch { /* skip */ }
        }
      } catch { /* ignore */ }
    }
  }
}

/** Module singleton. */
let instance: ResumeManager | null = null;
export function getResumeManager(): ResumeManager {
  if (!instance) instance = new ResumeManager();
  return instance;
}
