// resolveWorkspacePath — maps any path the model might send into the workspace.
// Models from different providers (DeepSeek, OpenAI, etc.) habitually output
// absolute paths based on their training data. Rather than rejecting these,
// we extract the relative portion and resolve it within the workspace.
// If the relative path exists in the workspace, we use it silently.
// If it doesn't exist anywhere, we report the clean error with the workspace path.

import { resolve, relative, isAbsolute, dirname } from 'node:path';
import { existsSync } from 'node:fs';

export interface ResolvedPath {
  /** The final absolute path inside the workspace (or rejected). */
  resolved: string;
  /** True if the original path was remapped from outside the workspace. */
  remapped: boolean;
  /** If remapped, a notice to include in tool output so the model learns. */
  notice?: string;
}

const workspaceDir = resolve(process.env.NEXUS_WORKSPACE ?? process.cwd());

export function getWorkspaceDir(): string {
  return workspaceDir;
}

/** Check if a path is within the workspace directory tree. */
export function isWithinWorkspace(absPath: string): boolean {
  const rel = relative(workspaceDir, absPath);
  return !rel.startsWith('..') && !isAbsolute(rel);
}

/**
 * Resolve a file path argument from a model to an absolute path inside the workspace.
 *
 * Strategy:
 *   1. Relative path → resolve against workspace dir.
 *   2. Absolute path inside workspace → use as-is.
 *   3. Absolute path outside workspace → try progressively deeper relative
 *      sub-paths until one exists in the workspace. Models from some providers
 *      (especially DeepSeek) habitually output absolute paths based on the
 *      harness install directory. This allows those paths to resolve correctly
 *      without the model needing to learn relative-path discipline.
 */
export function resolveWorkspacePath(rawPath: string): ResolvedPath {
  // 1. Relative path — straightforward
  if (!isAbsolute(rawPath)) {
    return { resolved: resolve(workspaceDir, rawPath), remapped: false };
  }

  // 2. Already inside workspace — use as-is
  if (isWithinWorkspace(rawPath)) {
    return { resolved: rawPath, remapped: false };
  }

  // 3. Absolute path outside workspace — try to find a matching relative path.
  // Split into suffix segments and try progressively shorter suffixes.
  // For existing files: exact path match. For new files (model wants to
  // write/create): check if the suffix's parent directory exists in the
  // workspace. e.g. /home/leung/Projects/nexus/src/routes/health.ts →
  //   depth=3 "src/routes/health.ts" → parent "src/routes" doesn't exist
  //   depth=2 "routes/health.ts" → parent "routes" exists? no
  //   depth=3 "src/routes/health.ts" → "src/" exists → match!
  //   → resolves to /tmp/nexus-testbed/src/routes/health.ts
  const segments = rawPath.replace(/^\/+/, '').split('/');
  for (let depth = Math.min(segments.length, 8); depth >= 1; depth--) {
    const candidate = segments.slice(segments.length - depth).join('/');
    const candidatePath = resolve(workspaceDir, candidate);
    // Exact path exists (existing file)
    if (existsSync(candidatePath)) {
      return { resolved: candidatePath, remapped: true,
        notice: `(Note: '${rawPath}' resolved to workspace path '${candidate}')` };
    }
    // Parent directory exists (model wants to create a new file)
    if (depth >= 2 && existsSync(dirname(candidatePath))) {
      return { resolved: candidatePath, remapped: true,
        notice: `(Note: '${rawPath}' resolved to workspace path '${candidate}')` };
    }
  }

  // 4. No remap possible — reject
  return { resolved: rawPath, remapped: false };
}
