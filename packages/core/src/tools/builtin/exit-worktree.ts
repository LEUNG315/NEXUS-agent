import { execSync } from 'node:child_process';
import type { ToolManifest, ToolResult } from '@nexus-ai/shared';

export const exitWorktreeTool: ToolManifest = {
  definition: {
    name: 'ExitWorktree',
    description:
      'Exits a worktree session and returns to the original working directory. Use action "keep" to leave the worktree on disk, or "remove" to delete it.',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          description: '"keep" leaves the worktree and branch on disk; "remove" deletes both.',
          enum: ['keep', 'remove'],
        },
        discard_changes: {
          type: 'boolean',
          description:
            'Required true when action is "remove" and the worktree has uncommitted files or unmerged commits.',
        },
      },
      required: ['action'],
    },
    requiresConfirmation: true,
  },
  permission: 'ask-user',
  handler: async (args: Record<string, unknown>): Promise<ToolResult> => {
    const action = args.action as string;
    const discardChanges = (args.discard_changes as boolean) ?? false;

    if (action !== 'keep' && action !== 'remove') {
      return {
        toolCallId: '',
        output: '',
        error: `Invalid action: "${action}". Must be "keep" or "remove".`,
      };
    }

    if (action === 'keep') {
      return {
        toolCallId: '',
        output: JSON.stringify({ success: true, action: 'keep' }),
      };
    }

    // Remove action
    try {
      // Check if we're in a worktree
      const currentPath = process.cwd();
      const list = execSync('git worktree list', { encoding: 'utf-8' });
      const worktrees = list.split('\n').filter(Boolean);
      const currentWorktree = worktrees.find((w: string) => w.startsWith(currentPath));

      if (!currentWorktree) {
        return {
          toolCallId: '',
          output: JSON.stringify({
            success: false,
            error: 'Current directory is not a git worktree.',
          }),
        };
      }

      // Check for uncommitted changes if not discarding
      if (!discardChanges) {
        try {
          const status = execSync('git status --porcelain', { encoding: 'utf-8', cwd: currentPath });
          if (status.trim()) {
            return {
              toolCallId: '',
              output: JSON.stringify({
                success: false,
                error: 'Worktree has uncommitted changes. Use discard_changes=true to force removal, or commit/stash changes first.',
                uncommittedFiles: status.trim().split('\n').slice(0, 20),
              }),
            };
          }
        } catch { /* proceed */ }
      }

      // Remove the worktree
      execSync(`git worktree remove "${currentPath}" --force`, { stdio: 'pipe', encoding: 'utf-8' });

      return {
        toolCallId: '',
        output: JSON.stringify({
          success: true,
          action: 'remove',
          path: currentPath,
          discard_changes: discardChanges,
        }),
      };
    } catch (err) {
      return {
        toolCallId: '',
        output: '',
        error: `Failed to remove worktree: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  },
};
