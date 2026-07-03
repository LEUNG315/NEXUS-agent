// Tab-completion engine for Nexus AI CLI
import { readdirSync, statSync, readFileSync, existsSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';

export interface CompletionResult {
  completions: string[];
  prefix: string;
  offset: number;
}

export interface SubcommandDef {
  name: string;
  aliases?: string[];
}

export interface CommandDef {
  name: string;
  aliases?: string[];
  subcommands?: SubcommandDef[];
  description?: string;
}

export const COMMAND_REGISTRY: CommandDef[] = [
  { name: 'add', description: 'Add provider + API key in one step' },
  { name: 'add-provider', description: 'Interactive setup wizard (URL → key → label → type)' },
  { name: 'configs', description: 'Show all configured providers and credentials' },
  { name: 'switch', description: 'Interactive provider/model switch picker' },
  { name: 'rm', description: 'Remove a connection or credential' },
  { name: 'help', description: 'Show command reference panel' },
  { name: 'clear', aliases: ['reset', 'new'], description: 'Clear the current conversation' },
  { name: 'cd', description: 'Change working directory (preserves cache)' },
  { name: 'compact', aliases: ['compress'], description: 'Compress conversation context to save tokens' },
  { name: 'recap', description: 'Summarize recent conversation and changes' },
  { name: 'focus', description: 'Focus mode (distraction-free)' },
  { name: 'tui', description: 'TUI mode toggle (always on in this CLI)' },
  { name: 'context', description: 'Visualize context window usage with colored grid' },
  { name: 'goal', description: 'Autonomous goal: model loops until condition met' },
  { name: 'cost', description: 'Show usage and cost statistics' },
  { name: 'effort', description: 'Select thinking level (off|quick|deep|research) — alias for /mode' },
  { name: 'mode', description: 'Switch system mode (off|quick|deep|research) — binds effort+perms+tools+research', subcommands: [
    { name: 'off' }, { name: 'quick' }, { name: 'deep' }, { name: 'research' },
  ]},
  { name: 'init', description: 'Initialize .nexus/NEXUS.md in the current project' },
  { name: 'config', description: 'Show current configuration' },
  { name: 'plan', description: 'Enter plan mode for complex tasks' },
  { name: 'review', description: 'Activate code-review skill' },
  { name: 'diff', description: 'Show git diff (uncommitted changes)' },
  { name: 'security-review', description: 'Run security vulnerability scan' },
  { name: 'rename', description: 'Rename the current session' },
  { name: 'feedback', description: 'Submit feedback / bug report' },
  { name: 'copy', description: 'Copy assistant reply to clipboard' },
  { name: 'code-review', description: 'Code review (--fix for auto-fix)', subcommands: [
    { name: '--fix' },
  ]},
  { name: 'permissions', description: 'View or change tool permission mode' },
  { name: 'btw', description: 'Side question (by the way)' },
  { name: 'fork', description: 'Fork conversation to a new session' },
  { name: 'schedule', description: 'Schedule a recurring task (cron)' },
  { name: 'sandbox', description: 'Toggle sandbox mode (on/off)', subcommands: [
    { name: 'on' }, { name: 'off' },
  ]},
  { name: 'statusline', description: 'Customize status bar items' },
  { name: 'model', description: 'Interactive model picker with context window', subcommands: [
    { name: 'ctx' }, { name: 'fetch' },
  ]},
  { name: 'status', description: 'Show system status' },
  { name: 'reset', description: 'Reset all state' },
  { name: 'agents', description: 'Interactive agent manager TUI' },
  { name: 'evolution', description: 'Evolution dashboard (L3 experience, lessons, policy, tool generation)' },
  { name: 'metrics', description: 'Show Prometheus metrics (counters, gauges, latency)' },
  { name: 'branch', description: 'Create or show git branch' },
  { name: 'workflows', description: 'List available workflows' },
  { name: 'batch', description: 'Batch instruction across all files' },
  { name: 'reload-plugins', description: 'Reload plugins' },
  { name: 'keybindings', description: 'Show keyboard shortcuts' },
  { name: 'scroll-speed', description: 'Set TUI scroll speed (1-10)' },

  { name: 'hooks', description: 'Show hooks configuration' },
  { name: 'color', description: 'Set accent color (dim|white|cyan|yellow|green|magenta)' },
  { name: 'fast', description: 'Toggle fast mode (on|off)' },
  { name: 'release-notes', description: 'Show project changelog' },
  { name: 'reload-skills', description: 'Reload all skills' },
  { name: 'run', description: 'Run a shell command' },
  { name: 'loop', description: 'Loop: repeated task execution' },
  { name: 'export', description: 'Export current session to a file' },
  { name: 'import', description: 'Import a document into knowledge base' },
  { name: 'search', description: 'Search the knowledge base' },
  { name: 'session', aliases: ['resume'], description: 'Session management', subcommands: [
    { name: 'new' }, { name: 'list' }, { name: 'switch' }, { name: 'resume' }, { name: 'delete' },
  ]},
  { name: 'skill', description: 'Skill activation', subcommands: [
    { name: 'list' }, { name: 'use' }, { name: 'off' },
  ]},
  { name: 'lock', description: 'Lock the vault' },
  { name: 'unlock', description: 'Unlock the vault' },
  { name: 'vault', description: 'Vault management', subcommands: [
    { name: 'set-password' }, { name: 'reset' },
  ]},
  { name: 'theme', description: 'Toggle dark/light theme' },
  { name: 'steer', description: 'Mid-stream steering instruction' },
  { name: 'stats', aliases: ['usage'], description: 'Show usage statistics' },
  { name: 'exit', description: 'Exit Nexus AI' },
  { name: 'doctor', description: 'Health check: connections, vault, sessions' },
  { name: 'todo', description: 'Add a task to the persistent todo list' },
  { name: 'tasks', description: 'Show all tasks with status icons' },
  { name: 'vim', description: 'Toggle vim mode' },
  { name: 'undo', description: 'Restore last file checkpoint' },
  { name: 'checkpoints', description: 'List saved file checkpoints' },
  { name: 'settings', description: 'Show settings chain' },
  { name: 'permission-mode', description: 'Switch permission mode' },
  { name: 'mcp', description: 'MCP server management', subcommands: [
    { name: 'add', aliases: ['a'] }, { name: 'list', aliases: ['ls'] }, { name: 'remove', aliases: ['rm'] }, { name: 'status' },
  ]},
  { name: 'godmode', description: 'Autonomous continuous execution mode (Ctrl+C to pause)' },
  { name: 'autofix-pr', description: 'Read PR diff, auto-fix issues, and push commit' },
  { name: 'nickname', description: 'Set user or assistant nickname', subcommands: [
    { name: 'user' }, { name: 'assistant' },
  ]},
  { name: 'plugin', description: 'Plugin management', subcommands: [
    { name: 'list', aliases: ['ls'] }, { name: 'install', aliases: ['i'] }, { name: 'remove', aliases: ['rm'] }, { name: 'enable' }, { name: 'disable' },
  ]},
  // Phase 18 — Research commands
  { name: 'stage', description: 'Switch research stage (baseline_reproduction|parameter_sweep|ablation|analysis|paper_writing|review|archive)' },
  { name: 'hypothesis', description: 'Hypothesis management', subcommands: [
    { name: 'list', aliases: ['ls'] }, { name: 'add', aliases: ['a'] }, { name: 'evidence', aliases: ['ev'] }, { name: 'close' },
  ]},
  { name: 'runs', description: 'Experiment run management', subcommands: [
    { name: 'list', aliases: ['ls'] }, { name: 'compare' }, { name: 'reproduce' },
  ]},
  { name: 'dashboard', description: 'Show research dashboard (stage, hypotheses, experiments, next steps)' },
  { name: 'sbatch', description: 'Submit a Slurm batch job (wraps sbatch with experiment tracking)' },
  { name: 'job-status', description: 'Check Slurm job status' },
  { name: 'sweep', description: 'Submit a parameter sweep batch job' },
  { name: 'record', description: 'Record workflow as reusable skill', subcommands: [
    { name: 'start' }, { name: 'stop' }, { name: 'status' },
  ]},
  { name: 'replay', description: 'Replay a recorded workflow skill' },
  // Phase 19 — Memory & Knowledge commands
  { name: 'memory', description: 'Memory management (organized file-based)', subcommands: [
    { name: 'list', aliases: ['ls'] }, { name: 'add', aliases: ['a'] }, { name: 'search' }, { name: 'remove', aliases: ['rm'] },
    { name: 'decay' }, { name: 'review' }, { name: 'purge' }, { name: 'index' },
    { name: 'dream' }, { name: 'auto-dream' }, { name: 'export' }, { name: 'import' }, { name: 'stats' },
    { name: 'consolidate' }, { name: 'profile' },
  ]},
  { name: 'rules', description: 'Rules system management', subcommands: [
    { name: 'list', aliases: ['ls'] }, { name: 'reload' },
  ]},
  { name: 'knowledge', description: 'Knowledge base management', subcommands: [
    { name: 'import' }, { name: 'list', aliases: ['ls'] }, { name: 'search' }, { name: 'delete' },
    { name: 'stats' }, { name: 'index' },
  ]},
  { name: 'impressions', description: 'Global cross-project impressions', subcommands: [
    { name: 'list', aliases: ['ls'] }, { name: 'sync' },
  ]},
  // Phase 20 — ToolShed (autonomous tool development)
  { name: 'toolshed', description: 'Autonomous tool development', subcommands: [
    { name: 'list', aliases: ['ls'] }, { name: 'scaffold' }, { name: 'install', aliases: ['i'] },
    { name: 'remove', aliases: ['rm'] }, { name: 'export' }, { name: 'audit' },
    { name: 'test' }, { name: 'gaps' }, { name: 'stats' }, { name: 'recommend' },
  ]},
];

function buildCommandMap(): Map<string, CommandDef> {
  const map = new Map<string, CommandDef>();
  for (const cmd of COMMAND_REGISTRY) {
    map.set(cmd.name, cmd);
    if (cmd.aliases) for (const a of cmd.aliases) map.set(a, cmd);
  }
  return map;
}

const commandMap = buildCommandMap();

// ─── .gitignore Parser ──────────────────────────────────────────
interface GitignoreRule { pattern: string; negate: boolean; containsSlash: boolean; }

function loadGitignore(): GitignoreRule[] {
  const rules: GitignoreRule[] = [];
  const cwd = process.cwd();
  const giPath = join(cwd, '.gitignore');
  if (!existsSync(giPath)) return rules;
  let content: string;
  try { content = readFileSync(giPath, 'utf-8'); } catch { return rules; }
  for (let line of content.split('\n')) {
    line = line.trim();
    if (!line || line.startsWith('#')) continue;
    let negate = false;
    if (line.startsWith('!')) { negate = true; line = line.slice(1); }
    const containsSlash = line.includes('/');
    if (line.endsWith('/')) line = line.slice(0, -1);
    if (!line) continue;
    rules.push({ pattern: line, negate, containsSlash });
  }
  return rules;
}

function fnmatch(pattern: string, str: string): boolean {
  let regexStr = '^';
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    switch (ch) {
      case '*': while (i + 1 < pattern.length && pattern[i + 1] === '*') i++; regexStr += '.*'; break;
      case '?': regexStr += '.'; break;
      case '.': case '+': case '^': case '$': case '{': case '}':
      case '(': case ')': case '|': case '[': case ']': case '\\':
        regexStr += '\\' + ch; break;
      default: regexStr += ch;
    }
  }
  regexStr += '$';
  try { return new RegExp(regexStr).test(str); } catch { return false; }
}

