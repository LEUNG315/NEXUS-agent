// LS tool — list directory contents
// Ported from open-claude-code tools/ls.mjs
import { readdirSync, statSync, existsSync } from 'node:fs';
import { resolve, relative } from 'node:path';
import type { ToolManifest, ToolResult } from '@nexus-ai/shared';
import { resolveWorkspacePath, getWorkspaceDir, isWithinWorkspace } from '../resolveWorkspacePath.js';

export const lsTool: ToolManifest = {
  definition: {
    name: 'ls',
    description:
      'List files and directories. Supports recursive listing up to a configurable depth. Returns name, size, and modification time for each entry.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Directory path to list (default: cwd)' },
        recursive: { type: 'boolean', description: 'List recursively (default: false)' },
        maxDepth: { type: 'number', description: 'Maximum recursion depth (default: 3)' },
        maxEntries: { type: 'number', description: 'Maximum entries to return (default: 200)' },
      },
      required: [],
    },
    requiresConfirmation: false,
    timeout: 10000,
  },
  permission: 'allow',
  handler: async (args: Record<string, unknown>): Promise<ToolResult> => {
    const workspaceDir = getWorkspaceDir();
    const rawPath = String(args.path ?? '.');
    const { resolved: dirPath, remapped, notice } = resolveWorkspacePath(rawPath);

    if (!isWithinWorkspace(dirPath)) {
      return {
        toolCallId: '',
        output: '',
        error: `Access denied: '${rawPath}' resolves outside the workspace (${workspaceDir}). Use a relative path within the workspace.`,
      };
    }
    const recursive = args.recursive === true;
    const maxDepth = (args.maxDepth as number) ?? 3;
    const maxEntries = (args.maxEntries as number) ?? 200;

    if (!existsSync(dirPath)) {
      return { toolCallId: '', output: '', error: `Directory not found: ${dirPath}` };
    }

    const results: Array<{ name: string; type: string; size: number; mtime: string }> = [];

    function walk(current: string, depth: number): void {
      if (depth > maxDepth || results.length >= maxEntries) return;
      try {
        const entries = readdirSync(current, { withFileTypes: true });
        for (const entry of entries) {
          if (results.length >= maxEntries) break;
          if (entry.name.startsWith('.') && entry.name !== '.gitignore' && entry.name !== '.env.example') continue;

          const fullPath = resolve(current, entry.name);
          try {
            const stat = statSync(fullPath);
            const relPath = relative(dirPath, fullPath);
            results.push({
              name: relPath,
              type: entry.isDirectory() ? 'dir' : entry.isSymbolicLink() ? 'symlink' : 'file',
              size: stat.size,
              mtime: stat.mtime.toISOString(),
            });
            if (recursive && entry.isDirectory() && !entry.isSymbolicLink()) {
              walk(fullPath, depth + 1);
            }
          } catch { /* skip inaccessible entries */ }
        }
      } catch { /* skip inaccessible dirs */ }
    }

    walk(dirPath, 0);

    // Format output
    const lines = results.map(r => {
      const sizeStr = r.type === 'dir' ? '<DIR>' : formatSize(r.size);
      return `${sizeStr.padEnd(10)} ${r.mtime.slice(0, 19).replace('T', ' ')}  ${r.name}${r.type === 'dir' ? '/' : ''}`;
    });

    return { toolCallId: '', output: lines.length > 0 ? lines.join('\n') : '(empty directory)' };
  },
};

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}K`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)}M`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)}G`;
}
