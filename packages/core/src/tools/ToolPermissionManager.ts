// ToolPermissionManager — 6 permission modes from open-claude-code
// Modes: default | auto | plan | acceptEdits | bypass | strict
import type { ToolPermission } from '@nexus-ai/shared';
import { READ_ONLY_TOOL_NAMES } from '@nexus-ai/shared';

export type PermissionMode = 'default' | 'auto' | 'plan' | 'acceptEdits' | 'bypass' | 'strict';

// Always-safe tools — never need permission in any mode except 'strict'.
// Source of truth: shared/constants/tools.ts, imported as READ_ONLY_TOOL_NAMES.

// Safe bash commands — auto-approved in 'default' and 'auto' modes
// Extended from nano-claude-code's _SAFE_PREFIXES
const SAFE_BASH_COMMANDS = new Set([
  'ls', 'cat', 'head', 'tail', 'wc', 'pwd', 'echo', 'printf', 'date',
  'which', 'type', 'env', 'printenv', 'uname', 'whoami', 'id',
  'git log', 'git status', 'git diff', 'git show', 'git branch',
  'git remote', 'git stash list', 'git tag', 'git stash',
  'find ', 'grep ', 'rg ', 'ag ', 'fd ',
  'python ', 'python3 ', 'node ', 'ruby ', 'perl ',
  'pip show', 'pip list', 'npm list', 'npm ls', 'cargo metadata',
  'df ', 'du ', 'free', 'top -b', 'ps ',
  'curl -I', 'curl --head', 'wget --spider',
  'npx tsc ', 'npx eslint ', 'npm test', 'npm run build',
]);

export class ToolPermissionManager {
  private mode: PermissionMode = 'default';
  private overrides: Map<string, ToolPermission> = new Map();

  setMode(mode: PermissionMode): void {
    this.mode = mode;
  }

  getMode(): PermissionMode {
    return this.mode;
  }

  setPermission(toolName: string, permission: ToolPermission): void {
    this.overrides.set(toolName, permission);
  }

  checkPermission(toolName: string, toolArgs?: Record<string, unknown>): ToolPermission {
    // Override always wins
    const override = this.overrides.get(toolName);
    if (override) return override;

    // Mode-based permission logic
    switch (this.mode) {
      case 'bypass':
        return 'allow';
      case 'strict':
        return 'ask-user';
      case 'plan':
        // Plan mode: read-only tools only
        return READ_ONLY_TOOL_NAMES.has(toolName) ? 'allow' : 'deny';
      case 'acceptEdits':
        // Auto-allow file operations, prompt for Bash/Agent
        if (toolName === 'bash' || toolName === 'Bash' || toolName === 'agent') {
          return 'ask-user';
        }
        return 'allow';
      case 'auto':
        return 'allow';
      case 'default':
      default:
        // Read-only tools auto-allow
        if (READ_ONLY_TOOL_NAMES.has(toolName)) return 'allow';
        // Bash: check if command is safe
        if (toolName === 'bash' || toolName === 'Bash') {
          if (toolArgs?.command && isSafeBash(String(toolArgs.command))) {
            return 'allow';
          }
          return 'ask-user';
        }
        // Write/Edit/Agent: ask
        return 'ask-user';
    }
  }

  getPermissions(): Map<string, ToolPermission> {
    return new Map(this.overrides);
  }
}

/** Check if a bash command is in the safe-by-default list. From nano-claude-code + open-cc. */
export function isSafeBash(command: string): boolean {
  const trimmed = command.trim();
  if (!trimmed) return true; // empty command is trivially safe
  for (const prefix of SAFE_BASH_COMMANDS) {
    if (trimmed.startsWith(prefix)) return true;
  }
  return false;
}

/** Check if a bash command contains dangerous patterns. */
export function isDangerousBash(command: string): boolean {
  const trimmed = command.trim();
  const dangerousPatterns: Array<{ pattern: string; type: 'contains' | 'startsWith' | 'regex' | 'pipe' }> = [
    // Destructive filesystem operations
    { pattern: 'rm -rf /(?=\\s|$)', type: 'regex' },
    { pattern: 'rm -rf ~', type: 'contains' },
    { pattern: 'rm -rf /*', type: 'contains' },
    { pattern: 'mkfs.', type: 'contains' },
    { pattern: 'dd if=/dev/zero', type: 'contains' },
    { pattern: '> /dev/sda', type: 'contains' },
    // Fork bombs
    { pattern: ':(){ :|:& };:', type: 'contains' },
    // Privilege escalation
    { pattern: 'sudo ', type: 'startsWith' },
    { pattern: 'doas ', type: 'startsWith' },
    { pattern: 'su -', type: 'startsWith' },
    // Pipe to shell (dangerous download+exec patterns)
    { pattern: '\\|\\s*(ba)?sh\\b', type: 'regex' },
    { pattern: '\\|\\s*sudo\\b', type: 'regex' },
    // dd to block device (CC tree-sitter parity)
    { pattern: '\\bdd\\b.*\\bof=/dev/(sd[a-z]|nvme|mmcblk)', type: 'regex' },
    // Permission changes
    { pattern: 'chmod 777', type: 'contains' },
    { pattern: 'chmod -R 777', type: 'contains' },
    { pattern: 'chown -R', type: 'contains' },
    // Download + execute
    { pattern: 'wget.*\\|\\s*(ba)?sh', type: 'regex' },
    { pattern: 'curl.*\\|\\s*(ba)?sh', type: 'regex' },
  ];

  for (const { pattern, type } of dangerousPatterns) {
    if (type === 'startsWith' && trimmed.startsWith(pattern)) return true;
    if (type === 'contains' && trimmed.includes(pattern)) return true;
    if (type === 'regex' && new RegExp(pattern, 'i').test(trimmed)) return true;
  }
  return false;
}

