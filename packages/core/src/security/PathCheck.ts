// PathCheck — validate file paths for safety
// Ported from open-claude-code permissions/path-check.mjs
import { resolve, normalize } from 'node:path';
import { realpathSync, existsSync } from 'node:fs';

const WRITE_BLOCKED_DIRS = [
  '/etc', '/sys', '/proc', '/boot', '/dev', '/run',
  '/usr/bin', '/usr/sbin', '/usr/lib', '/usr/lib64',
  '/bin', '/sbin', '/lib', '/lib64',
  '/snap', '/var/log', '/var/run',
];

const SENSITIVE_FILES = [
  '.ssh', '.gnupg', '.aws', '.gcloud', '.config/gcloud',
  '.docker', '.kube', '.gitconfig',
];

function urlDecodeOnce(path: string): string {
  return path.replace(/%[0-9A-Fa-f]{2}/g, (match) => {
    return String.fromCharCode(parseInt(match.slice(1), 16));
  });
}

function recursiveUrlDecode(path: string): string {
  let decoded = path;
  for (let i = 0; i < 5; i++) {
    const next = urlDecodeOnce(decoded);
    if (next === decoded) break;
    decoded = next;
  }
  return decoded;
}

export function validatePath(filePath: string, opts?: { write?: boolean }): { safe: boolean; reason?: string } {
  // Detect null byte injection (string truncation in C-based systems)
  if (filePath.includes('\0') || filePath.includes('\\0') || filePath.includes('%00')) {
    return { safe: false, reason: 'Path contains null byte' };
  }

  // URL-decode before validation to catch encoded traversal attempts
  const decoded = recursiveUrlDecode(filePath);
  const normalized = normalize(decoded);
  const absolute = normalized.startsWith('/') ? normalized : resolve(process.cwd(), normalized);

  // Path traversal detection (check both original and decoded path)
  const hasTraversal = filePath.includes('..') || decoded.includes('..');
  if (hasTraversal) {
    const resolved = resolve(process.cwd(), decoded);
    if (!resolved.startsWith(process.cwd()) && !resolved.startsWith('/tmp') && !resolved.startsWith('/var/tmp')) {
      return { safe: false, reason: `Path traversal detected: ${filePath} resolves outside project/tmp` };
    }
  }

  if (opts?.write) {
    // Block writes to system directories
    for (const dir of WRITE_BLOCKED_DIRS) {
      if (absolute.startsWith(dir + '/') || absolute === dir) {
        return { safe: false, reason: `Write blocked for system directory: ${dir}` };
      }
    }

    // Block writes to sensitive files in home directory
    const home = process.env.HOME ?? '';
    for (const sensitive of SENSITIVE_FILES) {
      const sensitivePath = resolve(home, sensitive);
      if (absolute === sensitivePath || absolute.startsWith(sensitivePath + '/')) {
        return { safe: false, reason: `Write blocked for sensitive path: ${sensitive}` };
      }
    }
  }

  // Symlink attack detection: if file exists, check realpath
  if (existsSync(absolute)) {
    try {
      const real = realpathSync(absolute);
      if (real !== absolute) {
        // Check the real path against blocked dirs too (only for writes)
        if (opts?.write) {
          for (const dir of WRITE_BLOCKED_DIRS) {
            if (real.startsWith(dir + '/') || real === dir) {
              return { safe: false, reason: `Write blocked: symlink resolves to system directory ${dir}` };
            }
          }
        }
        // Ok but note the redirect
        return { safe: true };
      }
    } catch {
      // File might not exist yet, ok for new files
    }
  }

  return { safe: true };
}
