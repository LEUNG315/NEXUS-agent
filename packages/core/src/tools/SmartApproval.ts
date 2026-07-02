import { promises as fs } from 'node:fs';
import path from 'node:path';

/**
 * Commands that are considered safe to run without asking the user.
 */
const SAFE_COMMANDS = new Set([
  'ls',
  'cat',
  'head',
  'tail',
  'pwd',
  'echo',
  'date',
  'whoami',
  'uname',
  'find',
  'grep',
  'wc',
  'sort',
  'uniq',
]);

/**
 * Command patterns that should always require user confirmation.
 * Each entry is checked via `command.startsWith(pattern)` or
 * direct substring match.
 */
const DANGEROUS_PATTERNS: Array<{ pattern: string; type: 'startsWith' | 'contains' }> = [
  { pattern: 'rm -rf', type: 'contains' },
  { pattern: 'sudo', type: 'contains' },
  { pattern: 'chmod 777', type: 'contains' },
  { pattern: 'mkfs', type: 'startsWith' },
  { pattern: 'dd ', type: 'startsWith' },
  { pattern: ':(){ :|:& };:', type: 'contains' },
];

/**
 * Extract a stable pattern key from a tool name and its arguments.
 *
 * - For `bash`: use the base command (first word of the command arg).
 * - For `write` / `edit`: use the parent directory of the file path.
 * - For all others: use the tool name itself.
 */
function extractPatternKey(toolName: string, args: Record<string, unknown>): string {
  if (toolName === 'bash') {
    const command = String(args.command ?? '');
    const firstWord = command.trim().split(/\s+/)[0] ?? '';
    return `bash:${firstWord}`;
  }

  if (toolName === 'write' || toolName === 'edit') {
    const filePath = String(args.file_path ?? args.path ?? '');
    const dir = path.dirname(filePath);
    return `${toolName}:${dir}`;
  }

  return toolName;
}

/**
 * Check whether a bash command matches any dangerous pattern.
 */
function isDangerousCommand(command: string): boolean {
  const trimmed = command.trim();
  for (const { pattern, type } of DANGEROUS_PATTERNS) {
    if (type === 'contains' && trimmed.includes(pattern)) {
      return true;
    }
    if (type === 'startsWith' && trimmed.startsWith(pattern)) {
      return true;
    }
  }
  return false;
}

/**
 * Determine if a bash command is in the safe-by-default list.
 */
function isSafeCommand(command: string): boolean {
  const firstWord = command.trim().split(/\s+/)[0] ?? '';
  return SAFE_COMMANDS.has(firstWord);
}

/**
 * SmartApproval remembers user decisions about tool permissions and
 * uses pattern matching to automatically approve or deny similar
 * requests in the future.
 */
export class SmartApproval {
  private known: Map<string, 'allow' | 'deny'>;

  constructor() {
    this.known = new Map();
  }

  /**
   * Check whether a tool invocation should be allowed, denied, or
   * requires asking the user.
   */
  check(
    toolName: string,
    args: Record<string, unknown>,
  ): 'allow' | 'deny' | 'ask-user' {
    // 1. Check learned decisions first (highest priority)
    const key = extractPatternKey(toolName, args);
    const learned = this.known.get(key);
    if (learned) {
      return learned;
    }

    // 2. For bash commands, check safe/dangerous lists
    if (toolName === 'bash') {
      const command = String(args.command ?? '');

      if (isDangerousCommand(command)) {
        return 'ask-user';
      }

      if (isSafeCommand(command)) {
        return 'allow';
      }
    }

    // 3. Default: ask the user
    return 'ask-user';
  }

  /**
   * Learn from a user decision so similar future invocations can
   * be handled automatically.
   */
  learn(
    toolName: string,
    args: Record<string, unknown>,
    decision: 'allow' | 'deny',
  ): void {
    const key = extractPatternKey(toolName, args);
    this.known.set(key, decision);
  }

  /**
   * Persist learned decisions to a JSON file on disk.
   */
  async save(filePath: string): Promise<void> {
    const data = JSON.stringify(
      Array.from(this.known.entries()),
      null,
      2,
    );
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, data, 'utf-8');
  }

  /**
   * Load learned decisions from a JSON file on disk.
   * Silently succeeds if the file does not exist (no decisions yet).
   */
  async load(filePath: string): Promise<void> {
    try {
      const data = await fs.readFile(filePath, 'utf-8');
      const entries: Array<[string, 'allow' | 'deny']> = JSON.parse(data);
      if (Array.isArray(entries)) {
        for (const [key, value] of entries) {
          if (value === 'allow' || value === 'deny') {
            this.known.set(key, value);
          }
        }
      }
    } catch (err) {
      // File not found or unreadable — start with empty decisions
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw err;
      }
    }
  }
}
