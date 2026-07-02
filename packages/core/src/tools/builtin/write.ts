import { writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import type { ToolManifest, ToolResult } from '@nexus-ai/shared';
import { getCheckpointManager } from '../CheckpointManager.js';
import { validatePath } from '../../security/PathCheck.js';

export const writeTool: ToolManifest = {
  definition: {
    name: 'write',
    description:
      'Create a new file or overwrite an existing file with the given content. Path validation enforced at system level.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Absolute or relative path to the file' },
        content: { type: 'string', description: 'The content to write to the file' },
      },
      required: ['path', 'content'],
    },
    requiresConfirmation: true,
    timeout: 10_000,
  },
  permission: 'ask-user',
  handler: async (args: Record<string, unknown>): Promise<ToolResult> => {
    const filePath = String(args.path ?? '');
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

    const resolvedPath = isAbsolute(filePath) ? filePath : resolve(process.cwd(), filePath);

    try {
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
