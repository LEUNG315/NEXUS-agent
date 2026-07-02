import { readFileSync, existsSync, statSync } from 'node:fs';
import { resolve, isAbsolute } from 'node:path';
import type { ToolManifest, ToolResult } from '@nexus-ai/shared';
import { DEFAULTS } from '@nexus-ai/shared';

function getWorkspaceDir(): string {
  // Use WORKSPACE_DIR constant; in production this is configurable.
  // For now, default to cwd/workspace.
  return resolve(process.cwd(), DEFAULTS.WORKSPACE_DIR);
}

function isWithinWorkspace(filePath: string, workspaceDir: string): boolean {
  const resolvedPath = resolve(filePath);
  const resolvedWorkspace = resolve(workspaceDir);
  return resolvedPath.startsWith(resolvedWorkspace + '/') || resolvedPath === resolvedWorkspace;
}

export const fileReadTool: ToolManifest = {
  definition: {
    name: 'file-read',
    description: 'Read the contents of a file from the workspace directory.',
    parameters: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'Relative or absolute path to the file within the workspace directory.',
        },
      },
      required: ['path'],
    },
    requiresConfirmation: false,
    timeout: 15_000,
  },
  permission: 'ask-user',
  handler: async (args: Record<string, unknown>): Promise<ToolResult> => {
    const filePath = String(args.path ?? '');

    if (!filePath) {
      return {
        toolCallId: '',
        output: '',
        error: 'Missing required argument: path',
      };
    }

    const workspaceDir = getWorkspaceDir();
    const resolvedPath = isAbsolute(filePath) ? filePath : resolve(workspaceDir, filePath);

    if (!isWithinWorkspace(resolvedPath, workspaceDir)) {
      return {
        toolCallId: '',
        output: '',
        error: `Access denied: path must be within the workspace directory (${workspaceDir})`,
      };
    }

    if (!existsSync(resolvedPath)) {
      return {
        toolCallId: '',
        output: '',
        error: `File not found: ${filePath}`,
      };
    }

    let stat: ReturnType<typeof statSync>;
    try {
      stat = statSync(resolvedPath);
    } catch {
      return {
        toolCallId: '',
        output: '',
        error: `Cannot stat file: ${filePath}`,
      };
    }

    if (!stat.isFile()) {
      return {
        toolCallId: '',
        output: '',
        error: `Path is not a file: ${filePath}`,
      };
    }

    // 5 MB size limit for safety
    const MAX_SIZE = 5 * 1024 * 1024;
    if (stat.size > MAX_SIZE) {
      return {
        toolCallId: '',
        output: '',
        error: `File too large: ${stat.size} bytes (max ${MAX_SIZE} bytes)`,
      };
    }

    try {
      const content = readFileSync(resolvedPath, 'utf-8');
      return {
        toolCallId: '',
        output: content,
      };
    } catch (err) {
      return {
        toolCallId: '',
        output: '',
        error: `Failed to read file: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  },
};