function isGitignored(relPath: string, rules: GitignoreRule[]): boolean {
  let ignored = false;
  for (const rule of rules) {
    const target = rule.containsSlash ? relPath : (relPath.split(sep).pop() ?? relPath);
    if (fnmatch(rule.pattern, target)) ignored = !rule.negate;
  }
  return ignored;
}

function getWordAtCursor(input: string, cursorPos: number): { word: string; start: number; end: number } {
  const clamped = Math.max(0, Math.min(cursorPos, input.length));
  let start = clamped; while (start > 0 && input[start - 1] !== ' ') start--;
  let end = clamped; while (end < input.length && input[end] !== ' ') end++;
  return { word: input.slice(start, end), start, end };
}

function filterByPrefix(candidates: string[], prefix: string): string[] {
  const lower = prefix.toLowerCase();
  return candidates.filter(c => c.toLowerCase().startsWith(lower));
}

function collectSubcommandNames(cmd: CommandDef): string[] {
  const names: string[] = [];
  if (cmd.subcommands) for (const sub of cmd.subcommands) { names.push(sub.name); if (sub.aliases) names.push(...sub.aliases); }
  return names;
}

export function getGhostText(input: string, cursorPos: number): string | null {
  if (!input.startsWith('/')) return null;
  const { word, start } = getWordAtCursor(input, cursorPos);
  const tokens = input.slice(0, cursorPos).split(/\s+/);
  if (tokens.length <= 1) {
    const allCommands: string[] = [];
    for (const cmd of COMMAND_REGISTRY) { allCommands.push('/' + cmd.name); if (cmd.aliases) for (const a of cmd.aliases) allCommands.push('/' + a); }
    const lower = word.toLowerCase();
    const match = allCommands.find(c => c.toLowerCase().startsWith(lower) && c.toLowerCase() !== lower);
    return match ? match.slice(word.length) : null;
  }
  const cmdName = tokens[0].slice(1);
  const cmd = commandMap.get(cmdName);
  if (cmd?.subcommands && tokens.length === 2) {
    const partial = tokens[1]; const subNames = collectSubcommandNames(cmd);
    const lower = partial.toLowerCase();
    const match = subNames.find(s => s.toLowerCase().startsWith(lower) && s.toLowerCase() !== lower);
    return match ? match.slice(start) : null;
  }
  return null;
}

