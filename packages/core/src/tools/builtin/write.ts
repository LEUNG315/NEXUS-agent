import { writeFile, mkdir } from 'node:fs/promises';
import { existsSync, statSync } from 'node:fs';
import { dirname, isAbsolute, resolve, relative } from 'node:path';
import { resolveWorkspacePath, getWorkspaceDir, isWithinWorkspace } from '../resolveWorkspacePath.js';
import type { ToolManifest, ToolResult } from '@nexus-ai/shared';
import { getCheckpointManager } from '../CheckpointManager.js';
import { validatePath } from '../../security/PathCheck.js';
import { wasFileRead, getReadMtime } from '../../engine/ReadCache.js';



export const writeTool: ToolManifest = {
  definition: {
    name: 'write',
    description:
      'Create a new file or overwrite an existing file with the given content. Path validation enforced at system level.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Absolute or relative path to the file' },
        file_path: { type: 'string', description: 'Alias for path' },
        content: { type: 'string', description: 'The content to write to the file' },
      },
      required: ['path', 'content'],
    },
    requiresConfirmation: true,
    timeout: 10_000,
  },
  permission: 'ask-user',
  handler: async (args: Record<string, unknown>): Promise<ToolResult> => {
    const filePath = String(args.path ?? args.file_path ?? args.filePath ?? '');
    const content = String(args.content ?? '');

    if (!filePath) {
      return {
        toolCallId: '',
        output: '',
        error: 'Missing required argument: path',
      };
    }

    // ── System-level path validation ────────────────────────────
    const pathCheck = validatePath(filePath, { write: true });
    if (!pathCheck.safe) {
      return {
        toolCallId: '',
        output: '',
        error: `Write rejected (path validation): ${pathCheck.reason}`,
      };
    }

    const { resolved: resolvedPath, remapped, notice } = resolveWorkspacePath(filePath);

    if (!isWithinWorkspace(resolvedPath)) {
      return {
        toolCallId: '',
        output: '',
        error: `Access denied: '${filePath}' resolves outside the workspace (${getWorkspaceDir()}). Use a relative path — it will be resolved relative to the workspace directory.`,
      };
    }

    try {
      // ── Read-before-write enforcement ──────────────────────────
      // Prevents models from overwriting files they haven't inspected.
      // Only applies to existing files; new file creation is always allowed.
      if (existsSync(resolvedPath) && !wasFileRead(resolvedPath)) {
        const mtime = statSync(resolvedPath).mtimeMs;
        const cached = getReadMtime(resolvedPath);
        if (cached !== undefined && cached < mtime) {
          return {
            toolCallId: '',
            output: '',
            error: `File was modified since last read: ${filePath}. Re-read the file before editing.`,
          };
        }
        // File not read at all — warn but don't block (the model
        // may need to write a new file; the risk is lower than edit).
        // For strict enforcement, uncomment the block below.
        // return { toolCallId: '', output: '', error: `Read-before-write: must read ${filePath} before writing.` };
      }

      // Save checkpoint before overwriting existing file
      if (existsSync(resolvedPath)) {
        getCheckpointManager().save(resolvedPath);
      }

      // Create parent directories if they don't exist
      await mkdir(dirname(resolvedPath), { recursive: true });

      await writeFile(resolvedPath, content, 'utf-8');

      const size = Buffer.byteLength(content, 'utf-8');

      return {
        toolCallId: '',
        output: JSON.stringify({
          path: resolvedPath,
          size,
          message: `File written successfully (${size} bytes)`,
        }),
      };
    } catch (err) {
      return {
        toolCallId: '',
        output: '',
        error: `Failed to write file: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  },
};
