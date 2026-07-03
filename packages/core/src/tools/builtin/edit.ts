import { readFile, writeFile } from 'node:fs/promises';
import { isAbsolute, resolve, relative } from 'node:path';
import type { ToolManifest, ToolResult } from '@nexus-ai/shared';
import { getCheckpointManager } from '../CheckpointManager.js';
import { validatePath } from '../../security/PathCheck.js';
import { resolveWorkspacePath, getWorkspaceDir, isWithinWorkspace } from '../resolveWorkspacePath.js';
import { wasFileRead, getReadMtime } from '../../engine/ReadCache.js';
import { statSync } from 'node:fs';



function generateDiff(original: string, modified: string, filePath: string): string {
  const origLines = original.split('\n');
  const modLines = modified.split('\n');
  const diffLines: string[] = [];

  // Simple line-based diff
  let i = 0, j = 0;
  while (i < origLines.length || j < modLines.length) {
    if (i < origLines.length && j < modLines.length && origLines[i] === modLines[j]) {
      i++; j++;
      continue;
    }

    // Find the span of changed lines
    const changeStart = i;
    const origEnd = Math.min(i + 5, origLines.length);
    const modEnd = Math.min(j + 5, modLines.length);

    // Show removed lines
    let removed = 0;
    while (i < origLines.length && (j >= modLines.length || origLines[i] !== modLines[j])) {
      diffLines.push(`- ${origLines[i]}`);
      i++;
      removed++;
      // Check if next orig line matches a future mod line
      if (j < modLines.length) {
        const futureMatch = origLines.slice(i).findIndex((l, idx) => i + idx < origLines.length && modLines[j] === l);
        if (futureMatch === 0) break;
      }
    }

    // Show added lines
    while (j < modLines.length && (i >= origLines.length || origLines[i] !== modLines[j])) {
      diffLines.push(`+ ${modLines[j]}`);
      j++;
      // Check if next mod line matches a future orig line
      if (i < origLines.length) {
        const futureMatch = modLines.slice(j).findIndex((l, idx) => j + idx < modLines.length && origLines[i] === l);
        if (futureMatch === 0) break;
      }
    }
  }

  if (diffLines.length === 0) return '';
  if (diffLines.length > 100) diffLines.splice(100, diffLines.length - 100, '... (truncated)');

  return `--- a/${filePath}\n+++ b/${filePath}\n${diffLines.join('\n')}`;
}

export const editTool: ToolManifest = {
  definition: {
    name: 'edit',
    description:
      'Perform exact string replacements in an EXISTING file. The file must already exist — use the write tool to create new files. The old_string must be unique in the file — if it appears multiple times, the edit will fail. Use replace_all: true to replace all occurrences.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Path to the file to edit' },
        file_path: { type: 'string', description: 'Alias for path' },
        old_string: { type: 'string', description: 'The text to find and replace' },
        new_string: { type: 'string', description: 'The replacement text' },
        replace_all: { type: 'boolean', description: 'Replace all occurrences (default: false)' },
      },
      required: ['path', 'old_string', 'new_string'],
    },
    requiresConfirmation: true,
    timeout: 10_000,
  },
  permission: 'ask-user',
  handler: async (args: Record<string, unknown>): Promise<ToolResult> => {
    const filePath = String(args.path ?? args.file_path ?? args.filePath ?? '');
    const oldString = String(args.old_string ?? '');
    const newString = String(args.new_string ?? '');
    const replaceAll = Boolean(args.replace_all);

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
        error: `Edit rejected (path validation): ${pathCheck.reason}`,
      };
    }

    if (!oldString) {
      return {
        toolCallId: '',
        output: '',
        error: 'Missing required argument: old_string',
      };
    }

    const { resolved: resolvedPath, remapped } = resolveWorkspacePath(filePath);

    if (!isWithinWorkspace(resolvedPath)) {
      return {
        toolCallId: '',
        output: '',
        error: `Access denied: '${filePath}' resolves outside the workspace (${getWorkspaceDir()}). Use a relative path — it will be resolved relative to the workspace directory.`,
      };
    }

    let originalContent: string;
    try {
      // ── Read-before-write enforcement ──────────────────────────
      // Edit modifies existing files — must have been read first.
      if (!wasFileRead(resolvedPath)) {
        return {
          toolCallId: '',
          output: '',
          error: `Read-before-write: must read ${filePath} before editing. Use file-read to view the file first.`,
        };
      }
      // Staleness check: refuse if file changed since last read
      const cached = getReadMtime(resolvedPath);
      if (cached !== undefined) {
        const currentMtime = statSync(resolvedPath).mtimeMs;
        if (currentMtime > cached) {
          return {
            toolCallId: '',
            output: '',
            error: `File was modified since last read: ${filePath}. Re-read the file before editing.`,
          };
        }
      }
      originalContent = await readFile(resolvedPath, 'utf-8');
    } catch (err) {
      return {
        toolCallId: '',
        output: '',
        error: `Failed to read file: ${err instanceof Error ? err.message : String(err)}`,
      };
    }

    // Count occurrences
    const occurrences = originalContent.split(oldString).length - 1;

    if (occurrences === 0) {
      return {
        toolCallId: '',
        output: '',
        error: `old_string not found in file: the exact text does not appear in ${filePath}`,
      };
    }

    if (!replaceAll && occurrences > 1) {
      return {
        toolCallId: '',
        output: '',
        error: `old_string appears ${occurrences} times in the file. Use replace_all: true to replace all occurrences, or provide more surrounding context to make the match unique.`,
      };
    }

    const replacementCount = replaceAll ? occurrences : 1;
    const newContent = replaceAll
      ? originalContent.split(oldString).join(newString)
      : originalContent.replace(oldString, newString);

    try {
      // Save checkpoint before modifying
      getCheckpointManager().save(resolvedPath);
      await writeFile(resolvedPath, newContent, 'utf-8');

      return {
        toolCallId: '',
        output: JSON.stringify({
          path: resolvedPath,
          replacements: replacementCount,
          message:
            replacementCount === 1
              ? 'File edited: 1 replacement made'
              : `File edited: ${replacementCount} replacements made`,
          diff: generateDiff(originalContent, newContent, resolvedPath),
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