export function getCommandOverlay(): Array<{ name: string; description?: string }> {
  return COMMAND_REGISTRY.map(c => ({ name: c.name, description: c.description }));
}

export function filterCommands(query: string): Array<{ name: string; description?: string }> {
  const lower = query.toLowerCase();
  return COMMAND_REGISTRY.filter(c => c.name.toLowerCase().includes(lower) || c.description?.toLowerCase().includes(lower))
    .map(c => ({ name: c.name, description: c.description }));
}

// ─── File Path Completion ───────────────────────────────────────
function expandTilde(path: string): string {
  if (path.startsWith('~/')) { const home = process.env.HOME ?? process.env.USERPROFILE ?? '/home'; return join(home, path.slice(2)); }
  return path;
}
function readdirFiltered(dir: string, showHidden: boolean): string[] {
  try { const entries = readdirSync(dir); return showHidden ? entries : entries.filter(e => !e.startsWith('.')); } catch { return []; }
}
function fileCompletions(partial: string, gitignoreRules: GitignoreRule[]): string[] {
  const cwd = process.cwd();
  let atPrefix = ''; let pathToResolve = partial;
  if (partial.startsWith('@')) { atPrefix = '@'; pathToResolve = partial.slice(1); if (!pathToResolve) pathToResolve = '.'; if (pathToResolve.startsWith('/')) pathToResolve = '.' + pathToResolve; }
  const expanded = expandTilde(pathToResolve);
  let dirPath: string; let filePrefix: string;
  if (!pathToResolve || pathToResolve === '' || pathToResolve === '.' || pathToResolve === './') { dirPath = cwd; filePrefix = ''; }
  else if (pathToResolve.endsWith('/') || pathToResolve.endsWith(sep)) { dirPath = expanded.endsWith(sep) ? expanded.slice(0, -1) : expanded.slice(0, -1); filePrefix = ''; }
  else if (expanded.includes(sep) || pathToResolve.includes('/')) { dirPath = dirname(expanded); filePrefix = expanded.split(sep).pop() ?? ''; }
  else { dirPath = cwd; filePrefix = pathToResolve; }
  if (!existsSync(dirPath) || !statSync(dirPath).isDirectory()) return [];
  const showHidden = filePrefix.startsWith('.');
  const entries = readdirFiltered(dirPath, showHidden);
  const lower = filePrefix.toLowerCase();
  const results: string[] = [];
  for (const entry of entries) {
    if (!entry.toLowerCase().startsWith(lower)) continue;
    let fullPath: string; let relPath: string;
    try { fullPath = join(dirPath, entry); relPath = relative(cwd, fullPath); } catch { continue; }
    if (entry !== '.gitignore' && isGitignored(relPath, gitignoreRules)) continue;
    const isDir = (() => { try { return statSync(fullPath).isDirectory(); } catch { return false; } })();
    let completion: string;
    if (atPrefix) { const pathAfterAt = partial.slice(1); const dirPrefix = pathAfterAt.includes('/') ? pathAfterAt.slice(0, pathAfterAt.lastIndexOf('/') + 1) : ''; completion = '@' + dirPrefix + entry; }
    else if (partial.startsWith('~/')) { const dirPart = partial.slice(0, partial.lastIndexOf('/') + 1); completion = dirPart + entry; }
    else if (partial.startsWith('./') || partial.startsWith('/')) { const dirPart = partial.includes('/') ? partial.slice(0, partial.lastIndexOf('/') + 1) : partial + '/'; completion = dirPart + entry; }
    else if (partial.includes('/')) { const dirPart = partial.slice(0, partial.lastIndexOf('/') + 1); completion = dirPart + entry; }
    else { completion = entry; }
    if (isDir) completion += '/';
    results.push(completion);
  }
  results.sort((a, b) => { const aIsDir = a.endsWith('/') ? 0 : 1; const bIsDir = b.endsWith('/') ? 0 : 1; if (aIsDir !== bIsDir) return aIsDir - bIsDir; return a.localeCompare(b); });
  return results;
}

