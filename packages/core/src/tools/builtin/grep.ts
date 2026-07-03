import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { resolve, relative, join } from 'node:path';
import type { ToolManifest, ToolResult } from '@nexus-ai/shared';
import { resolveWorkspacePath, getWorkspaceDir, isWithinWorkspace } from '../resolveWorkspacePath.js';

const MAX_RESULTS = 500;
const MAX_OUTPUT_BYTES = 1 * 1024 * 1024; // 1 MB

const DEFAULT_SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  '.vite',
  '.next',
]);

interface GrepMatch {
  file: string;
  line: number;
  column: number;
  content: string;
}

function shouldSkipDir(name: string, skipDirs: Set<string>): boolean {
  return skipDirs.has(name) || name.startsWith('.git');
}

function matchGlob(filename: string, pattern: string): boolean {
  if (!pattern) return true;

  // Convert glob pattern to regex
  const regexParts: string[] = [];
  let i = 0;

  while (i < pattern.length) {
    const ch = pattern[i];

    if (ch === '*') {
      // Check for ** (match across directories)
      if (i + 1 < pattern.length && pattern[i + 1] === '*') {
        regexParts.push('.*');
        i += 2;
        // Skip trailing slash after ** (e.g., **\\*.ts)
        if (i < pattern.length && pattern[i] === '/') {
          i++;
        }
      } else {
        // Single * matches anything except path separator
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
      // Escape regex special chars
      if ('[](){}+|^$\\'.includes(ch)) {
        regexParts.push('\\' + ch);
      } else {
        regexParts.push(ch);
      }
      i++;
    }
  }

  const regex = new RegExp('^' + regexParts.join('') + '$');
  return regex.test(filename);
}

function walkDir(
  dir: string,
  includePattern: string,
  excludePattern: string,
  skipDirs: Set<string>,
  basePath: string,
  files: string[],
): void {
  let entries: string[];
  try {
    entries = readdirSync(dir, { encoding: 'utf-8' });
  } catch {
    return;
  }

  for (const entry of entries) {
    const fullPath = join(dir, entry);

    let stat: ReturnType<typeof statSync>;
    try {
      stat = statSync(fullPath);
    } catch {
      continue;
    }

    if (stat.isDirectory()) {
      if (shouldSkipDir(entry, skipDirs)) continue;
      walkDir(fullPath, includePattern, excludePattern, skipDirs, basePath, files);
    } else if (stat.isFile()) {
      // Skip files that are likely binary or too large
      if (stat.size > MAX_OUTPUT_BYTES) continue;

      const relPath = relative(basePath, fullPath);

      if (!matchGlob(relPath, includePattern)) continue;

      if (excludePattern && matchGlob(relPath, excludePattern)) continue;

      files.push(fullPath);
    }
  }
}

export const grepTool: ToolManifest = {
  definition: {
    name: 'grep',
    description:
      'Search for a regex pattern in files. Returns matching lines with file path, line number, column number, and line content.',
    parameters: {
      type: 'object',
      properties: {
        pattern: {
          type: 'string',
          description: 'The regular expression pattern to search for.',
        },
        path: {
          type: 'string',
          description: 'The directory path to search in. Defaults to the current workspace.',
        },
        include: {
          type: 'string',
          description: 'Optional glob pattern to filter files (e.g., "*.ts", "src/**/*.js").',
        },
        exclude: {
          type: 'string',
          description:
            'Optional glob pattern to exclude files (e.g., "*.test.ts", "**/node_modules/**").',
        },
      },
      required: ['pattern'],
    },
    requiresConfirmation: false,
    timeout: 30_000,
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

    let regex: RegExp;
    try {
      regex = new RegExp(pattern, 'g');
    } catch (err) {
      return {
        toolCallId: '',
        output: '',
        error: `Invalid regex pattern: ${err instanceof Error ? err.message : String(err)}`,
      };
    }

    const searchPath = String(args.path ?? '.');
    const includePattern = String(args.include ?? '');
    const excludePattern = String(args.exclude ?? '');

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

    const skipDirs = new Set(DEFAULT_SKIP_DIRS);

    // Handle explicit exclude patterns for common dirs
    if (excludePattern) {
      for (const dir of DEFAULT_SKIP_DIRS) {
        skipDirs.add(dir);
      }
    }

    // Collect matching files
    const filePaths: string[] = [];
    const stat = statSync(resolvedPath);

    if (stat.isFile()) {
      // Single file mode
      const relPath = relative(workspaceDir, resolvedPath);
      if (matchGlob(relPath, includePattern)) {
        if (!excludePattern || !matchGlob(relPath, excludePattern)) {
          if (stat.size <= MAX_OUTPUT_BYTES) {
            filePaths.push(resolvedPath);
          }
        }
      }
    } else if (stat.isDirectory()) {
      walkDir(resolvedPath, includePattern, excludePattern, skipDirs, resolvedPath, filePaths);
    } else {
      return {
        toolCallId: '',
        output: '',
        error: `Path is not a file or directory: ${resolvedPath}`,
      };
    }

    // Search through files
    const results: GrepMatch[] = [];
    let totalBytes = 0;

    for (const filePath of filePaths) {
      if (results.length >= MAX_RESULTS) break;

      let content: string;
      try {
        content = readFileSync(filePath, 'utf-8');
      } catch {
        continue;
      }

      const lines = content.split('\n');

      for (let lineNum = 0; lineNum < lines.length; lineNum++) {
        if (results.length >= MAX_RESULTS) break;

        const line = lines[lineNum];
        // Reset regex lastIndex since we reuse the regex across files
        regex.lastIndex = 0;

        let match: RegExpExecArray | null;
        while ((match = regex.exec(line)) !== null) {
          if (results.length >= MAX_RESULTS) break;

          const entry: GrepMatch = {
            file: relative(workspaceDir, filePath),
            line: lineNum + 1,
            column: match.index + 1,
            content: line.trimEnd(),
          };

          const entrySize = JSON.stringify(entry).length;
          if (totalBytes + entrySize > MAX_OUTPUT_BYTES) {
            return {
              toolCallId: '',
              output: JSON.stringify({
                pattern,
                results,
                truncated: true,
                message: `Output truncated at ${MAX_OUTPUT_BYTES} bytes. ${results.length} results shown.`,
              }),
            };
          }

          results.push(entry);
          totalBytes += entrySize;

          // Prevent infinite loop for zero-length matches
          if (match[0].length === 0) {
            regex.lastIndex = match.index + 1;
            if (regex.lastIndex >= line.length) break;
          }
        }
      }
    }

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
