import { execSync } from 'node:child_process';
import type { ToolManifest, ToolResult } from '@nexus-ai/shared';

function sanitizeName(name: string): string {
  return name.replace(/[^a-zA-Z0-9._/-]/g, '').slice(0, 64);
}

export const enterWorktreeTool: ToolManifest = {
  definition: {
    name: 'EnterWorktree',
    description:
      'Creates or enters an isolated git worktree. Pass `name` to create a new worktree, or `path` to enter an existing one. If neither is provided, a random name is generated.',
    parameters: {
      type: 'object',
      properties: {
        name: {
          type: 'string',
          description:
            'Optional name for a new worktree. Segments may contain only letters, digits, dots, underscores, and dashes; max 64 chars total.',
        },
        path: {
          type: 'string',
          description:
            'Path to an existing worktree of the current repository. Must appear in `git worktree list` for the current repo. Mutually exclusive with `name`.',
        },
      },
      required: [],
    },
    requiresConfirmation: true,
  },
  permission: 'ask-user',
  handler: async (args: Record<string, unknown>): Promise<ToolResult> => {
    const name = args.name as string | undefined;
    const existingPath = args.path as string | undefined;

    // Check if we're in a git repo
    try {
      execSync('git rev-parse --git-dir', { stdio: 'pipe' });
    } catch {
      return {
        toolCallId: '',
        output: '',
        error: 'Not in a git repository. Worktree operations require a git repo.',
      };
    }

    // Enter an existing worktree
    if (existingPath) {
      try {
        const list = execSync('git worktree list', { encoding: 'utf-8' });
        const worktrees = list.split('\n').filter(Boolean);
        const found = worktrees.find((w: string) => w.startsWith(existingPath));
        if (!found) {
          return {
            toolCallId: '',
            output: JSON.stringify({
              success: false,
              error: `Worktree not found: ${existingPath}`,
              existingWorktrees: worktrees.map(w => w.split(/\s+/)[0]),
            }),
          };
        }
        return {
          toolCallId: '',
          output: JSON.stringify({ success: true, mode: 'enter', path: existingPath }),
        };
      } catch (err) {
        return {
          toolCallId: '',
          output: '',
          error: `Failed to list worktrees: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
    }

    // Create a new worktree
    const worktreeName = sanitizeName(name || `nexus-worktree-${Math.random().toString(36).slice(2, 10)}`);
    const worktreePath = `.claude/worktrees/${worktreeName}`;

    try {
      // Get default branch
      let defaultBranch = 'main';
      try {
        defaultBranch = execSync('git rev-parse --abbrev-ref origin/HEAD 2>/dev/null || git symbolic-ref refs/remotes/origin/HEAD 2>/dev/null', { encoding: 'utf-8' }).trim().replace('refs/remotes/', '');
      } catch {
        try {
          defaultBranch = execSync('git branch --show-current', { encoding: 'utf-8' }).trim();
        } catch { /* fallback to 'main' */ }
      }

      const branchName = `nexus/${worktreeName}`;
      execSync(`git worktree add ${worktreePath} -b ${branchName} ${defaultBranch}`, {
        stdio: 'pipe',
        encoding: 'utf-8',
      });

      const fullPath = execSync('git rev-parse --show-toplevel', { encoding: 'utf-8' }).trim();

      return {
        toolCallId: '',
        output: JSON.stringify({
          success: true,
          mode: 'create',
          name: worktreeName,
          path: worktreePath,
          branch: branchName,
          baseRef: defaultBranch,
          repoRoot: fullPath,
        }),
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      // Try fallback with just the worktree path (detached)
      try {
        execSync(`mkdir -p ${worktreePath} && git worktree add --detach ${worktreePath}`, {
          stdio: 'pipe',
          encoding: 'utf-8',
        });
        return {
          toolCallId: '',
          output: JSON.stringify({
            success: true,
            mode: 'create',
            name: worktreeName,
            path: worktreePath,
            detached: true,
            note: 'Created detached worktree (branch creation failed)',
          }),
        };
      } catch {
        return {
          toolCallId: '',
          output: '',
          error: `Failed to create worktree: ${msg}`,
        };
      }
    }
  },
};