export class Completer {
  private gitignoreRules: GitignoreRule[];
  private commandMap: Map<string, CommandDef>;
  constructor() { this.gitignoreRules = loadGitignore(); this.commandMap = commandMap; }
  complete(input: string, cursorPos: number): CompletionResult | null {
    const { word, start } = getWordAtCursor(input, cursorPos);
    const isEmptyWord = !word;
    if (input.startsWith('/')) {
      const tokens = input.slice(0, cursorPos).split(/\s+/);
      if (isEmptyWord && tokens.length >= 1) { const cmdName = tokens[0].slice(1); const cmd = this.commandMap.get(cmdName); if (cmd?.subcommands?.length) return { completions: collectSubcommandNames(cmd), prefix: '', offset: start }; return null; }
      if (isEmptyWord) return null;
      if (tokens.length <= 1) {
        const allCommands: string[] = []; for (const cmd of COMMAND_REGISTRY) { allCommands.push('/' + cmd.name); if (cmd.aliases) for (const a of cmd.aliases) allCommands.push('/' + a); }
        const matches = filterByPrefix(allCommands, word);
        return matches.length > 0 ? { completions: matches, prefix: word, offset: start } : null;
      }
      const cmdName = tokens[0].slice(1); const cmd = this.commandMap.get(cmdName);
      if (!cmd) return null;
      if (tokens.length === 2) {
        const partial = tokens[1];
        if (cmd.subcommands) { const subNames = collectSubcommandNames(cmd); const matches = filterByPrefix(subNames, partial); if (matches.length > 0) return { completions: matches, prefix: partial, offset: start }; }
        return null;
      }
      return null;
    }
    if (isEmptyWord) return null;
    if (word.startsWith('@')) { const completions = fileCompletions(word, this.gitignoreRules); if (completions.length === 0) return null; return { completions, prefix: word, offset: start }; }
    if (word.includes('/') || word.startsWith('./') || word.startsWith('~/')) { const completions = fileCompletions(word, this.gitignoreRules); if (completions.length === 0) return null; return { completions, prefix: word, offset: start }; }
    return null;
  }
}
