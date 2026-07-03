import { readdirSync, statSync, existsSync } from 'node:fs';
import { resolve, relative, join } from 'node:path';
import type { ToolManifest, ToolResult } from '@nexus-ai/shared';
import { resolveWorkspacePath, getWorkspaceDir, isWithinWorkspace } from '../resolveWorkspacePath.js';

const MAX_RESULTS = 1000;

const DEFAULT_SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  '.vite',
]);

function shouldSkipDir(name: string): boolean {
  return DEFAULT_SKIP_DIRS.has(name) || name.startsWith('.git');
}

/**
 * Match a path against a glob pattern.
 * Supports:
 *   *  — matches any characters except /
 *   ** — matches any characters including /
 *   ?  — matches a single character except /
 */
function matchGlob(filepath: string, pattern: string): boolean {
  const regexParts: string[] = ['^'];
  let i = 0;

  while (i < pattern.length) {
    const ch = pattern[i];

    if (ch === '*') {
      if (i + 1 < pattern.length && pattern[i + 1] === '*') {
        // ** matches across directory boundaries
        regexParts.push('.*');
        i += 2;
        // Skip trailing slash after **/
        if (i < pattern.length && pattern[i] === '/') {
          i++;
        }
      } else {
        regexParts.push('[^/]*');
        i++;
      }
    } else if (ch === '?') {
      regexParts.push('[^/]');
      i++;
    } else if (ch === '.') {
      regexParts.push('\\.');
      i++;
    } else {
      // Escape regex special characters
      if ('[](){}+|^$\\'.includes(ch)) {
        regexParts.push('\\' + ch);
      } else {
        regexParts.push(ch);
      }
      i++;
    }
  }

  regexParts.push('$');
  const regex = new RegExp(regexParts.join(''));
  return regex.test(filepath);
}

function collectFiles(
  dir: string,
  pattern: string,
  basePath: string,
  results: string[],
): void {
  if (results.length >= MAX_RESULTS) return;

  let entries: string[];
  try {
    entries = readdirSync(dir, { encoding: 'utf-8' });
  } catch {
    return;
  }

  for (const entry of entries) {
    if (results.length >= MAX_RESULTS) return;

    const fullPath = join(dir, entry);

    let stat: ReturnType<typeof statSync>;
    try {
      stat = statSync(fullPath);
    } catch {
      continue;
    }

    if (stat.isDirectory()) {
      if (shouldSkipDir(entry)) continue;
      collectFiles(fullPath, pattern, basePath, results);
    } else if (stat.isFile()) {
      const relPath = relative(basePath, fullPath);
      if (matchGlob(relPath, pattern)) {
        results.push(relPath);
      }
    }
  }
}

export const globTool: ToolManifest = {
  definition: {
    name: 'glob',
    description:
      'Find files matching a glob pattern. Returns relative file paths. Supports *, **, and ? wildcards.',
    parameters: {
      type: 'object',
      properties: {
        pattern: {
          type: 'string',
          description: 'The glob pattern to match against file paths (e.g., "*.ts", "src/**/*.test.ts").',
        },
        path: {
          type: 'string',
          description: 'The directory to search in. Defaults to the current workspace.',
        },
      },
      required: ['pattern'],
    },
    requiresConfirmation: false,
    timeout: 15_000,
  },
  permission: 'allow',
  handler: async (args: Record<string, unknown>): Promise<ToolResult> => {
    const pattern = String(args.pattern ?? '');
    if (!pattern) {
      return {
        toolCallId: '',
        output: '',
        error: 'Missing required argument: pattern',
      };
    }

    const searchPath = String(args.path ?? '.');
    const workspaceDir = getWorkspaceDir();
    const { resolved: resolvedPath, remapped, notice } = resolveWorkspacePath(searchPath);

    if (!isWithinWorkspace(resolvedPath)) {
      return {
        toolCallId: '',
        output: '',
        error: `Access denied: '${searchPath}' resolves outside the workspace (${workspaceDir}). Use a relative path within the workspace.`,
      };
    }

    if (!existsSync(resolvedPath)) {
      return {
        toolCallId: '',
        output: '',
        error: `Path not found: ${resolvedPath}`,
      };
    }

    const rootStat = statSync(resolvedPath);
    if (!rootStat.isDirectory()) {
      return {
        toolCallId: '',
        output: '',
        error: `Path is not a directory: ${searchPath}`,
      };
    }

    const results: string[] = [];
    collectFiles(resolvedPath, pattern, resolvedPath, results);

    const output = JSON.stringify({
      pattern,
      results,
      total: results.length,
      truncated: results.length >= MAX_RESULTS,
    });

    return {
      toolCallId: '',
      output,
    };
  },
};
