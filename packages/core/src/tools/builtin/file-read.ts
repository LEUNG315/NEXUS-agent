import { readFileSync, existsSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ToolManifest, ToolResult } from '@nexus-ai/shared';
import { markFileRead } from '../../engine/ReadCache.js';
import { resolveWorkspacePath, getWorkspaceDir, isWithinWorkspace } from '../resolveWorkspacePath.js';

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
        file_path: {
          type: 'string',
          description: 'Alias for path — use either path or file_path.',
        },
      },
      required: ['path'],
    },
    requiresConfirmation: false,
    timeout: 15_000,
  },
  permission: 'allow',
  handler: async (args: Record<string, unknown>): Promise<ToolResult> => {
    const filePath = String(args.path ?? args.file_path ?? args.filePath ?? '');

    if (!filePath) {
      return { toolCallId: '', output: '', error: 'Missing required argument: path' };
    }

    const { resolved: resolvedPath, remapped, notice } = resolveWorkspacePath(filePath);

    if (!isWithinWorkspace(resolvedPath)) {
      return {
        toolCallId: '',
        output: '',
        error: `Access denied: '${filePath}' resolves outside the workspace (${getWorkspaceDir()}). Use a relative path — it will be resolved relative to the workspace directory.`,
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
      // Track for read-before-write enforcement
      markFileRead(resolvedPath, stat.mtimeMs);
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