/** Danger level for bash commands: safe, warn, or dangerous. */
export function getBashDangerLevel(command: string): 'safe' | 'warn' | 'dangerous' {
  if (isDangerousBash(command)) return 'dangerous';
  if (isSafeBash(command)) return 'safe';
  // Check for potentially risky patterns
  const trimmed = command.trim();
  const warnPatterns = [
    /^rm\b/, /^mv\b/, /^cp\b/, /^docker\b/, /^systemctl\b/,
    /^kill\b/, /^pkill\b/, /^reboot\b/, /^shutdown\b/,
    /\|\s*(bash|sh|zsh)\b/, /&&\s*(rm|mv|cp)\b/,
  ];
  for (const p of warnPatterns) {
    if (p.test(trimmed)) return 'warn';
  }
  return 'safe';
}

// ── Structured Bash Analysis (tree-sitter parity without WASM) ────

export interface BashNode {
  command: string;
  subcommand?: string;
  flags: string[];
  args: string[];
  isPiped: boolean;
  hasRedirect: boolean;
  isDestructive: boolean;
}

const DESTRUCTIVE_FLAGS = new Set([
  '--force', '-f', '--delete', '-D', '--hard', '--remove', '-rf',
  '-r', '--recursive', '--no-preserve-root', '--purge',
]);
const DESTRUCTIVE_SUBCOMMANDS = new Set([
  'rm', 'clean', 'prune', 'purge', 'drop', 'clear', 'reset', 'hard',
]);

/** Parse a bash command into structured components for AST-level reasoning. */
export function parseBashCommand(command: string): BashNode | null {
  const trimmed = command.trim();
  if (!trimmed) return null;

  // Split by pipe/redirect tokens but don't process full pipeline
  const hasPipe = trimmed.includes('|');
  const hasRedirect = /[<>]/.test(trimmed);

  // Split into tokens respecting quotes
  const tokens = splitBashTokens(trimmed);
  if (tokens.length === 0) return null;

  const cmd = tokens[0];
  const flags: string[] = [];
  const args: string[] = [];
  let subcommand: string | undefined;

  for (let i = 1; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok.startsWith('-')) {
      flags.push(tok);
    } else if (i === 1 && !tok.startsWith('-') && !tok.includes('/') && !tok.includes('.')) {
      // First non-flag positional arg is likely a subcommand
      subcommand = tok;
    } else {
      args.push(tok);
    }
  }

  // Classify destructiveness
  const isDestructive =
    flags.some(f => DESTRUCTIVE_FLAGS.has(f)) ||
    (subcommand && DESTRUCTIVE_SUBCOMMANDS.has(subcommand)) ||
    (cmd === 'rm' || cmd === 'dd');

  return { command: cmd, subcommand, flags, args, isPiped: hasPipe, hasRedirect, isDestructive };
}

/** Split a bash command into tokens, respecting single and double quotes. */
function splitBashTokens(cmd: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let inSingle = false;
  let inDouble = false;

  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i];
    if (inSingle) {
      if (ch === "'") { inSingle = false; continue; }
      current += ch;
    } else if (inDouble) {
      if (ch === '"') { inDouble = false; continue; }
      current += ch;
    } else if (ch === "'") {
      inSingle = true;
    } else if (ch === '"') {
      inDouble = true;
    } else if (ch === ' ' || ch === '\t') {
      if (current) { tokens.push(current); current = ''; }
    } else {
      current += ch;
    }
  }
  if (current) tokens.push(current);
  return tokens;
}

/** Structured bash permission check using AST-level reasoning.
 *  Goes beyond string matching: `git push` vs `git push --force` are distinguishable. */
export function checkBashPermission(command: string, mode: string): { allowed: boolean; reason: string; node?: BashNode } {
  const node = parseBashCommand(command);
  if (!node) return { allowed: true, reason: 'empty command' };

  // Known dangerous commands
  if (node.command === 'dd' && node.args.some(a => a.startsWith('/dev/'))) {
    return { allowed: false, reason: 'DD to block device is blocked', node };
  }

  // Git: allow normal operations, warn on force push
  if (node.command === 'git' && node.subcommand === 'push') {
    if (node.flags.some(f => f === '--force' || f === '-f')) {
      return { allowed: false, reason: 'git push --force requires confirmation', node };
    }
    return { allowed: true, reason: 'git push is allowed', node };
  }

  // Package managers: allow install, deny uninstall
  if (node.command === 'pip' || node.command === 'pip3' || node.command === 'npm') {
    if (node.subcommand === 'uninstall' || node.subcommand === 'remove') {
      return { allowed: false, reason: `${node.command} ${node.subcommand} requires confirmation`, node };
    }
    return { allowed: true, reason: `${node.command} ${node.subcommand || 'install'} is allowed`, node };
  }

  // Docker: allow inspect/logs, deny rm/prune
  if (node.command === 'docker') {
    const destructiveSub = ['rm', 'rmi', 'prune', 'system prune'];
    if (node.subcommand && destructiveSub.includes(node.subcommand)) {
      return { allowed: false, reason: `docker ${node.subcommand} requires confirmation`, node };
    }
  }

  // Fall back to existing string-based checks
  if (isDangerousBash(command)) {
    return { allowed: false, reason: 'Command matches dangerous pattern', node };
  }

  return { allowed: true, reason: isSafeBash(command) ? 'safe command' : 'command allowed', node };
}
