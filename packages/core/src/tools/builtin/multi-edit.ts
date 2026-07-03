// Multi-edit tool — edit multiple files atomically with checkpoint rollback
// Each edit is applied in sequence; if any fails, all previous edits in the batch are rolled back
import { readFile, writeFile } from 'node:fs/promises';
import { isAbsolute, resolve as resolvePath, relative } from 'node:path';
import type { ToolManifest, ToolResult } from '@nexus-ai/shared';
import { getCheckpointManager } from '../CheckpointManager.js';
import { validatePath } from '../../security/PathCheck.js';
import { resolveWorkspacePath, getWorkspaceDir, isWithinWorkspace } from '../resolveWorkspacePath.js';



interface EditOp {
  file_path: string;
  old_string: string;
  new_string: string;
  replace_all?: boolean;
}

export const multiEditTool: ToolManifest = {
  definition: {
    name: 'MultiEdit',
    description:
      'Edit multiple files at once. Each edit replaces old_string with new_string. All edits succeed or all are rolled back atomically.',
    parameters: {
      type: 'object',
      properties: {
        edits: {
          type: 'array' as const,
          description: 'Array of edit operations to apply',
        },
      },
      required: ['edits'],
    },
    requiresConfirmation: true,
    timeout: 30000,
  },
  permission: 'ask-user',
  handler: async (args: Record<string, unknown>): Promise<ToolResult> => {
    const edits = args.edits as EditOp[] | undefined;
    if (!edits || !Array.isArray(edits) || edits.length === 0) {
      return { toolCallId: '', output: '', error: 'Missing required argument: edits must be a non-empty array' };
    }

    if (edits.length > 20) {
      return { toolCallId: '', output: '', error: 'Too many edits (max 20). Split into multiple MultiEdit calls.' };
    }

    const cpm = getCheckpointManager();
    const checkpoints: Array<{ filePath: string; id: string }> = [];
    const results: Array<{ file: string; replacements: number; error?: string }> = [];
    let hasError = false;
    const originalContents: Map<string, string> = new Map();

    // Phase 0: Validate all paths before touching filesystem
    for (const edit of edits) {
      if (!edit.file_path || !edit.old_string || edit.new_string === undefined) {
        return { toolCallId: '', output: '', error: 'Each edit must have file_path, old_string, and new_string' };
      }
      const pathCheck = validatePath(edit.file_path, { write: true });
      if (!pathCheck.safe) {
        return { toolCallId: '', output: '', error: `MultiEdit rejected (path validation): ${pathCheck.reason} — ${edit.file_path}` };
      }
      const { resolved, remapped } = resolveWorkspacePath(edit.file_path);
      if (!isWithinWorkspace(resolved)) {
        return { toolCallId: '', output: '', error: `Access denied: '${edit.file_path}' resolves outside the workspace (${getWorkspaceDir()}). Use a relative path within the workspace.` };
      }
    }

    // Phase 1: Save checkpoints and read original content
    for (const edit of edits) {
      if (!edit.file_path || !edit.old_string || edit.new_string === undefined) {
        return { toolCallId: '', output: '', error: 'Each edit must have file_path, old_string, and new_string' };
      }
      const { resolved } = resolveWorkspacePath(edit.file_path);
      try {
        const content = await readFile(resolved, 'utf-8');
        originalContents.set(resolved, content);
        const ckptId = cpm.save(resolved);
        if (ckptId) checkpoints.push({ filePath: resolved, id: ckptId });
      } catch (err) {
        results.push({ file: edit.file_path, replacements: 0, error: `Failed to read: ${err instanceof Error ? err.message : String(err)}` });
        hasError = true;
      }
    }

    if (hasError) {
      // Rollback: undo any checkpoints we already saved (though no writes happened yet)
      for (const ckpt of checkpoints) cpm.undoById(ckpt.id);
      return { toolCallId: '', output: JSON.stringify(results), error: 'Failed to read one or more files. No changes made.' };
    }

    // Phase 2: Apply edits
    for (const edit of edits) {
      const cwd = process.env.NEXUS_WORKSPACE ?? process.cwd();
      const resolved = isAbsolute(edit.file_path) ? edit.file_path : resolvePath(cwd, edit.file_path);
      const original = originalContents.get(resolved) ?? '';

      const occurrences = original.split(edit.old_string).length - 1;
      if (occurrences === 0) {
        results.push({ file: edit.file_path, replacements: 0, error: 'old_string not found in file' });
        hasError = true;
        break;
      }
      if (!edit.replace_all && occurrences > 1) {
        results.push({ file: edit.file_path, replacements: 0, error: `old_string appears ${occurrences} times. Use replace_all: true or add more context.` });
        hasError = true;
        break;
      }

      const replacementCount = edit.replace_all ? occurrences : 1;
      const newContent = edit.replace_all
        ? original.split(edit.old_string).join(edit.new_string)
        : original.replace(edit.old_string, edit.new_string);

      try {
        await writeFile(resolved, newContent, 'utf-8');
        results.push({ file: edit.file_path, replacements: replacementCount });
      } catch (err) {
        results.push({ file: edit.file_path, replacements: 0, error: err instanceof Error ? err.message : String(err) });
        hasError = true;
        break;
      }
    }

    // Phase 3: Rollback on any error
    if (hasError) {
      for (const ckpt of checkpoints) cpm.undoById(ckpt.id);
      return { toolCallId: '', output: JSON.stringify(results), error: 'Batch edit failed. All changes rolled back.' };
    }

    return {
      toolCallId: '',
      output: JSON.stringify({
        success: true,
        filesEdited: edits.length,
        totalReplacements: results.reduce((sum, r) => sum + r.replacements, 0),
        details: results,
      }),
    };
  },
};
