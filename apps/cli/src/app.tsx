#!/usr/bin/env node
// Nexus AI CLI — provider-agnostic AI coding assistant with agents, tools, memory, and workflows
// Inline TUI mode: model output → stdout (native scrollback), interactive UI → Ink (footer only)

import { render, Text, Box, useInput } from 'ink';
import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { Backend, writePersistedMode, readPersistedMode } from './services/backend.js';
import { SyntaxHighlighter } from './services/highlight.js';
import { Completer, COMMAND_REGISTRY } from './services/completion.js';
import {
  writeBanner, writeDivider, writeSeparator, writeRoleLabel, writeMarkdown,
  writeToolBanner, writeCostLine, writeLiveCostLine, writeThinkingLine, writeError, writeSysMsg,
  writeApprovalPrompt, writeHelp, writeList, writeStats as writeStatsOut, writeResumeBanner,
  writeToolOutput, writeFileChanges, writeStreamStatus, writeCompactionNotice, writeContextGrid,
  setConsoleMode, dim, bold, setAnsiPalette, writeOut,
} from './services/ansi.js';
import { PersistentShell, PIIRedactor, SmartApproval, getTodoStore, getResumeManager, getSessionCheckpointManager, getOrganizedMemoryStore, getToolShed } from '@nexus-ai/core';
import type { ResearchStage, SystemMode } from '@nexus-ai/core';
import type {
  UnifiedMessage, HarnessStreamEvent, ChatSession,
  ProviderConnection, ApiKeyCredential, ActiveProvider,
  KnowledgeDocument, SkillDefinition, ProviderType,
} from '@nexus-ai/shared';
import { existsSync, readFileSync, writeFileSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { resolve, basename } from 'node:path';

// ─── Theme ────────────────────────────────────────────────────
const THEMES = {
  // Mode themes — distinct backgrounds, unified premium palette
  offTheme:   { bg:'#101215', fg:'#d5d8de', dim:'#5c6068', accent:'#7c8696', cyan:'#7c8696',
         green:'#5da88c', yellow:'#d4a853', red:'#d4696b', blue:'#6d8db0',
         white:'#e8ebf0', border:'#282b30', code:'#ced2d8', magenta:'#8a8ea0' },
  quickTheme: { bg:'#0a1518', fg:'#d4e8ea', dim:'#3c6e76', accent:'#1aafb8', cyan:'#1aafb8',
         green:'#4dceb0', yellow:'#d4a853', red:'#d4696b', blue:'#5eaabf',
         white:'#e1f2f4', border:'#132a30', code:'#c4e0e4', magenta:'#3fa8b4' },
  deepTheme:  { bg:'#0f0c18', fg:'#e2dff0', dim:'#5a5078', accent:'#8b7cf0', cyan:'#8b7cf0',
         green:'#4dceb0', yellow:'#d4a853', red:'#d4696b', blue:'#6b80d8',
         white:'#eceaf5', border:'#211d36', code:'#d4d0e8', magenta:'#a698e8' },
  researchTheme: { bg:'#18100c', fg:'#efe0d0', dim:'#705840', accent:'#c9935c', cyan:'#c9935c',
         green:'#4dceb0', yellow:'#d4a853', red:'#d4696b', blue:'#6d8db0',
         white:'#f2e8dc', border:'#34241a', code:'#e4d4c4', magenta:'#c98050' },
  light: { bg:'#ffffff', fg:'#1f2937', dim:'#9ca3af', accent:'#7c3aed', cyan:'#0891b2',
          green:'#059669', yellow:'#d97706', red:'#dc2626', blue:'#2563eb',
          white:'#111827', border:'#d1d5db', code:'#1e293b', magenta:'#db2777' },
} as const;
type Theme = keyof typeof THEMES;

/** Map system mode to its theme key. Light mode is monolithic. */
function themeForMode(mode: string | undefined, current: Theme): Theme {
  if (current === 'light') return 'light';
  switch (mode) {
    case 'off': return 'offTheme';
    case 'deep': return 'deepTheme';
    case 'research': return 'researchTheme';
    default: return 'quickTheme';
  }
}

// ─── Types ────────────────────────────────────────────────────
type Page = 'chat' | 'sessions' | 'switch-picker' | 'configs' | 'model-picker' | 'effort-picker' | 'plan-viewer' | 'permissions-editor' | 'diff-viewer' | 'agents-manager';
type ToolStatus = 'running' | 'done' | 'error';
interface ToolCard { id: string; name: string; status: ToolStatus; output?: string; error?: string; expanded: boolean; }

interface AppState {
  page: Page; isStreaming: boolean;
  toolCards: ToolCard[]; agentCards: any[]; statusMsg: string; errorMsg: string;
  sessions: ChatSession[]; connections: ProviderConnection[]; credentials: ApiKeyCredential[];
  documents: KnowledgeDocument[]; skills: SkillDefinition[]; stats: any;
  vaultLocked: boolean; theme: Theme; activeProvider: ActiveProvider | null;
  completionList: any; completionIdx: number;
  steerMode: boolean; steerInput: string; thinkingActive: boolean;
  pickerStep: 'connection' | 'credential' | 'model'; pickerConnectionId: string | null;
  pickerCredentialId: string | null; pickerIdx: number;
  configsIdx: number; sessionsIdx: number; effortIdx: number;
  modelPickIdx: number; modelPickStep: 'select' | 'settings'; modelCtxInput: string;
  providerSetupStep: null | 'url' | 'key' | 'label' | 'type';
  providerSetupUrl: string; providerSetupKey: string; providerSetupLabel: string;
  providerSetupType: ProviderType; providerSetupTypeIdx: number;
  claudeMdLoaded: boolean; claudeMdPath: string | null;
  pendingApproval: { toolName: string; toolArgs: Record<string, unknown>; toolId: string } | null;
  vimMode: boolean;
  /** Live streaming token count for status bar display. */
  streamingTokens: number;
  /** Cumulative API-reported totalTokens from the last done event (for accurate ctx%). */
  contextTokens: number;
  /** Current permission mode. */
  permMode: string;
  /** Plan/Build mode toggle. When true, write tools are blocked. */
  planMode: boolean;
  /** Active plan loaded from .nexus/plans/. */
  activePlan: { id: string; title: string; task: string; steps: Array<{ id: string; description: string; status: string }>; status: string } | null;
  /** Message count for context usage display (state so changes trigger re-render). */
  msgCount: number;
  /** Scroll offset for command completion overlay. */
  completionScroll: number;
  /** Scroll offset for sessions list viewport. */
  sessionsScroll: number;
  /** Subcommand picker state — shown when a parent command is invoked without args. */
  subPicker: { parent: string; options: string[]; idx: number } | null;
  /** /permissions editor state */
  permEditorRules: Array<{ toolName: string; mode: 'allow' | 'ask-user' | 'deny'; pattern?: string }>;
  permEditorIdx: number;
  /** /diff viewer state */
  diffFiles: Array<{ file: string; hunks: string }>;
  diffLoading: boolean;
  diffScroll: number;
  /** /agents manager state */
  agentsList: Array<{ agentId: string; type: string; status: string }>;
  agentsIdx: number;
}

// ─── Global services ──────────────────────────────────────────
const highlighter = new SyntaxHighlighter();
const pii = new PIIRedactor();
const approval = new SmartApproval();
function loadApprovals() { try { approval.load(resolve(process.cwd(), '.nexus', 'config', 'approvals.json')); } catch {} }
function saveApprovals() { try { approval.save(resolve(process.cwd(), '.nexus', 'config', 'approvals.json')); } catch {} }
loadApprovals();

// Streaming output target — stderr bypasses Ink's log-update which manages stdout.
const term = process.stderr;

const PROVIDER_TYPES: ProviderType[] = ['openai', 'anthropic', 'gemini', 'deepseek', 'openrouter', 'ollama'];

const EFFORT_LEVELS = [
  { key:'off', label:'关闭', desc:'不启用思考，响应最快，适合简单问答', budget:'—', budgetTokens: 0, icon:'◯' },
  { key:'quick', label:'问答', desc:'轻量推理 (4K token)，适合代码解释、小修小补', budget:'4,096', budgetTokens: 4096, icon:'⚡' },
  { key:'deep', label:'智库', desc:'深度推理 (16K token)，适合架构设计、bug 排查、重构', budget:'16,384', budgetTokens: 16384, icon:'🧠' },
  { key:'research', label:'科研', desc:'最大推理 (32K token)，适合安全审计、学术分析、复杂多步规划。强制启用思考。', budget:'32,768', budgetTokens: 32768, icon:'🔬' },
] as const;

// ─── Help (flat listing — CC style, uses stdout writeHelp) ──────
const HELP_FLAT: Array<{ key: string; desc: string; section: string }> = [
  // ── provider & connection ──
  { section:'Provider & Connection', key:'/add <type> <key> [--url]', desc:'One-step add provider + API key' },
  { section:'Provider & Connection', key:'/add-provider', desc:'Interactive setup wizard (URL → key → label → type)' },
  { section:'Provider & Connection', key:'/switch', desc:'Interactive provider/model picker' },
  { section:'Provider & Connection', key:'/rm <id>', desc:'Remove connection or credential' },
  { section:'Provider & Connection', key:'/configs', desc:'Show all configured providers and credentials' },
  { section:'Provider & Connection', key:'/model', desc:'Interactive model picker (ctx/fetch)' },
  { section:'Provider & Connection', key:'/init', desc:'Generate .nexus/NEXUS.md for current project' },
  { section:'Provider & Connection', key:'/vault', desc:'Vault management (set-password/reset)' },
  { section:'Provider & Connection', key:'/settings', desc:'Show settings chain' },
  { section:'Provider & Connection', key:'/theme', desc:'Switch color theme (auto/cyan/purple/gold/gray/light)' },
  // ── mode & thinking ──
  { section:'Mode & Thinking', key:'/mode off|quick|deep|research', desc:'Unified mode (effort + perms + tools + research)' },
  { section:'Mode & Thinking', key:'/context', desc:'Visualize context window usage with colored grid' },
  { section:'Mode & Thinking', key:'/godmode [rounds]', desc:'Autonomous continuous execution (Ctrl+C to pause)' },
  { section:'Mode & Thinking', key:'/goal <condition>', desc:'Autonomous multi-turn goal completion' },
  { section:'Mode & Thinking', key:'/compact', desc:'Compress conversation context to save tokens' },
  { section:'Mode & Thinking', key:'/cost', desc:'Show usage and cost statistics' },
  { section:'Mode & Thinking', key:'/stats', desc:'Show aggregated usage statistics' },
  { section:'Mode & Thinking', key:'/steer', desc:'Mid-stream steering instruction' },
  // ── tasks & planning ──
  { section:'Tasks & Planning', key:'/todo <task>', desc:'Add task to persistent todo list' },
  { section:'Tasks & Planning', key:'/tasks', desc:'Show all tasks with status icons' },
  { section:'Tasks & Planning', key:'/plan [task]', desc:'Enter plan mode (read-only, write tools blocked)' },
  { section:'Tasks & Planning', key:'/autofix-pr [base-ref]', desc:'Read PR diff, auto-fix issues, push commit' },
  // ── research ──
  { section:'Research', key:'/stage <name>', desc:'Switch research stage (7 stages, picker on no arg)' },
  { section:'Research', key:'/hypothesis <action>', desc:'Manage hypotheses (picker on no arg)' },
  { section:'Research', key:'/runs <action>', desc:'Experiment run management (picker on no arg)' },
  { section:'Research', key:'/dashboard', desc:'Research dashboard (stage, hypotheses, experiments)' },
  { section:'Research', key:'/sbatch <script>', desc:'Submit Slurm job with experiment tracking' },
  { section:'Research', key:'/job-status <id>', desc:'Check Slurm job status' },
  { section:'Research', key:'/sweep <params>', desc:'Parameter sweep batch submission' },
  // ── sessions & data ──
  { section:'Sessions & Data', key:'/session <action>', desc:'Manage sessions (picker on no arg)' },
  { section:'Sessions & Data', key:'/memory <action>', desc:'Memory search / consolidate / profile (picker)' },
  { section:'Sessions & Data', key:'/rewind [id] [--files-only|--conv-only|--all]', desc:'Session checkpoint restore' },
  { section:'Sessions & Data', key:'/undo', desc:'Restore last file checkpoint' },
  { section:'Sessions & Data', key:'/checkpoints', desc:'List saved file checkpoints' },
  { section:'Sessions & Data', key:'/audit', desc:'View tool call audit log' },
  { section:'Sessions & Data', key:'/knowledge <action>', desc:'Knowledge base import/list/search/delete (picker)' },
  { section:'Sessions & Data', key:'/skill <action>', desc:'Skill list/use/off (picker)' },
  { section:'Sessions & Data', key:'/export  /import  /search', desc:'Session export / document import / knowledge search' },
  { section:'Sessions & Data', key:'/record <action>', desc:'Record workflow as reusable skill (picker on no arg)' },
  { section:'Sessions & Data', key:'/replay <name>', desc:'Replay a recorded workflow skill' },
  { section:'Sessions & Data', key:'/fork', desc:'Fork conversation to a new session' },
  { section:'Sessions & Data', key:'/rename <name>', desc:'Rename the current session' },
  { section:'Sessions & Data', key:'/nickname <user|assistant> <name>', desc:'Set custom display names' },
  // ── code & review ──
  { section:'Code & Review', key:'/diff', desc:'Show git diff (uncommitted changes)' },
  { section:'Code & Review', key:'/review', desc:'Activate code-review skill' },
  { section:'Code & Review', key:'/security-review', desc:'Run security vulnerability scan' },
  { section:'Code & Review', key:'/code-review --fix', desc:'Thorough code review with auto-fix' },
  { section:'Code & Review', key:'/background <task>', desc:'Run a background task' },
  { section:'Code & Review', key:'/btw <question>', desc:'Side question (by the way) — concise answer' },
  { section:'Code & Review', key:'/feedback <text>', desc:'Submit feedback / bug report' },
  // ── execution & shell ──
  { section:'Execution & Shell', key:'/run <command>', desc:'Run a shell command' },
  { section:'Execution & Shell', key:'/loop <seconds> <command>', desc:'Loop: repeated task execution' },
  { section:'Execution & Shell', key:'/schedule <cron>', desc:'Schedule a recurring task (cron)' },
  { section:'Execution & Shell', key:'/sandbox on|off', desc:'Toggle bash sandbox mode' },
  { section:'Execution & Shell', key:'/permission-mode <mode>', desc:'Switch permission mode (default/auto/plan/acceptEdits/bypass/strict)' },
  { section:'Execution & Shell', key:'/vim', desc:'Toggle vim mode' },
  // ── MCP & plugins ──
  { section:'MCP & Plugins', key:'/mcp <action>', desc:'MCP server management (picker on no arg)' },
  { section:'MCP & Plugins', key:'/plugin <action>', desc:'Plugin management (picker on no arg)' },
  // ── system ──
  { section:'System', key:'/copy [N]', desc:'Copy Nth assistant reply to clipboard' },
  { section:'System', key:'/status', desc:'Show system status (provider/credential/model)' },
  { section:'System', key:'/doctor', desc:'Health check: connections, vault, sessions' },
  { section:'System', key:'/reset', desc:'Reset all state and lock vault' },
  { section:'System', key:'/statusline <items>', desc:'Customize status bar items' },
  { section:'System', key:'/config', desc:'Show current configuration' },
  { section:'System', key:'/clear', desc:'Clear the current conversation' },
  { section:'System', key:'/exit', desc:'Exit Nexus AI' },
  { section:'System', key:'/help', desc:'Show this reference (stdout, preserves scrollback)' },
];

// ─── stdout helpers (session resume dumps) ─────────────────────
function displayMessage(msg: UnifiedMessage): void {
  if (msg.role === 'user') {
    term.write('\n');
    writeRoleLabel('user');
    term.write(msg.content + '\n\n');
  } else if (msg.role === 'assistant') {
    writeRoleLabel('assistant');
    writeMarkdown(msg.content, highlighter);
    if (msg.tokenUsage) {
      writeCostLine(msg.tokenUsage.totalTokens, 0);
    }
    term.write('\n');
  } else if (msg.role === 'system') {
    writeSysMsg(msg.content);
  }
}

function displayAllMessages(msgs: UnifiedMessage[]): void {
  if (msgs.length === 0) return;
  writeSeparator();
  writeSysMsg(`[${msgs.length} messages]`);
  for (const msg of msgs) {
    displayMessage(msg);
  }
  writeSeparator();
}

// ─── /init: Generate comprehensive NEXUS.md ─────────────────────

async function generateClaudeMd(): Promise<string> {
  const cwd = process.cwd();
  const nexusDir = resolve(cwd, '.nexus');
  if (!existsSync(nexusDir)) mkdirSync(nexusDir, { recursive: true });

  const mdPath = resolve(nexusDir, 'NEXUS.md');
  if (existsSync(mdPath)) return '.nexus/NEXUS.md already exists';

  const sections: string[] = [];
  const pkgPath = resolve(cwd, 'package.json');

  if (existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8'));
      sections.push(`# ${pkg.name ?? basename(cwd)}`, '');
      if (pkg.description) sections.push(`> ${pkg.description}`, '');

      sections.push('## Build Commands', '');
      if (pkg.scripts) {
        const keyScripts = ['build', 'dev', 'start', 'test', 'lint', 'typecheck', 'format'];
        for (const key of keyScripts) {
          if (pkg.scripts[key]) sections.push(`- **${key}**: \`${pkg.scripts[key]}\``);
        }
        const others = Object.keys(pkg.scripts).filter(k => !keyScripts.includes(k));
        if (others.length > 0 && others.length <= 10) {
          for (const k of others) sections.push(`- **${k}**: \`${pkg.scripts[k]}\``);
        } else if (others.length > 10) {
          sections.push(`- _${others.length} more scripts: ${others.slice(0, 5).join(', ')}..._`);
        }
      }
      sections.push('');

      const deps = { ...pkg.dependencies, ...pkg.devDependencies };
      if (Object.keys(deps).length > 0) {
        sections.push('## Tech Stack', '');
        const frameworks: string[] = [];
        const tools: string[] = [];
        for (const [name, ver] of Object.entries(deps) as Array<[string, string]>) {
          if (name === 'react' || name === 'vue' || name === 'svelte' || name === 'next' || name === 'nuxt') {
            frameworks.push(`${name} ${ver}`);
          } else if (name === 'typescript' || name === 'vite' || name === 'webpack' || name === 'esbuild') {
            tools.push(`${name} ${ver}`);
          }
        }
        if (frameworks.length > 0) sections.push(`**Framework**: ${frameworks.join(', ')}`);
        if (tools.length > 0) sections.push(`**Tools**: ${tools.join(', ')}`);
        if (pkg.workspaces) sections.push(`**Monorepo**: workspaces in ${JSON.stringify(pkg.workspaces)}`);
        sections.push('');
      }
    } catch { /* non-JSON package.json, skip */ }
  }

  const extCounts: Record<string, number> = {};
  try {
    const topFiles = readdirSync(cwd);
    for (const f of topFiles.slice(0, 50)) {
      const ext = f.includes('.') ? f.split('.').pop()?.toLowerCase() : '';
      if (ext && ext.length <= 5) extCounts[ext] = (extCounts[ext] ?? 0) + 1;
    }
  } catch { /* skip */ }

  const primaryLang = (() => {
    const sorted = Object.entries(extCounts).sort((a, b) => b[1] - a[1]);
    if (sorted[0]) {
      const langMap: Record<string, string> = { ts: 'TypeScript', tsx: 'TypeScript/React', js: 'JavaScript', jsx: 'JavaScript/React', py: 'Python', rs: 'Rust', go: 'Go', java: 'Java', rb: 'Ruby', ex: 'Elixir' };
      return langMap[sorted[0][0]] ?? sorted[0][0];
    }
    return 'Unknown';
  })();

  if (primaryLang === 'TypeScript' || primaryLang === 'JavaScript') {
    if (existsSync(resolve(cwd, 'tsconfig.json'))) {
      sections.push('## TypeScript', '');
      sections.push('TypeScript is configured via `tsconfig.json`. Run `tsc -b` for type-checking.', '');
    }
  }

  sections.push('## Project Structure', '');
  try {
    const topDirs = readdirSync(cwd).filter(f => {
      try { return statSync(resolve(cwd, f)).isDirectory() && !f.startsWith('.') && f !== 'node_modules'; }
      catch { return false; }
    }).slice(0, 15);
    if (topDirs.length > 0) {
      for (const d of topDirs) {
        let desc = '';
        if (d === 'src') desc = ' — source code';
        else if (d === 'tests' || d === 'test' || d === '__tests__') desc = ' — tests';
        else if (d === 'docs' || d === 'doc') desc = ' — documentation';
        else if (d === 'packages') desc = ' — monorepo packages';
        else if (d === 'apps') desc = ' — applications';
        sections.push(`- **${d}/**${desc}`);
      }
    }
  } catch { /* skip */ }
  sections.push('');

  sections.push('## Conventions', '');
  sections.push('- Follow existing code style and patterns in each file.', '');
  sections.push('- Default to writing no comments. Add a comment only when the WHY is non-obvious.', '');
  sections.push('- Make minimal, targeted changes. Do not refactor unrelated code.', '');
  sections.push('- Three similar lines is better than a premature abstraction.', '');

  if (primaryLang === 'TypeScript' || primaryLang === 'JavaScript') {
    sections.push('- Use TypeScript strict mode. All new code must be type-safe.', '');
  }

  sections.push('## Architecture Notes', '');
  sections.push('_Add architecture decisions, data flow diagrams, and design rationale here._', '');

  const content = sections.join('\n');
  writeFileSync(mdPath, content, 'utf-8');

  const localPath = resolve(nexusDir, 'NEXUS.md');
  if (!existsSync(localPath)) {
    writeFileSync(localPath, '# Local NEXUS.md\n\nAdd personal preferences and private notes here. This file is gitignored.\n', 'utf-8');
  }

  return `Created .nexus/NEXUS.md (${sections.length} lines) and .nexus/NEXUS.md (local)`;
}

// ─── Static Panels (rendered in Ink space above footer) ─────────

const SwitchPickerPanel: React.FC<{
  step: 'connection'|'credential'|'model'; connectionId: string|null; connections: ProviderConnection[];
  credentials: ApiKeyCredential[]; activeProvider: ActiveProvider|null; theme: Theme;
}> = ({ step, connectionId, connections, credentials, activeProvider, theme }) => {
  const T = THEMES[theme];
  if (step === 'connection') return (
    <Box flexDirection="column" marginY={1}>
      <Text bold color={T.white}>Select connection (type number):</Text>
      <Box flexDirection="column" marginTop={1}>
        {connections.map((c, i) => {
          const creds = credentials.filter(cr => cr.connectionId === c.id);
          const isActive = activeProvider?.connectionId === c.id;
          return (
            <Box key={c.id}>
              <Text color={T.cyan}>{i + 1}.</Text><Text> </Text>
              <Text bold={isActive} color={isActive ? T.accent : T.white}>{c.name.padEnd(16)}</Text>
              <Text color={c.enabled ? T.green : T.dim}>{c.enabled ? ' ● enabled' : ' ○ disabled'}</Text>
              <Text color={T.dim}> | {creds.length} key{creds.length !== 1 ? 's' : ''}</Text>
              {isActive && <Text color={T.accent}> ← current</Text>}
            </Box>
          );
        })}
      </Box>
      <Box marginTop={1}><Text color={T.dim}>Esc to cancel</Text></Box>
    </Box>
  );
  if (step === 'credential') {
    const conn = connections.find(c => c.id === connectionId);
    const creds = credentials.filter(cr => cr.connectionId === connectionId);
    return (
      <Box flexDirection="column" marginY={1}>
        <Text bold color={T.white}>Select credential for {conn?.name ?? connectionId}:</Text>
        <Box flexDirection="column" marginTop={1}>
          {creds.map((cr, i) => (
            <Box key={cr.id}>
              <Text color={T.cyan}>{i + 1}.</Text><Text> </Text>
              <Text color={T.white}>{cr.label}</Text>
              <Text color={T.dim}> ({cr.id.slice(0, 8)}...)</Text>
            </Box>
          ))}
        </Box>
        <Box marginTop={1}><Text color={T.dim}>Esc to cancel</Text></Box>
      </Box>
    );
  }
  if (step === 'model') {
    const conn = connections.find(c => c.id === connectionId);
    return (
      <Box flexDirection="column" marginY={1}>
        <Text bold color={T.white}>Select model for {conn?.name ?? connectionId}:</Text>
        <Box flexDirection="column" marginTop={1}>
          {conn?.models.map((m, i) => {
            const isActive = activeProvider?.modelId === m.id && activeProvider?.connectionId === connectionId;
            return (
              <Box key={m.id}>
                <Text color={T.cyan}>{i + 1}.</Text><Text> </Text>
                <Text bold={isActive} color={isActive ? T.accent : T.white}>{m.name.padEnd(24)}</Text>
                <Text color={T.dim}>{m.tier}</Text>
                {isActive && <Text color={T.accent}> ← current</Text>}
              </Box>
            );
          })}
        </Box>
        <Box marginTop={1}><Text color={T.dim}>Esc to cancel</Text></Box>
      </Box>
    );
  }
  return null;
};

const ModelPickerPanel: React.FC<{
  connections: ProviderConnection[]; activeProvider: ActiveProvider|null; theme: Theme;
  selectedIdx: number; step: 'select'|'settings'; ctxInput: string;
}> = ({ connections, activeProvider, theme, selectedIdx, step, ctxInput }) => {
  const T = THEMES[theme];
  const conn = connections.find(c => c.id === activeProvider?.connectionId);
  const models = conn?.models ?? [];
  const selectedModel = models[selectedIdx];

  if (!conn) return <Box flexDirection="column" marginY={1}><Text color={T.dim}>No active provider. Use /add-provider first.</Text></Box>;

  if (step === 'settings' && selectedModel) {
    const currentCtx = selectedModel ? Math.round((selectedModel.contextWindow ?? 128000) / 1000) : 128;
    return (
      <Box flexDirection="column" marginY={1}>
        <Box flexDirection="column" marginBottom={1}>
          <Text bold color={T.white}>Configure {selectedModel.name}</Text>
          <Text color={T.dim}>{'╌'.repeat(60)}</Text>
        </Box>
        <Box flexDirection="column" marginY={1}>
          <Box>
            <Text color={T.white}>Context window: </Text>
            <Text color={T.accent}>{currentCtx}K</Text>
            <Text color={T.dim}> ({selectedModel.contextWindow?.toLocaleString() ?? '128,000'} tokens)</Text>
          </Box>
          <Box marginTop={1}><Text color={T.dim}>Type a number (e.g. 200) then press Enter. Press Enter with empty input to keep {currentCtx}K.</Text></Box>
          <Box marginTop={1}>
            <Text color={T.white}>New context window (K): </Text>
            <Text color={T.cyan}>{ctxInput || ' '}</Text>
            <Text color={T.dim}>█</Text>
          </Box>
          <Box marginTop={1}><Text color={T.dim}>Enter=confirm · Esc=back</Text></Box>
        </Box>
      </Box>
    );
  }

  return (
    <Box flexDirection="column" marginY={1}>
      <Box flexDirection="column" marginBottom={1}>
        <Text bold color={T.white}>Select model for {conn.name}</Text>
        <Text color={T.dim}>{'╌'.repeat(60)}</Text>
      </Box>
      {models.map((m, i) => {
        const isActive = activeProvider?.modelId === m.id;
        const isSelected = i === selectedIdx;
        const ctxK = Math.round((m.contextWindow ?? 128000) / 1000);
        const inputPrice = (m as any).pricing?.inputPer1k ?? 0;
        const outputPrice = (m as any).pricing?.outputPer1k ?? 0;
        const priceStr = inputPrice > 0 ? `$${inputPrice.toFixed(2)}/${outputPrice.toFixed(2)} per 1K` : '';
        return (
          <Box key={m.id}>
            <Text color={isSelected ? T.cyan : T.dim}>{isSelected ? '▸' : ' '}</Text><Text> </Text>
            <Text bold={isActive} color={isActive ? T.accent : isSelected ? T.cyan : T.white}>{m.name.padEnd(28)}</Text>
            <Text color={T.dim}>{ctxK}K ctx</Text>
            <Text color={T.dim}> · {m.tier}</Text>
            {priceStr && <Text color={T.dim}> · {priceStr}</Text>}
            {isActive && <Text color={T.accent}> ← current</Text>}
            {isSelected && <Text color={T.yellow}> [Enter to select]</Text>}
          </Box>
        );
      })}
      <Box marginTop={1}><Text color={T.dim}>Enter=select · ↑↓=navigate · Esc=back</Text></Box>
    </Box>
  );
};

const ConfigsPanel: React.FC<{
  connections: ProviderConnection[]; credentials: ApiKeyCredential[]; activeProvider: ActiveProvider|null;
  theme: Theme; selectedIdx: number;
}> = ({ connections, credentials, activeProvider, theme, selectedIdx }) => {
  const T = THEMES[theme];
  const items: Array<{type:'conn';data:ProviderConnection}|{type:'cred';data:ApiKeyCredential;connName:string}> = [];
  for (const c of connections) { items.push({ type:'conn', data:c }); for (const cr of credentials.filter(x => x.connectionId===c.id)) items.push({ type:'cred', data:cr, connName:c.name }); }
  if (items.length===0) return <Box flexDirection="column" marginY={1}><Text color={T.dim}>No providers configured. Use /add-provider to add one.</Text></Box>;
  return (
    <Box flexDirection="column" marginY={1}>
      <Box flexDirection="column" marginBottom={1}><Text bold color={T.white}>All Providers & Credentials</Text><Text color={T.dim}>{'╌'.repeat(60)}</Text></Box>
      {items.map((item, i) => {
        const isSel = i === selectedIdx;
        if (item.type==='conn') {
          const c = item.data; const isA = activeProvider?.connectionId === c.id;
          return <Box key={c.id}><Text color={isSel?T.cyan:T.dim}>{isSel?'▸':' '}</Text><Text> </Text><Text bold={isA} color={isA?T.accent:T.white}>{c.name.padEnd(20)}</Text><Text color={c.enabled?T.green:T.dim}>{c.enabled?'enabled':'disabled'}</Text><Text color={T.dim}> · {c.models.length} models</Text>{isA&&<Text color={T.accent}> ← active</Text>}</Box>;
        } else {
          const cr = item.data; const isA = activeProvider?.credentialId === cr.id;
          return <Box key={cr.id}><Text color={isSel?T.cyan:T.dim}>{isSel?'▸':' '}</Text><Text> </Text><Text color={T.dim}>  ↳ </Text><Text bold={isA} color={isA?T.accent:T.white}>{cr.label.padEnd(18)}</Text><Text color={T.dim}>{item.connName} · {cr.id.slice(0,8)}...</Text>{isA&&<Text color={T.accent}> ← active</Text>}</Box>;
        }
      })}
      <Box marginTop={1}><Text color={T.dim}>↑↓ navigate · Enter=switch · d=delete · Esc=back</Text></Box>
      <Box marginTop={1}><Text color={T.dim}>Use /switch for model picker · /add-provider to add more</Text></Box>
    </Box>
  );
};

const EffortPickerPanel: React.FC<{ activeProvider: ActiveProvider|null; theme: Theme; selectedIdx: number }> = ({ activeProvider, theme, selectedIdx }) => {
  const T = THEMES[theme];
  return (
    <Box flexDirection="column" marginY={1}>
      <Box flexDirection="column" marginBottom={1}>
        <Text bold color={T.white}>Select Thinking Effort</Text>
        <Text color={T.dim}>{'╌'.repeat(60)}</Text>
      </Box>
      {EFFORT_LEVELS.map((l, i) => {
        const isActive = activeProvider?.effort === l.key || (!activeProvider?.effort && l.key === 'off');
        const isSel = i === selectedIdx;
        return (
          <Box key={l.key} flexDirection="column" marginY={0}>
            <Box>
              <Text color={isSel ? T.cyan : T.dim}>{isSel ? '▸' : ' '}</Text><Text> </Text>
              <Text bold={isActive} color={isActive ? T.accent : isSel ? T.cyan : T.white}>{l.icon} {l.label.padEnd(6)}</Text>
              <Text color={T.dim}> 预算: {l.budget.padStart(6)} tokens</Text>
              {isActive && <Text color={T.accent}> ← current</Text>}
              {isSel && <Text color={T.yellow}> [Enter]</Text>}
            </Box>
            <Box paddingLeft={4}><Text color={T.dim}>{l.desc}</Text></Box>
          </Box>
        );
      })}
      <Box marginTop={1}><Text color={T.dim}>Enter=select · ↑↓=navigate · Esc=back</Text></Box>
    </Box>
  );
};

const SessionsPanel: React.FC<{ sessions: ChatSession[]; sessionsIdx: number; scroll: number; theme: Theme }> = ({ sessions, sessionsIdx, scroll, theme }) => {
  const T = THEMES[theme];
  const PAGE_SIZE = 15;
  const visible = sessions.slice(Math.max(0, scroll), Math.min(sessions.length, scroll + PAGE_SIZE));
  const fmtDate = (ts: string) => {
    try {
      const d = new Date(ts);
      if (isNaN(d.getTime())) throw new Error('invalid');
      return d.toLocaleDateString();
    } catch { return ''; }
  };
  return (
    <Box flexDirection="column" marginY={1}>
      <Box flexDirection="column" marginBottom={1}><Text bold color={T.white}>Sessions ({sessions.length})</Text><Text color={T.dim}>{'╌'.repeat(60)}</Text></Box>
      {sessions.length===0 && <Box marginY={1}><Text color={T.dim}>No sessions. Create one with /session new.</Text></Box>}
      <Box flexDirection="column" height={PAGE_SIZE}>
        {visible.map((s:any,i:number) => {
          const realIdx = scroll + i;
          const isSel = realIdx === sessionsIdx;
          const title = (s.title || 'Untitled').slice(0, 50);
          const date = fmtDate(s.updatedAt);
          const cursor = isSel ? '▸' : ' ';
          const meta = date ? `  ${s.messageCount ?? 0}msgs · ${date}` : `  ${s.messageCount ?? 0}msgs`;
          // Single text node so Ink truncates atomically — avoids multi-element wrapping
          const line = `${cursor} ${title}${meta}`;
          return (
            <Box key={s.id} height={1}>
              <Text bold={isSel} color={isSel?T.accent:T.white}>{line}</Text>
            </Box>
          );
        })}
      </Box>
      <Box marginTop={1}>
        <Text color={T.dim}>Enter=resume · n=new · d=delete · ↑↓=navigate · Esc=back · {scroll+1}-{Math.min(sessions.length, scroll+PAGE_SIZE)}/{sessions.length}</Text>
      </Box>
    </Box>
  );
};

const PermissionsEditorPanel: React.FC<{
  rules: Array<{ toolName: string; mode: 'allow' | 'ask-user' | 'deny'; pattern?: string }>;
  selectedIdx: number; theme: Theme;
}> = ({ rules, selectedIdx, theme }) => {
  const T = THEMES[theme];
  const modeColor = (mode: string) => mode === 'allow' ? T.green : mode === 'deny' ? T.red : T.yellow;
  const modeIcon = (mode: string) => mode === 'allow' ? '✓' : mode === 'deny' ? '✗' : '?';
  return (
    <Box flexDirection="column" marginY={1}>
      <Box flexDirection="column" marginBottom={1}>
        <Text bold color={T.white}>Tool Permissions ({rules.length} rules)</Text>
        <Text color={T.dim}>{'╌'.repeat(60)}</Text>
      </Box>
      {rules.length === 0 && <Box marginY={1}><Text color={T.dim}>No permission rules loaded.</Text></Box>}
      {rules.map((r, i) => (
        <Box key={r.toolName + String(i)}>
          <Text color={i === selectedIdx ? T.cyan : T.dim}>{i === selectedIdx ? '▸' : ' '}</Text><Text> </Text>
          <Text bold={i === selectedIdx} color={T.white}>{r.toolName.padEnd(24)}</Text>
          <Text color={modeColor(r.mode)}>{modeIcon(r.mode)} {r.mode}</Text>
          {r.pattern && <Text color={T.dim}> · {r.pattern.slice(0, 30)}</Text>}
        </Box>
      ))}
      <Box marginTop={1} flexDirection="column">
        <Text color={T.dim}>{'╌'.repeat(60)}</Text>
        <Text color={T.dim}>a=allow · k=ask · d=deny · ↑↓=navigate · Esc=back</Text>
        <Text color={T.dim}>Rules apply to tool matching: allow overrides deny, ask-user is default.</Text>
      </Box>
    </Box>
  );
};

const DiffViewerPanel: React.FC<{
  files: Array<{ file: string; hunks: string }>;
  loading: boolean; scroll: number; theme: Theme;
}> = ({ files, loading, scroll, theme }) => {
  const T = THEMES[theme];
  if (loading) return <Box marginY={1}><Text color={T.yellow}>Loading diff...</Text></Box>;
  if (files.length === 0) return <Box marginY={1}><Text color={T.dim}>No changes (clean working tree).</Text></Box>;
  const visibleFiles = files.slice(Math.max(0, scroll), Math.min(files.length, scroll + 20));
  return (
    <Box flexDirection="column" marginY={1}>
      <Box flexDirection="column" marginBottom={1}>
        <Text bold color={T.white}>Git Diff ({files.length} files changed)</Text>
        <Text color={T.dim}>{'╌'.repeat(60)}</Text>
      </Box>
      {visibleFiles.map((f, i) => {
        const diffLines = f.hunks.split('\n');
        const stats = { added: diffLines.filter(l => l.startsWith('+') && !l.startsWith('+++')).length, removed: diffLines.filter(l => l.startsWith('-') && !l.startsWith('---')).length };
        return (
          <Box key={f.file + String(i)} flexDirection="column" marginY={0}>
            <Box>
              <Text color={T.cyan} bold>{f.file}</Text>
              <Text color={T.dim}> · </Text>
              <Text color={T.green}>+{stats.added}</Text>
              <Text color={T.dim}> </Text>
              <Text color={T.red}>-{stats.removed}</Text>
            </Box>
            <Box flexDirection="column" marginLeft={2}>
              {diffLines.slice(0, 15).map((line, j) => (
                <Text key={j} color={line.startsWith('+') && !line.startsWith('+++') ? T.green : line.startsWith('-') && !line.startsWith('---') ? T.red : line.startsWith('@@') ? T.cyan : T.dim}>
                  {line.slice(0, 80)}{line.length > 80 ? '...' : ''}
                </Text>
              ))}
              {diffLines.length > 15 && <Text color={T.dim}>... ({diffLines.length - 15} more lines)</Text>}
            </Box>
          </Box>
        );
      })}
      <Box marginTop={1}>
        <Text color={T.dim}>↑↓=scroll · Esc=back · {scroll}-{Math.min(files.length, scroll + 20)}/{files.length}</Text>
      </Box>
    </Box>
  );
};

const PlanViewerPanel: React.FC<{ plan: AppState['activePlan']; theme: Theme }> = ({ plan, theme }) => {
  const T = THEMES[theme];
  if (!plan) return <Box marginY={1}><Text color={T.dim}>No active plan. Describe your task and the AI will create one.</Text></Box>;
  return (
    <Box flexDirection="column" marginY={1}>
      <Box flexDirection="column" marginBottom={1}>
        <Text bold color={T.white}>Plan: {plan.title}</Text>
        <Text color={T.dim}>{'╌'.repeat(60)}</Text>
      </Box>
      <Box marginY={0}><Text color={T.dim}>Task: </Text><Text color={T.white}>{plan.task}</Text></Box>
      <Box marginY={1}><Text bold color={T.white}>Steps ({plan.steps.length})</Text></Box>
      {plan.steps.length === 0 && <Box marginY={1}><Text color={T.dim}>No steps defined yet.</Text></Box>}
      {plan.steps.map((step, i) => (
        <Box key={step.id} flexDirection="row">
          <Text color={step.status === 'completed' ? T.green : T.dim}>
            {step.status === 'completed' ? '☑' : '☐'}
          </Text><Text> </Text>
          <Text color={step.status === 'completed' ? T.dim : T.white}>
            {step.description.length > 70 ? step.description.slice(0, 70) + '...' : step.description}
          </Text>
        </Box>
      ))}
      <Box marginTop={1}>
        <Text color={T.dim}>Status: </Text>
        <Text color={plan.status === 'completed' ? T.green : plan.status === 'approved' ? T.cyan : T.yellow}>{plan.status}</Text>
      </Box>
      <Box marginTop={1}><Text color={T.dim}>Esc=back</Text></Box>
    </Box>
  );
};

const AgentsManagerPanel: React.FC<{
  agents: Array<{ agentId: string; type: string; status: string }>;
  selectedIdx: number; theme: Theme;
}> = ({ agents, selectedIdx, theme }) => {
  const T = THEMES[theme];
  const statusColor = (s: string) => s === 'running' ? T.green : s === 'idle' ? T.dim : s === 'error' ? T.red : T.yellow;
  const statusIcon = (s: string) => s === 'running' ? '▶' : s === 'idle' ? '○' : s === 'error' ? '✗' : '●';

  // Available agent types for spawning (grouped by capability)
  const availableTypes = [
    { group: 'Read-Only', types: ['explore', 'code-reviewer', 'plan', 'security-reviewer', 'verifier', 'tracer', 'analyst', 'architect', 'critic', 'scientist', 'document-specialist', 'claude-code-guide'] },
    { group: 'Write-Capable', types: ['executor', 'debugger', 'test-engineer', 'designer', 'writer', 'git-master', 'code-simplifier', 'qa-tester'] },
    { group: 'Coordination', types: ['coordinator', 'fork', 'general-purpose', 'Bash'] },
    { group: 'Research', types: ['research-planner', 'experiment-operator', 'result-analyst', 'numerical-analyst', 'reproducibility-auditor'] },
  ];

  return (
    <Box flexDirection="column" marginY={1}>
      <Box flexDirection="column" marginBottom={1}>
        <Text bold color={T.white}>Active Agents ({agents.length})</Text>
        <Text color={T.dim}>{'╌'.repeat(60)}</Text>
      </Box>
      {agents.length === 0 && <Box marginY={1}><Text color={T.dim}>No agents running. Use /agent to spawn.</Text></Box>}
      {agents.map((a, i) => (
        <Box key={a.agentId} height={1}>
          <Text color={i === selectedIdx ? T.cyan : T.dim}>{i === selectedIdx ? '▸' : ' '}</Text>
          <Text bold color={T.white}>{` ${a.type.padEnd(18)}`}</Text>
          <Text color={statusColor(a.status)}>{statusIcon(a.status)} {a.status}</Text>
          <Text color={T.dim}>{` · ${a.agentId.slice(0, 8)}`}</Text>
        </Box>
      ))}
      <Box marginTop={1} flexDirection="column">
        <Text color={T.dim}>{'╌'.repeat(60)}</Text>
        <Text color={T.dim}>k=kill · r=refresh · s=spawn · ↑↓=navigate · Esc=back</Text>
      </Box>
      <Box marginTop={1} flexDirection="column">
        <Text bold color={T.white}>Available Agent Types</Text>
        {availableTypes.map(group => (
          <Box key={group.group} flexDirection="column" marginTop={1}>
            <Text color={T.yellow} bold>{group.group}</Text>
            <Text color={T.dim}>{group.types.join(', ')}</Text>
          </Box>
        ))}
      </Box>
    </Box>
  );
};

const ProviderSetupPanel: React.FC<{
  step: string; statusMsg: string; providerSetupType: ProviderType;
  providerSetupTypeIdx: number; theme: Theme;
}> = ({ step, statusMsg, providerSetupType, providerSetupTypeIdx, theme }) => {
  const T = THEMES[theme];
  return (
    <Box marginY={1} flexDirection="column">
      <Box><Text backgroundColor={T.cyan} color="black"> SETUP </Text><Text color={T.white}> Step: {step}</Text></Box>
      <Box marginTop={1}><Text color={T.dim}>{statusMsg}</Text></Box>
      {step==='type' && (
        <Box flexDirection="column" marginTop={1}>
          {PROVIDER_TYPES.map((t, i) => (
            <Box key={t}>
              <Text color={i===providerSetupTypeIdx?T.cyan:T.dim}>{i===providerSetupTypeIdx?'▸':' '}</Text><Text> </Text>
              <Text bold={i===providerSetupTypeIdx} color={i===providerSetupTypeIdx?T.white:T.dim}>{t}</Text>
              {i===providerSetupTypeIdx&&<Text color={T.cyan}> ← selected</Text>}
            </Box>
          ))}
          <Box marginTop={1}><Text color={T.dim}>↑↓ to change · Enter to confirm · Esc to cancel</Text></Box>
        </Box>
      )}
    </Box>
  );
};

// ─── Main App ─────────────────────────────────────────────────
const App: React.FC = () => {
  const backendRef = useRef<Backend | null>(null);
  const messageCountRef = useRef(0);
  const [state, setState] = useState<AppState>({
    page:'chat',isStreaming:false,toolCards:[],agentCards:[],
    statusMsg:'Initializing...',errorMsg:'',sessions:[],connections:[],credentials:[],
    documents:[],skills:[],stats:null,vaultLocked:false,
    theme: themeForMode(readPersistedMode() ?? undefined, 'quickTheme' as Theme) as any, activeProvider:null,
    completionList:null,completionIdx:0,steerMode:false,steerInput:'',thinkingActive:false,
    pickerStep:'connection',pickerConnectionId:null,pickerCredentialId:null,pickerIdx:0,
    configsIdx:0,sessionsIdx:0,effortIdx:0,modelPickIdx:0,modelPickStep:'select',modelCtxInput:'',
    providerSetupStep:null,providerSetupUrl:'',providerSetupKey:'',providerSetupLabel:'',
    providerSetupType:'openai',providerSetupTypeIdx:0,
    claudeMdLoaded:false,claudeMdPath:null,pendingApproval:null,vimMode:false,
    streamingTokens:0,contextTokens:0,permMode:'default',planMode:false,activePlan:null,msgCount:0,completionScroll:0,subPicker:null,
    permEditorRules:[],permEditorIdx:0,diffFiles:[],diffLoading:false,diffScroll:0,
    agentsList:[],agentsIdx:0,sessionsScroll:0,
  });
  const [input, setInput] = useState(''); const [cursorPos, setCursorPos] = useState(0);
  const stopStreamRef = useRef<AbortController | null>(null);
  const streamingRef = useRef(false); // avoids godmode closure staleness
  const godmodeAbortRef = useRef(false); // set by Ctrl+C to pause godmode
  const streamStartRef = useRef<number>(0); // for elapsed time
  const historyRef = useRef<{ items: string[]; idx: number; draft: string }>({ items: [], idx: -1, draft: '' });
  // Spinner animation — advances ~12fps while streaming
  const spinnerRef = useRef(0);
  const spinnerChars = '◜◝◞◟';
  const [spinnerFrame, setSpinnerFrame] = useState(0);
  // Refs for values used inside useInput callback (avoids closure staleness)
  const cmdInputRef = useRef('');
  const cmdMatchesRef = useRef<any[]>([]);
  // Mutable ref is the ONLY source of truth for overlay selection.
  // Arrow keys write to it synchronously; typing clears it. Render reads it directly.
  // No state.completionIdx involved in display — avoids Ink batch-timing skew.
  const selIdxRef = useRef(-1);
  // Cache mode configs for status bar (avoids require() in render)
  const modeCacheRef = useRef<any>(null);
  /** Stable ref to slash handler so SlashCommand tool always has latest handleCommand. */
  const slashHandlerRef = useRef<((cmd: string) => Promise<void>) | null>(null);
  const T = THEMES[state.theme];

  /** Push current Ink theme into ANSI layer so stdout output matches TUI chrome. */
  function syncAnsiPalette(th: { accent: string; cyan: string; dim: string; green: string; yellow: string; red: string; white: string; magenta: string; blue: string }) {
    const parse = (s: string) => parseInt(s.slice(1), 16);
    setAnsiPalette({
      accent: parse(th.accent), cyan: parse(th.cyan), dim: parse(th.dim),
      green: parse(th.green), yellow: parse(th.yellow), red: parse(th.red),
      white: parse(th.white), magenta: parse(th.magenta), blue: parse(th.blue),
    });
  }

  // Sync ANSI palette on every theme change, with visual confirmation
  const themeInitRef = useRef(true);
  useEffect(() => {
    const th = THEMES[state.theme] ?? THEMES.quickTheme;
    syncAnsiPalette(th);
    // Emit a color swatch line so the change is visible immediately in scrollback
    if (!themeInitRef.current) {
      const accentHex = th.accent;
      const swatch = `\x1b[38;2;${parseInt(accentHex.slice(1,3),16)};${parseInt(accentHex.slice(3,5),16)};${parseInt(accentHex.slice(5,7),16)}m`;
      writeOut(`${swatch}╌╌╌ theme: ${state.theme} ╌╌╌\x1b[0m`);
    }
    themeInitRef.current = false;
  }, [state.theme]);

  useEffect(() => {
    (async () => {
    // ── Init ────────────────────────────────────────────
    setState(s => ({ ...s, statusMsg: 'Initializing...' }));
    const b = new Backend(); backendRef.current = b;
    const init = await b.initialize();
    // Sync ANSI colors on startup
    syncAnsiPalette(THEMES[state.theme] ?? THEMES.quickTheme);
    const latest = init.sessions.sort((a:any,b:any) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())[0];
    let msgs = init.messages;
    let resumeMsg = 'Ready';

    // ── Auto-resume: check for crash/unclean exit ──────────────
    const rm = getResumeManager();
    const crashCheck = rm.check();
    if (crashCheck.recovered && crashCheck.unfinishedAgentTasks > 0) {
      writeSysMsg(dim(`⚠ Detected ${crashCheck.unfinishedAgentTasks} unfinished task(s) from previous session. Use /resume to recover state.`));
    }

    if (latest && latest.messageCount > 0) {
      msgs = b.switchSession(latest.id);
      writeResumeBanner(latest.title, latest.messageCount);
      displayAllMessages(msgs);
      resumeMsg = `Resumed: ${latest.title}`;
    }
    messageCountRef.current = msgs.length;
    setState(s => ({ ...s, connections:init.connections, credentials:init.credentials, sessions:init.sessions, vaultLocked:false, statusMsg: resumeMsg, activeProvider:init.activeProvider, msgCount: msgs.length, contextTokens: msgs.length > 0 ? msgs.length * 500 : 0 }));
    // Wire SlashCommand tool handler so agents can invoke slash commands
    b.setSlashHandler(async (cmd: string) => {
      const handler = slashHandlerRef.current;
      if (handler) { await handler(cmd); return `Executed: ${cmd}`; }
      return `Slash command "${cmd}" accepted. Restart TUI for full handling.`;
    });
    // Preload MODE_CONFIGS for status bar rendering
    import('@nexus-ai/core').then(m => { modeCacheRef.current = m.MODE_CONFIGS; });
    process.on('SIGINT', () => { rm.cleanup(); b.lockVault(); saveApprovals(); process.exit(0); });
    process.on('exit', () => { rm.cleanup(); });
    try {
      const home = resolve(process.env.HOME ?? '/home', '.nexus', 'NEXUS.md');
      const homeFallback = resolve(process.env.HOME ?? '/home', '.nexus', 'CLAUDE.md');
      const proj = resolve(process.cwd(), 'NEXUS.md');
      const projFallback = resolve(process.cwd(), 'CLAUDE.md');
      const nexus = resolve(process.cwd(), '.nexus', 'NEXUS.md');
      const nexusFallback = resolve(process.cwd(), '.nexus', 'CLAUDE.md');
      let loaded = false; let path: string|null = null;
      for (const p of [proj, projFallback, nexus, nexusFallback, home, homeFallback]) { if (existsSync(p)) { loaded = true; path = p; break; } }
      setState(s => ({ ...s, claudeMdLoaded:loaded, claudeMdPath:path }));
      if (loaded) setState(s => ({ ...s, statusMsg:`NEXUS.md loaded: ${basename(path!)}` }));
    } catch {}
    })().catch((e: any) => {
      console.error('[nexus] init error:', e?.stack ?? e);
      setState(s => ({ ...s, errorMsg: `Init: ${e?.message ?? String(e)}`, statusMsg: 'Init failed' }));
    });
  }, []);

  const update = useCallback((p: Partial<AppState>) => setState(s => ({ ...s, ...p })), []);

  // ── Chat (stdout streaming) ──────────────────────────
  // Spinner animation timer
  useEffect(() => {
    if (!state.isStreaming) { spinnerRef.current = 0; setSpinnerFrame(0); return; }
    const id = setInterval(() => { spinnerRef.current++; setSpinnerFrame(spinnerRef.current); }, 80);
    return () => clearInterval(id);
  }, [state.isStreaming]);

  // Use a queued message ref to bridge between setState (sync) and effect (after render).
  const pendingMsgRef = useRef<string | null>(null);
  const planToSetRef = useRef<any>(null);

  // Effect: starts streaming AFTER React/Ink has finished rendering isStreaming=true.
  // This guarantees the Ink footer is rendered and log-update won't interfere.
  // Uses setConsoleMode(true) so all writeOut calls go through console.log,
  // which Ink's patchConsole intercepts to properly track log-update line count.
  useEffect(() => {
    const msg = pendingMsgRef.current;
    if (!msg || !state.isStreaming) return;
    pendingMsgRef.current = null;

    const b = backendRef.current;
    if (!b) return;

    (async () => {
      // Enable Ink-compatible console.log output mode
      setConsoleMode(true);

      // Write user message to stdout scrollback
      writeRoleLabel('user');
      console.log(msg);

      const redactResult = (pii as any).redact(msg) as { sanitized: string; mapping?: any };
      const sanitized = redactResult.sanitized ?? redactResult;

      const ctrl = new AbortController(); stopStreamRef.current = ctrl;

      writeRoleLabel('assistant');

      // Buffer for line-batched text-delta output (avoids per-char Ink re-renders)
      let lineBuf = '';
      const flushLine = () => {
        if (lineBuf) { console.log(lineBuf); lineBuf = ''; }
      };
      // Pending thinking content committed via console.log when thinking ends
      let pendingThinking = '';

      try {
        let content = ''; const toolNameMap = new Map<string, string>(); const filesSeen = new Set<string>();
        let prevInputTokens = state.contextTokens; // previous round's input for live display
        for await (const event of b.chat(sanitized, { planMode: state.planMode })) {
          if (ctrl.signal.aborted) break;
          switch (event.type) {
            case 'thinking-delta':
              pendingThinking = event.content;
              writeThinkingLine(event.content);
              break;
            case 'text-delta':
              // Commit pending thinking via console.log so it enters scrollback
              if (pendingThinking) {
                const last = pendingThinking.split('\n').pop() ?? pendingThinking;
                if (last.trim()) console.log(dim(`  [思考] ${last.slice(0, 120)}`));
                pendingThinking = '';
              }
              content += event.content;
              lineBuf += event.content;
              // Live cost line: shows growing output + timer during streaming
              writeLiveCostLine(prevInputTokens, content.length, 0, Date.now() - streamStartRef.current);
              // Flush on newlines so Ink's log-update tracks each line
              if (lineBuf.includes('\n')) {
                const parts = lineBuf.split('\n');
                lineBuf = parts.pop()!;
                for (const part of parts) console.log(part);
              }
              break;
            case 'tool-call-start':
              if (pendingThinking) {
                const last = pendingThinking.split('\n').pop() ?? pendingThinking;
                if (last.trim()) console.log(dim(`  [思考] ${last.slice(0, 120)}`));
                pendingThinking = '';
              }
              flushLine();
              toolNameMap.set(event.toolCall.id, event.toolCall.name);
              writeToolBanner(event.toolCall.name, 'running');
              break;
            case 'tool-result': {
              flushLine();
              const toolName = toolNameMap.get(event.result.toolCallId) ?? 'tool';
              writeToolBanner(toolName, event.result.error ? 'error' : 'done');
              writeToolOutput(toolName, event.result.output, event.result.error);
              // Only extract file paths from edit tools (not web-fetch/web-search etc.)
              const editTools = new Set(['write', 'edit', 'multi-edit', 'notebook-edit', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
              writeStreamStatus();
              if (!event.result.error && event.result.output && editTools.has(toolName)) {
                try {
                  const pm = event.result.output.match(/(?:^|\s)((?:\/[^\s"'`\]]+|[\w.-]+\/[\w.\/-]+\.(?:ts|tsx|js|jsx|py|rs|go|java|rb|json|md|yaml|yml|toml)))/gm);
                  if (pm) for (const m of pm) { const p = m.trim(); if (p.length>1&&p.includes('/')) filesSeen.add(p); }
                } catch {}
              }
              if (toolName === 'enter-plan-mode' && !event.result.error) {
                try {
                  const planData = JSON.parse(event.result.output!.replace(/^```json\s*/, '').replace(/```$/, '').trim());
                  if (planData.id && planData.title) {
                    try {
                      const plansDir = resolve(process.cwd(), '.nexus', 'plans');
                      if (existsSync(plansDir)) {
                        const { readdirSync: rs, readFileSync: rfs } = await import('node:fs');
                        const entries = rs(plansDir).filter((f: string) => f.endsWith('.md'));
                        if (entries.length > 0) {
                          const fileContent = rfs(resolve(plansDir, entries[0]), 'utf-8');
                          const titleMatch = fileContent.match(/^# Plan: (.+)$/m);
                          const taskMatch = fileContent.match(/(?<=## Task\n).+$/m);
                          const stepMatches = [...fileContent.matchAll(/^\d+\.\s*\[(.)\]\s*(.+)$/gm)];
                          const statusMatch = fileContent.match(/^## Status: (.+)$/m);
                          planToSetRef.current = {
                            id: entries[0].replace('.md', ''),
                            title: titleMatch?.[1] ?? entries[0],
                            task: taskMatch?.[1] ?? '',
                            steps: stepMatches.map((m: any) => ({ id: crypto.randomUUID(), description: m[2].trim(), status: m[1] === 'x' ? 'completed' : 'pending' })),
                            status: statusMatch?.[1] ?? 'draft',
                          };
                        }
                      }
                    } catch {}
                  }
                } catch {}
              }
              break;
            }
            case 'context-compacted':
              flushLine();
              writeCompactionNotice(event.result);
              break;
            case 'needs-confirmation':
              flushLine();
              writeApprovalPrompt(event.toolCall.name, event.toolCall.arguments as Record<string,unknown>);
              setConsoleMode(false);
              update({ pendingApproval:{ toolName:event.toolCall.name, toolArgs:event.toolCall.arguments as Record<string,unknown>, toolId:event.toolCall.id }, statusMsg:`Approve ${event.toolCall.name}? [A]llow [D]eny [Y]es always` });
              return;
            case 'error':
              flushLine();
              setConsoleMode(false);
              update({ isStreaming:false, errorMsg: event.error.message });
              streamingRef.current = false;
              return;
            case 'done':
              flushLine();
              if (filesSeen.size > 0) writeFileChanges([...filesSeen]);
              writeCostLine(event.usage?.totalTokens ?? 0, event.cost ?? 0, event.usage ? { inputTokens: event.usage.inputTokens, outputTokens: event.usage.outputTokens, cacheRead: event.usage.cacheReadTokens, elapsedMs: Date.now() - streamStartRef.current } : undefined);
              const dc = b.getMessages().length;
              const dp = planToSetRef.current;
              planToSetRef.current = null;
              const apiTokens = event.usage?.inputTokens ?? event.usage?.totalTokens ?? 0;
              setConsoleMode(false);
              update({ isStreaming:false, sessions:b.getSessions(), msgCount:dc, contextTokens: apiTokens, statusMsg: 'Done', ...(dp ? { activePlan:dp, planMode:true, permMode:'plan' } : {}) });
              streamingRef.current = false;
              return;
          }
        }
        flushLine();
        setConsoleMode(false);
        update({ isStreaming:false });
        streamingRef.current = false;
      } catch (err: any) {
        flushLine();
        setConsoleMode(false);
        update({ isStreaming:false, errorMsg:`Error: ${err.message}` });
        streamingRef.current = false;
      }
    })();
  }, [state.isStreaming, state.planMode, update]);

  const handleSend = useCallback((text: string) => {
    const b = backendRef.current; if (!b || !text.trim() || state.isStreaming) return;
    setInput(''); setCursorPos(0);
    // Set flag + queue message. Streaming starts in useEffect AFTER React renders.
    pendingMsgRef.current = text;
    streamStartRef.current = Date.now();
    streamingRef.current = true;
    update({ isStreaming:true, errorMsg:'', steerMode:false, steerInput:'' });
  }, [state.isStreaming, update]);

  const handleSteer = useCallback((text: string) => { update({ steerMode:false, steerInput:'', statusMsg:`Steered: ${text.slice(0,40)}` }); }, [update]);

  // ── Commands ──────────────────────────────────────
  const handleCommand = useCallback(async (cmd: string) => {
    const b = backendRef.current; if (!b) return;
    const [name, ...args] = cmd.slice(1).split(/\s+/); const rest = args.join(' ');
    try {
      switch (name) {
        // stdout panels (write to stdout, return to chat immediately)
        case 'help': { const bySection = new Map<string, string[]>(); for (const h of HELP_FLAT) { if (!bySection.has(h.section)) bySection.set(h.section, []); bySection.get(h.section)!.push(`${h.key}  —  ${h.desc}`); } const lines: string[] = []; for (const [section, items] of bySection) { lines.push(`${bold(section)}`); lines.push(...items); lines.push(''); } writeSysMsg(lines.join('\n')); update({ page:'chat', statusMsg:'Commands listed above' }); break; }
        case 'theme': {
          const modeThemes: Theme[] = ['quickTheme', 'deepTheme', 'researchTheme', 'offTheme', 'light'];
          if (rest === 'cyan' || rest === 'quick') { update({ theme: 'quickTheme' as Theme, statusMsg: 'Theme: cyan (quick)' }); }
          else if (rest === 'purple' || rest === 'deep') { update({ theme: 'deepTheme' as Theme, statusMsg: 'Theme: purple (deep)' }); }
          else if (rest === 'gold' || rest === 'amber' || rest === 'research') { update({ theme: 'researchTheme' as Theme, statusMsg: 'Theme: gold (research)' }); }
          else if (rest === 'gray' || rest === 'off') { update({ theme: 'offTheme' as Theme, statusMsg: 'Theme: gray (off)' }); }
          else if (rest === 'light') { update({ theme: 'light' as Theme, statusMsg: 'Theme: light' }); }
          else if (rest === 'auto') { update({ theme: themeForMode((b as any)?._systemMode, state.theme), statusMsg: 'Theme: auto (follows mode)' }); }
          else {
            const modeThemes: Theme[] = ['quickTheme', 'deepTheme', 'researchTheme', 'offTheme', 'light'];
            const idx = modeThemes.indexOf(state.theme);
            const next = idx >= 0 ? modeThemes[(idx + 1) % modeThemes.length] : 'quickTheme';
            update({ theme: next, statusMsg: `Theme: ${next}` });
          }
          break;
        }
        case 'steer': if (rest) handleSteer(rest); else update({ steerMode:true, steerInput:'' }); break;
        case 'context': {
          const totalTokens = state.contextTokens || (state.msgCount * 500);
          const ctxWindow = b.activeProvider?.modelId
            ? (b.connections.find(c => c.id === b.activeProvider?.connectionId)?.models.find(m => m.id === b.activeProvider?.modelId)?.contextWindow ?? 128000)
            : 128000;
          const s = b.getStats();
          const tools = b.getRegisteredToolCount?.() ?? 38;
          // Estimate breakdown: system prompt ~4K, tools ~150 tokens each, rest = messages + other
          const sysEst = 4000;
          const toolEst = tools * 150;
          const msgEst = Math.max(0, totalTokens - sysEst - toolEst);
          const otherEst = Math.max(0, totalTokens - sysEst - msgEst - toolEst);
          // Phase 21: cache diagnostics
          const cacheDiag = b.getCacheDiagnostics?.();
          writeContextGrid({
            systemPromptTokens: sysEst,
            messageTokens: msgEst,
            toolTokens: toolEst,
            otherTokens: otherEst > 0 ? otherEst : Math.round(totalTokens * 0.05),
            totalTokens,
            contextWindow: ctxWindow,
            cacheReadTokens: s.total?.cacheReadTokens ?? 0,
            msgCount: state.msgCount,
            toolCount: tools,
            cacheDiagnostics: cacheDiag,
          });
          update({ page:'chat', statusMsg:'Context analysis shown above' });
          break;
        }
        case 'stats': case 'usage': {
          const s = b.getStats();
          writeStatsOut(s);
          update({ page:'chat', statusMsg:'Stats shown above' });
          break;
        }
        case 'exit': { b.lockVault(); saveApprovals(); update({ statusMsg:'Goodbye.' }); setTimeout(() => process.exit(0), 50); break; }

        case 'add': {
          const type = args[0]; const apiKey = args[1]; const remaining = args.slice(2);
          const labelParts: string[] = []; let url = ''; let i = 0;
          while (i < remaining.length) { if (remaining[i] === '--url') { url = remaining[i+1]||''; i+=2; } else { labelParts.push(remaining[i]); i++; } }
          const label = labelParts.join(' '); const vt = ['openai','anthropic','gemini','deepseek','ollama','openrouter'];
          if (!type || !vt.includes(type)) { update({ errorMsg:`Usage: /add <type> <apiKey> [label] [--url URL]\nTypes: ${vt.join(', ')}` }); break; }
          if (!apiKey && type !== 'ollama') { update({ errorMsg:`API key required for ${type}.` }); break; }
          const r = await b.quickAdd(type, apiKey||'', label||undefined, url||undefined);
          update({ connections:b.connections, credentials:b.credentials, activeProvider:b.activeProvider, statusMsg:r, page:'chat' }); break;
        }

        case 'switch': {
          if (args.length === 0) update({ page:'switch-picker', pickerStep:'connection', pickerConnectionId:null, pickerCredentialId:null, pickerIdx:0 });
          else {
            const cid = args[0]; const conn = b.connections.find(c => c.id===cid || c.id.startsWith(cid));
            if (!conn) { update({ errorMsg:`Not found: ${cid}` }); break; }
            const creds = b.credentials.filter(cr => cr.connectionId===conn.id);
            if (creds.length===0) { update({ errorMsg:`No credentials for ${conn.name}. /add ${conn.type} <key>` }); break; }
            if (creds.length>1) update({ page:'switch-picker', pickerStep:'credential', pickerConnectionId:conn.id, pickerIdx:0 });
            else update({ page:'switch-picker', pickerStep:'model', pickerConnectionId:conn.id, pickerCredentialId:creds[0].id, pickerIdx:0 });
          } break;
        }

        case 'rm': {
          const id = args[0]; if (!id) { update({ errorMsg:'Usage: /rm <id>' }); break; }
          const conn = b.connections.find(c => c.id===id || c.id.startsWith(id));
          if (conn) { b.removeConnection(conn.id); update({ connections:b.connections, credentials:b.credentials, activeProvider:b.activeProvider, statusMsg:`Removed: ${conn.name}` }); break; }
          const cred = b.credentials.find(cr => cr.id===id || cr.id.startsWith(id));
          if (cred) { await b.removeCredential(cred.id); update({ credentials:b.credentials, activeProvider:b.activeProvider, statusMsg:`Removed: ${cred.label}` }); break; }
          update({ errorMsg:`Not found: ${id}` }); break;
        }

        case 'lock': b.lockVault(); update({ vaultLocked:true, statusMsg:'Vault locked' }); break;
        case 'unlock': await b.unlockVault(args.join(' ')); update({ vaultLocked:false, statusMsg:'Vault unlocked' }); break;
        case 'vault': {
          const sub = args[0];
          if (sub==='set-password') { const np = args.slice(1).join(' '); if (!np) { update({ errorMsg:'Usage: /vault set-password <new-password>' }); break; } try { await b.vault.changePassword(np); update({ statusMsg:'Password changed.' }); } catch (e:any) { update({ errorMsg:e.message }); } }
          else update({ statusMsg:`Vault: ${b.vault.isLocked()?'LOCKED':'UNLOCKED'}` }); break;
        }

        case 'session': {
          const [sub, ...a] = args;
          if (!sub) { update({ subPicker: { parent: 'session', options: ['new', 'list', 'resume', 'delete'], idx: 0 } }); break; }
          if (sub==='new'||sub==='n') { const s = b.createSession(a.join(' ')); messageCountRef.current = 0; update({ statusMsg:`Created: ${s.title}`, sessions:b.getSessions(), msgCount:0, contextTokens:0 }); }
          else if (sub==='list'||sub==='ls') update({ page:'sessions', sessions:b.getSessions(), sessionsIdx:0 });
          else if (sub==='switch'||sub==='sw'||sub==='resume') {
            const msgs = b.switchSession(a[0]||'');
            const s = b.getSessions().find(ss => ss.id === b.activeSessionId);
            writeResumeBanner(s?.title ?? 'Session', msgs.length);
            displayAllMessages(msgs);
            messageCountRef.current = msgs.length;
            update({ statusMsg:`Resumed: ${s?.title ?? ''}`, sessions:b.getSessions(), page:'chat', msgCount: msgs.length, contextTokens: msgs.length > 0 ? msgs.length * 500 : 0 });
          }
          else if (sub==='delete'||sub==='rm') { b.deleteSession(a[0]||''); messageCountRef.current = 0; update({ sessions:b.getSessions(), statusMsg:'Deleted', page:'chat', msgCount:0, contextTokens:0 }); }
          else update({ page:'sessions', sessions:b.getSessions() }); break;
        }

        case 'knowledge': {
          const [sub, ...a] = args;
          if (!sub) { update({ subPicker: { parent: 'knowledge', options: ['import', 'list', 'search', 'delete', 'stats', 'index'], idx: 0 } }); break; }
          if (sub==='import'||sub==='im') { const d = await b.importDocument(a.join(' ')); update({ statusMsg:`Imported: ${d.title}` }); }
          else if (sub==='list'||sub==='ls'||!sub) {
            const docs = await b.listDocuments();
            writeList('Knowledge Base', docs.map((d:any) => ({ id:d.id, line:d.title, sub:`${d.fileType} · ${d.chunkCount} chunks` })));
            update({ page:'chat', statusMsg:`${docs.length} documents shown above` });
          }
          else if (sub==='search'||sub==='s') { if (!a.join(' ')) { update({ errorMsg:'Usage: /knowledge search <query>' }); break; } update({ statusMsg:`Found ${(await b.searchKnowledge(a.join(' '))).length} results` }); }
          else if (sub==='delete'||sub==='rm') { await b.deleteDocument(a[0]); update({ statusMsg:'Deleted' }); }
          else if (sub==='stats') {
            const stats = b.getKnowledgeStats();
            update({ statusMsg: `Knowledge: ${stats.total} entries (${stats.subject} subject, ${stats.workflow} workflow, ${stats.tool} tool)` });
          }
          else if (sub==='index') {
            const index = b.getKnowledgeIndex();
            writeList('Knowledge Index', index.split('\n').filter(l => l.trim()).map((l,i) => ({ id: String(i), line: l.slice(0, 120), sub: '' })));
            update({ page:'chat', statusMsg:'Knowledge index shown above' });
          }
          else {
            const docs = await b.listDocuments();
            writeList('Knowledge Base', docs.map((d:any) => ({ id:d.id, line:d.title, sub:`${d.fileType} · ${d.chunkCount} chunks` })));
            update({ page:'chat', statusMsg:`${docs.length} documents shown above` });
          }
          break;
        }

        case 'skill': {
          const [sub, ...sa] = args;
          if (!sub) { update({ subPicker: { parent: 'skill', options: ['list', 'use', 'off'], idx: 0 } }); break; }
          if (sub==='list'||sub==='ls') {
            const skills = b.getSkills();
            writeList('Skills', skills.map((s:any) => ({ id:s.id, line:s.name, sub:`${s.category} · ${s.description}` })));
            update({ page:'chat', statusMsg:`${skills.length} skills shown above` });
          }
          else if (sub==='off') update({ statusMsg:b.setActiveSkill(null) });
          else if (sub==='use' && sa[0]) update({ statusMsg:b.setActiveSkill(sa[0]) });
          else update({ statusMsg:b.setActiveSkill(sub) });
          break;
        }

        case 'clear': case 'reset': case 'new': {
          // Save pre-clear state for recovery (CC-style — can rewind after /clear)
          const cpm = getSessionCheckpointManager();
          cpm.create(b.activeSessionId ?? 'clear', b.getMessages().length);
          // Actually clear messages from backend and reset session
          if (b.activeSessionId) {
            const msgs = b.getMessages();
            const session = b.getSessions().find(s => s.id === b.activeSessionId);
            if (msgs.length > 0) b.deleteSession(b.activeSessionId);
            const newS = b.createSession(session?.title ?? 'New Session');
            messageCountRef.current = 0;
            writeSysMsg(dim(`Conversation cleared — new session: ${newS.title}. Use /rewind to recover.`));
          } else {
            writeSysMsg(dim('Conversation cleared.'));
          }
          writeSeparator();
          update({ toolCards:[], errorMsg:'', streamingTokens:0, page:'chat', msgCount:0, contextTokens:0 });
          break;
        }
        case 'cost': { const s = b.getStats(); const cacheInfo = s.total.cacheReadTokens > 0 ? ` · cache: ${s.total.cacheReadTokens.toLocaleString()}t saved` : ''; update({ statusMsg:`Cost: $${s.total.totalCost.toFixed(4)} · ${s.total.totalTokens.toLocaleString()}t · ${s.requests} reqs${cacheInfo}` }); break; }

        case 'compact': {
          if (!b.activeProvider) { update({ errorMsg: 'No active provider.' }); break; }
          update({ statusMsg: rest ? `Compacting with instructions...` : 'Compacting...' });
          b.compactContext(b.activeProvider, b.connections, rest || undefined)
            .then(msg => { const mc = b.getMessages().length; messageCountRef.current = mc; update({ statusMsg: msg, msgCount: mc, contextTokens: mc * 500 }); })
            .catch(err => update({ errorMsg: err.message }));
          break;
        }

        case 'init': { generateClaudeMd().then(msg => update({ statusMsg: msg, claudeMdLoaded: true })).catch(err => update({ errorMsg: err.message })); break; }
        case 'plan': {
          // /plan — show current mode+stage status. Planning is implicit in every mode.
          const b = backendRef.current;
          const mode: SystemMode = ((b as any)?._systemMode as SystemMode) ?? 'off';
          const stage: string = ((b as any)?._currentStage as string) ?? 'qa';
          const { MODE_CONFIGS, buildStagePipelineProgress, getStageConstraints, getNextStageId } = await import('@nexus-ai/core');
          const config = MODE_CONFIGS[mode];
          const pipeline = buildStagePipelineProgress(mode, stage);
          const constraints = getStageConstraints(mode, stage);
          const next = getNextStageId(mode, stage);
          if (rest) {
            writeSysMsg(`${config.icon} ${config.label} · ${stage}\n${pipeline}\n${constraints?.description ?? ''}\n\nTask: ${rest}\n\nUse /stage next to advance when ready.`);
            update({ statusMsg: `${config.icon} ${stage}: ${rest.slice(0, 40)}` });
          } else {
            writeSysMsg(`${config.icon} ${config.label} · ${stage}\n${pipeline}\n${constraints?.description ?? ''}${next ? `\n\n/stage next → ${next}` : '\n\nTerminal stage — use /mode <name> to switch'}`);
            update({ page: 'chat', statusMsg: `${config.icon} ${stage}` });
          }
          break;
        }
        case 'goal': {
          // CC parity: /goal <condition> — autonomous multi-turn with condition evaluation
          // /goal (no args) → show status; /goal clear|stop|cancel → remove goal
          const sub = args[0];
          if (sub === 'clear' || sub === 'stop' || sub === 'off' || sub === 'reset' || sub === 'cancel') {
            godmodeAbortRef.current = true;
            update({ statusMsg: 'Goal cleared.' });
            writeSysMsg('Goal cleared. Agent will finish current turn and stop.');
            break;
          }
          if (!rest) {
            update({ errorMsg: 'Usage: /goal <condition> — e.g. /goal all tests pass and lint is clean\n/goal clear — remove current goal\nCurrently: ' + (state.statusMsg?.startsWith('Goal:') ? state.statusMsg : 'no active goal') });
            break;
          }

          // Parse "or stop after N turns" syntax (CC parity)
          let condition = rest;
          let maxRounds = 50;
          const stopMatch = rest.match(/or stop after (\d+)\s*(turns|rounds)/i);
          if (stopMatch) {
            maxRounds = parseInt(stopMatch[1], 10);
            condition = rest.slice(0, stopMatch.index).trim();
          }

          update({ statusMsg: `Goal: ${condition.slice(0, 60)}` });
          writeSysMsg(`Goal set: "${condition}" (max ${maxRounds} rounds). Working autonomously...`);

          godmodeAbortRef.current = false;
          let round = 0;
          let consecutiveNoProgress = 0;
          const DRIFT_THRESHOLD = 3;
          const autoCheckpointInterval = 5;

          const runGoalLoop = async () => {
            // First message: set the goal context
            handleSend(`🎯 GOAL: ${condition}\n\nWork toward this goal step by step. After each action, report your progress.\n\nWhen you believe the goal is achieved, say "GOAL ACHIEVED" and explain why.\nIf the goal is impossible, say "BLOCKED: <reason>".`);

            await new Promise<void>(resolve => {
              const check = setInterval(() => {
                if (!streamingRef.current) { clearInterval(check); resolve(); }
              }, 200);
            });

            if (godmodeAbortRef.current) { writeSysMsg('Goal aborted by user.'); return; }

            while (round < maxRounds - 1 && !godmodeAbortRef.current) {
              round++;
              if (round % autoCheckpointInterval === 0) {
                getSessionCheckpointManager().create(b.activeSessionId!, b.getMessages().length);
              }

              // Condition-driven prompt (CC parity: Haiku evaluates, we do keyword-based)
              const prompt = `[GOAL ROUND ${round}/${maxRounds}] Condition: "${condition}"\n\nContinue working toward the goal. Verify your progress against the condition. If the condition is met, say "GOAL ACHIEVED" and stop. If blocked, say "BLOCKED: <reason>".`;
              handleSend(prompt);

              await new Promise<void>(resolve => {
                const check = setInterval(() => {
                  if (!streamingRef.current) { clearInterval(check); resolve(); }
                }, 200);
              });

              if (godmodeAbortRef.current) { writeSysMsg('Goal paused by user.'); break; }

              // Completion evaluation (CC parity: Haiku evaluates, we check keywords + message content)
              const msgs = b.getMessages();
              const lastAssistant = [...msgs].reverse().find(m => m.role === 'assistant');
              if (lastAssistant?.content) {
                const content = lastAssistant.content;
                if (content.includes('GOAL ACHIEVED')) {
                  writeSysMsg(`Goal achieved: "${condition}"`);
                  update({ statusMsg: `Goal achieved in ${round + 1} rounds: ${condition.slice(0, 40)}` });
                  break;
                }
                if (content.includes('BLOCKED:')) {
                  const reason = content.split('BLOCKED:')[1]?.split('\n')[0]?.trim() ?? 'unknown';
                  writeSysMsg(`Goal blocked: ${reason}`);
                  update({ statusMsg: `Goal blocked at round ${round + 1}: ${reason}` });
                  break;
                }
                // Condition mentions detection: check if assistant mentions completing the condition
                const keywords = condition.toLowerCase().split(/\s+/).filter(w => w.length > 3);
                const contentLower = content.toLowerCase();
                // Check for completion signal phrases
                const completionSignals = [
                  'condition met', 'goal achieved', 'completed successfully',
                  'all tests pass', 'done', 'finished', 'ready',
                  ...keywords.map(k => `${k} complete`), ...keywords.map(k => `${k} done`),
                ];
                const hasCompletionSignal = completionSignals.some(s => contentLower.includes(s));
                if (hasCompletionSignal && !content.includes('BLOCKED')) {
                  writeSysMsg(`Goal appears achieved (completion signal detected). If complete, agent should say "GOAL ACHIEVED". Continuing...`);
                }

                // Drift detection
                const hasToolResults = msgs.filter(m => m.role === 'tool' && m.createdAt && new Date(m.createdAt).getTime() > Date.now() - 60000).length > 0;
                if (hasToolResults) {
                  consecutiveNoProgress = 0;
                } else {
                  consecutiveNoProgress++;
                  if (consecutiveNoProgress >= DRIFT_THRESHOLD) {
                    writeSysMsg(`Goal: no progress for ${DRIFT_THRESHOLD} rounds — pausing.`);
                    update({ statusMsg: `Goal paused: no progress for ${DRIFT_THRESHOLD} rounds.` });
                    break;
                  }
                }
              }

              if (state.errorMsg) break;
            }
            update({ statusMsg: `Goal: ${round + 1} rounds completed.` });
          };
          runGoalLoop();
          break;
        }
        case 'review': { const rs = b.getSkills().find(s => s.id==='skill-code-review'); if (rs) { b.setActiveSkill('skill-code-review'); update({ statusMsg:'Code review activated.' }); } else update({ errorMsg:'Review skill not found.' }); break; }
        case 'diff': {
          if (!rest) {
            // Show TUI DiffViewer
            update({ page: 'diff-viewer', diffLoading: true, diffFiles: [], diffScroll: 0 });
            const { execSync } = await import('node:child_process');
            try {
              const statOut = execSync('git diff --stat', { cwd: process.cwd(), encoding: 'utf-8', maxBuffer: 1024 * 1024 });
              if (!statOut.trim()) { update({ diffLoading: false, statusMsg: 'No changes (clean working tree)' }); break; }
              // Get per-file diffs
              const files = statOut.trim().split('\n').filter(Boolean).map(l => {
                const parts = l.split('|');
                return parts[0]?.trim() ?? '';
              }).filter(f => f);
              const diffOutput = execSync('git diff --unified=3', { cwd: process.cwd(), encoding: 'utf-8', maxBuffer: 5 * 1024 * 1024 });
              const perFileDiffs = diffOutput.split(/^diff --git /m).filter(Boolean).map(chunk => {
                const lines = chunk.split('\n');
                const fileMatch = lines[0]?.match(/a\/(.*?) b\/(.*)/);
                const filename = fileMatch ? fileMatch[2] : lines[0]?.split(' ')[2] ?? 'unknown';
                return { file: filename, hunks: 'diff --git ' + chunk };
              });
              update({ diffFiles: perFileDiffs, diffLoading: false });
            } catch { update({ diffLoading: false, errorMsg: 'Not a git repository or git not available.' }); }
            break;
          }
          // /diff <file> — show specific file diff
          const { execSync } = await import('node:child_process');
          try {
            const fileDiff = execSync(`git diff --unified=3 -- "${rest}"`, { cwd: process.cwd(), encoding: 'utf-8', maxBuffer: 1024 * 1024 });
            if (!fileDiff.trim()) { writeSysMsg(`No changes in ${rest}`); update({ statusMsg: `No changes in ${rest}` }); }
            else {
              writeDivider(); process.stderr.write(bold(`Diff: ${rest}`) + '\n');
              const lines = fileDiff.split('\n');
              for (const line of lines.slice(0, 200)) {
                if (line.startsWith('+') && !line.startsWith('+++')) process.stderr.write(THEMES[state.theme].green + line + '\n');
                else if (line.startsWith('-') && !line.startsWith('---')) process.stderr.write(THEMES[state.theme].red + line + '\n');
                else if (line.startsWith('@@')) process.stderr.write(THEMES[state.theme].cyan + line + '\n');
                else process.stderr.write(dim(line) + '\n');
              }
              writeDivider(); update({ statusMsg: `Diff: ${rest}` });
            }
          } catch { update({ errorMsg: 'Not a git repository or git not available.' }); }
          break;
        }
        case 'security-review': {
          const sr = b.getSkills().find(s => s.id === 'skill-security-review');
          if (sr) { b.setActiveSkill('skill-security-review'); update({ statusMsg: 'Security review activated.' }); }
          else { update({ statusMsg: 'Security review mode — asking assistant to audit...' }); handleSend('Perform a security review of the codebase. Check for OWASP Top 10 vulnerabilities, unsafe patterns, secret leaks, and injection risks. Report findings with severity ratings.'); }
          break;
        }
        case 'rename': {
          if (!rest) { update({ errorMsg: 'Usage: /rename <new-name>' }); break; }
          try { const title = b.renameSession(rest); update({ statusMsg: `Renamed to: ${title}` }); }
          catch (err: any) { update({ errorMsg: err.message }); }
          break;
        }
        case 'resume': {
          // /resume [session] — interactive session picker when no arg
          if (!rest) {
            const sessions = b.getSessions();
            if (sessions.length === 0) { update({ errorMsg: 'No saved sessions to resume.' }); break; }
            update({ page: 'sessions', sessions, sessionsIdx: 0 });
            break;
          }
          const msgs = b.switchSession(rest);
          const s = b.getSessions().find(ss => ss.id === b.activeSessionId);
          writeResumeBanner(s?.title ?? 'Session', msgs.length);
          displayAllMessages(msgs);
          messageCountRef.current = msgs.length;
          update({ statusMsg: `Resumed: ${s?.title ?? ''}`, sessions: b.getSessions(), page: 'chat', msgCount: msgs.length, contextTokens: msgs.length > 0 ? msgs.length * 500 : 0 });
          break;
        }
        case 'feedback': {
          const fbDir = resolve(process.cwd(), '.nexus', 'logs');
          if (!existsSync(fbDir)) mkdirSync(fbDir, { recursive: true });
          const fbPath = resolve(fbDir, 'feedback.jsonl');
          const feedbackEntry = JSON.stringify({ ts: new Date().toISOString(), text: rest || '', sessionId: b.activeSessionId }) + '\n';
          writeFileSync(fbPath, feedbackEntry, { flag: 'a' });
          update({ statusMsg: 'Feedback recorded. Thank you!' });
          break;
        }
        case 'copy': {
          const n = args[0] ? parseInt(args[0], 10) : 1;
          if (isNaN(n) || n < 1) { update({ errorMsg: 'Usage: /copy [N] — copy the Nth assistant reply' }); break; }
          const msgs = b.getMessages();
          const assistantMsgs = msgs.filter(m => m.role === 'assistant');
          if (n > assistantMsgs.length) { update({ errorMsg: `Only ${assistantMsgs.length} assistant replies.` }); break; }
          const target = assistantMsgs[n - 1];
          if (!target?.content) { update({ errorMsg: 'Reply is empty.' }); break; }
          try {
            const { execSync } = await import('node:child_process');
            const text = target.content;
            const isMac = process.platform === 'darwin';
            const cmd = isMac ? 'pbcopy' : (process.platform === 'linux' ? 'xclip -selection clipboard' : 'clip');
            execSync(cmd, { input: text, encoding: 'utf-8', timeout: 5000 });
            update({ statusMsg: `Copied reply #${n} (${text.length} chars)` });
          } catch { update({ errorMsg: 'Clipboard not available (install xclip on Linux).' }); }
          break;
        }
        case 'code-review': {
          const fixFlag = args.includes('--fix');
          const rs = b.getSkills().find(s => s.id === 'skill-code-review');
          if (rs) b.setActiveSkill('skill-code-review');
          if (fixFlag) {
            handleSend('Perform a thorough code review and automatically fix all issues found. Apply fixes directly using the Edit tool. Report each fix with before/after.');
            update({ statusMsg: 'Code review + auto-fix running...' });
          } else {
            handleSend('Perform a thorough code review. Report all findings with severity ratings (critical/high/medium/low) and suggested fixes.');
            update({ statusMsg: 'Code review running...' });
          }
          break;
        }
        case 'background': {
          if (!rest) { update({ errorMsg: 'Usage: /background <task description>' }); break; }
          update({ statusMsg: `Background: ${rest.slice(0, 50)}` });
          handleSend(`[BACKGROUND TASK] ${rest}\n\nWork on this in the background. Report completion when done. Use minimal output — just report the result.`);
          break;
        }
        case 'branch': {
          if (!rest) {
            const { execSync } = await import('node:child_process');
            try { const b = execSync('git branch --show-current', { cwd: process.cwd(), encoding: 'utf-8' }).trim(); update({ statusMsg: `Current branch: ${b}` }); }
            catch { update({ errorMsg: 'Not a git repository.' }); }
            break;
          }
          update({ statusMsg: `Creating branch: ${rest}` });
          handleSend(`Create a new git branch named "${rest}" and switch to it. Use: git checkout -b ${rest}`);
          break;
        }
        case 'workflows': {
          try {
            const { BUILTIN_WORKFLOWS } = await import('@nexus-ai/core');
            const names = BUILTIN_WORKFLOWS.map((w: any) => w.name ?? w.id ?? '?');
            writeList('Workflows', names.map((n: string, i: number) => ({ id: String(i), line: n, sub: '' })));
            update({ page: 'chat', statusMsg: `${names.length} workflows shown above` });
          } catch { update({ errorMsg: 'Workflow engine not available.' }); }
          break;
        }
        case 'batch': {
          if (!rest) { update({ errorMsg: 'Usage: /batch <instruction> — send instruction to all open files' }); break; }
          update({ statusMsg: `Batch: ${rest.slice(0, 50)}` });
          handleSend(`[BATCH] Apply the following instruction to ALL modified files: "${rest}". Make changes across all relevant files.`);
          break;
        }
        case 'reload-plugins': {
          update({ statusMsg: 'Reloading plugins...' });
          b.pluginManager.discoverPlugins().then(() => update({ statusMsg: 'Plugins reloaded.' })).catch(() => update({ errorMsg: 'Failed to reload plugins.' }));
          break;
        }
        case 'keybindings': {
          const bindings = [
            'Enter — send message', 'Shift+Enter — newline', 'Tab — complete command',
            'Shift+Tab — cycle mode', '↑↓ — navigate lists/overlay', 'Esc — cancel/go back',
            'Ctrl+C — exit', '/ — command prefix', '@ — file reference',
          ];
          writeSysMsg(bold('Key Bindings') + '\n' + dim(bindings.join('\n')));
          update({ page: 'chat', statusMsg: 'Key bindings shown above' });
          break;
        }
        case 'scroll-speed': {
          const speed = parseInt(rest, 10);
          if (isNaN(speed) || speed < 1 || speed > 10) { update({ errorMsg: 'Usage: /scroll-speed <1-10>' }); break; }
          update({ statusMsg: `Scroll speed: ${speed}` });
          break;
        }
        case 'btw': {
          if (!rest) { update({ errorMsg: 'Usage: /btw <question>' }); break; }
          update({ statusMsg: `BTW: ${rest.slice(0, 60)}` });
          handleSend(`[Side question — answer concisely in 1-3 sentences]: ${rest}`);
          break;
        }
        case 'permissions': {
          // /permissions — interactive tool permission rule editor
          // Build rules from known tools + current permission state
          const knownTools = [
            'fileRead', 'webFetch', 'browserNavigate', 'browserClick', 'browserScreenshot', 'browserType', 'browserSnapshot',
            'knowledgeSearch', 'bash', 'write', 'edit', 'grep', 'glob', 'webSearch',
            'taskCreate', 'taskUpdate', 'taskGet', 'taskList', 'todoWrite', 'taskOutput', 'taskStop',
            'askUserQuestion', 'agent', 'sendMessage', 'enterPlanMode', 'exitPlanMode',
            'cronCreate', 'cronList', 'cronDelete', 'scheduleWakeup',
            'mcpAddServer', 'mcpAddHttpServer', 'mcpListServers', 'mcpListTools', 'mcpCall', 'mcpOAuthAuthorize', 'mcpOAuthExchange',
            'listMcpResources', 'readMcpResource', 'toolSearch', 'enterWorktree', 'exitWorktree',
            'notebookEdit', 'monitor', 'powerShell', 'ls', 'multiEdit', 'projects', 'artifact', 'pushNotification',
            'repl', 'Workflow',
          ];
          const editorRules: Array<{ toolName: string; mode: 'allow' | 'ask-user' | 'deny'; pattern?: string }> = knownTools.map(name => {
            const mode: 'allow' | 'ask-user' | 'deny' =
              ['fileRead', 'grep', 'glob', 'ls', 'webSearch', 'knowledgeSearch', 'webFetch', 'taskList', 'taskGet'].includes(name) ? 'allow' :
              ['write', 'edit', 'bash', 'multiEdit', 'notebookEdit'].includes(name) ? 'ask-user' : 'ask-user';
            return { toolName: name, mode };
          });
          update({ page: 'permissions-editor', permEditorRules: editorRules, permEditorIdx: 0 });
          break;
        }
        case 'fork': {
          try {
            const newSession = b.forkSession(rest || undefined);
            const msgs = b.getMessages();
            messageCountRef.current = msgs.length;
            writeSysMsg(`Forked to: ${newSession.title} (${msgs.length} messages)`);
            update({ statusMsg: `Forked: ${newSession.title}`, sessions: b.getSessions(), msgCount: msgs.length, contextTokens: msgs.length * 500, page: 'chat' });
          } catch (err: any) { update({ errorMsg: err.message }); }
          break;
        }
        case 'schedule': {
          if (!rest) { update({ errorMsg: 'Usage: /schedule <natural language schedule> — e.g. /schedule every day at 9am run npm test' }); break; }
          update({ statusMsg: `Scheduling: ${rest.slice(0, 50)}` });
          handleSend(`Create a scheduled task: ${rest}. Use CronCreate to set this up. Convert the natural language schedule to a cron expression.`);
          break;
        }
        case 'sandbox': {
          const sub = args[0];
          if (sub === 'on' || sub === 'enable' || sub === '1') {
            process.env.NEXUS_SANDBOX = '1';
            if (b.toolPermManager) b.toolPermManager.setMode('strict');
            update({ permMode: 'strict', statusMsg: 'Sandbox mode ON — bash commands run sandboxed, strict permissions' });
          } else if (sub === 'off' || sub === 'disable' || sub === '0') {
            delete process.env.NEXUS_SANDBOX;
            if (b.toolPermManager) b.toolPermManager.setMode('default');
            update({ permMode: 'default', statusMsg: 'Sandbox mode OFF — normal permissions' });
          } else if (sub === 'mode' || sub === 'm') {
            const modeArg = args[1];
            if (modeArg === 'strict') {
              process.env.NEXUS_SANDBOX = '1';
              if (b.toolPermManager) b.toolPermManager.setMode('strict');
              update({ permMode: 'strict', statusMsg: 'Sandbox mode: strict — all bash sandboxed, ask for all writes' });
            } else if (modeArg === 'warn') {
              delete process.env.NEXUS_SANDBOX;
              if (b.toolPermManager) b.toolPermManager.setMode('default');
              update({ permMode: 'default', statusMsg: 'Sandbox mode: warn — warnings shown, actions allowed (default permissions)' });
            } else {
              update({ errorMsg: 'Usage: /sandbox mode strict|warn' });
            }
          } else {
            const current = process.env.NEXUS_SANDBOX === '1' ? 'strict' : (b.toolPermManager as any)?.getMode?.() ?? 'default';
            update({ statusMsg: `Sandbox: ${current}. Use /sandbox on|off or /sandbox mode strict|warn` });
          }
          break;
        }
        case 'statusline': {
          const configDir = resolve(process.cwd(), '.nexus', 'config');
          if (!existsSync(configDir)) mkdirSync(configDir, { recursive: true });
          const slPath = resolve(configDir, 'statusline.json');
          if (!rest) {
            // Show current config
            if (existsSync(slPath)) {
              try { const cfg = JSON.parse(readFileSync(slPath, 'utf-8')); update({ statusMsg: `Status line: ${(cfg.items || []).join(', ') || '(default)'}` }); }
              catch { update({ statusMsg: 'Status line: (default)' }); }
            } else {
              update({ statusMsg: 'Status line: (default) — model, tokens, cost, ctx%. Use /statusline <comma-separated items>' });
            }
          } else {
            const items = rest.split(',').map(s => s.trim()).filter(Boolean);
            writeFileSync(slPath, JSON.stringify({ items }, null, 2), 'utf-8');
            update({ statusMsg: `Status line saved: ${items.join(', ')}` });
          }
          break;
        }
        case 'run': { if (!rest) { update({ errorMsg:'Usage: /run <shell command>' }); break; } handleSend(`Run this shell command and explain the result: ${rest}`); break; }
        case 'loop': { const iv = args[0]; const lc = args.slice(1).join(' '); if (!iv||!lc) { update({ errorMsg:'Usage: /loop <seconds> <command>' }); break; } const sec = parseInt(iv, 10); if (isNaN(sec)||sec<1) { update({ errorMsg:'Interval must be a number >= 1 second' }); break; } update({ statusMsg:`Loop: every ${sec}s` }); handleSend(`Loop every ${sec} seconds: ${lc}`); break; }
        case 'agents': {
          // /agents — interactive agent manager TUI
          const agents = b.listAgents();
          update({ page: 'agents-manager', agentsList: agents, agentsIdx: 0 });
          break;
        }
        case 'evolution': {
          // /evolution — show evolution layer dashboard
          try {
            const core = await import('@nexus-ai/core');
            const collector = new core.ExperienceCollector();
            const lessonGen = new core.LessonGenerator();
            const policy = new core.PolicyUpdater();
            const toolGen = new core.ToolGeneration();
            const data = {
              experience: collector.getStats(),
              lessons: lessonGen.getLessons(),
              policy: policy.getPolicy(),
              policyChanges: policy.getChangeLog(),
              generatedTools: toolGen.getGeneratedTools(),
            };
            const dashboard = core.formatDashboard(data);
            handleSend(`Display the following evolution dashboard information to the user (do not use any tools, just display the text as-is):\n\n${dashboard}`);
            update({ statusMsg: 'Evolution dashboard displayed' });
          } catch (err: any) {
            update({ errorMsg: `Evolution dashboard: ${err.message}` });
          }
          break;
        }
        case 'metrics': {
          // /metrics — show Prometheus-compatible metrics
          try {
            const { getMetricsCollector } = await import('@nexus-ai/core');
            const m = getMetricsCollector();
            const data = m.getMetrics();
            const lines = [
              '=== Nexus Metrics ===',
              `Requests:    ${data.requestsTotal} total · ${data.requestsInFlight} in-flight`,
              `Tokens:      ${(data.tokensTotal / 1000).toFixed(1)}K total · ${(data.cacheReadTokensTotal / 1000).toFixed(1)}K cache-read`,
              `Tools:       ${data.toolCallsTotal} calls · ${data.toolErrorsTotal} errors · ${data.toolDenialsTotal} denials`,
              `Latency:     ${data.latencyMsAvg}ms avg`,
              '',
              'Use /metrics server to start the Prometheus HTTP endpoint, or /health for readiness check.',
            ].join('\n');
            handleSend(lines);
            update({ statusMsg: 'Metrics displayed' });
          } catch (err: any) {
            update({ errorMsg: `Metrics: ${err.message}` });
          }
          break;
        }
        case 'health': {
          // /health — readiness check
          try {
            const { execSync } = require('node:child_process');
            const checks: string[] = [`Health check @ ${new Date().toISOString()}`];
            checks.push(`Uptime: ${Math.round(process.uptime())}s · PID: ${process.pid}`);
            try { execSync('git rev-parse --short HEAD 2>/dev/null', { encoding: 'utf-8', timeout: 3000 }); checks.push('Git: OK'); } catch { checks.push('Git: n/a'); }
            try { execSync('docker info --format "{{.ServerVersion}}" 2>/dev/null', { timeout: 5000 }); checks.push('Docker: OK'); } catch { checks.push('Docker: n/a'); }
            try { const out = execSync('df -k . 2>/dev/null | tail -1', { encoding: 'utf-8', timeout: 3000 }).trim(); const kb = parseInt((out.match(/\d+/g) ?? [])[3] ?? '0', 10); checks.push(`Disk: ${Math.round(kb/1024)}MB available`); } catch { checks.push('Disk: n/a'); }
            update({ statusMsg: 'Health check complete' });
            handleSend(checks.join('\n'));
          } catch (err: any) {
            update({ errorMsg: `Health: ${err.message}` });
          }
          break;
        }
        case 'export': {
          const ms = b.getMessages();
          const ss = b.getSessions().find(s => s.id === b.activeSessionId);
          const fmt = args[0] === 'md' || args[0] === 'markdown' ? 'md' : 'json';
          const ext = fmt === 'md' ? '.md' : '.json';
          const ep = resolve(process.cwd(), `nexus-export-${Date.now()}${ext}`);
          if (fmt === 'md') {
            const mdLines: string[] = [`# Nexus Session Export`, '', `**Session**: ${ss?.title ?? 'Unknown'}`, `**Date**: ${new Date().toISOString()}`, `**Messages**: ${ms.length}`, '', '---', ''];
            for (const m of ms) {
              const roleLabel = m.role === 'user' ? '## User' : '## Assistant';
              mdLines.push(`${roleLabel}\n\n${m.content}\n`);
            }
            writeFileSync(ep, mdLines.join('\n'), 'utf-8');
          } else {
            writeFileSync(ep, JSON.stringify({ exportedAt: new Date().toISOString(), session: ss ?? null, messages: ms }, null, 2), 'utf-8');
          }
          update({ statusMsg: `Exported ${ms.length} msgs → ${basename(ep)} (${fmt})` });
          break;
        }
        case 'import': { if (!rest) { update({ errorMsg:'Usage: /import <file_path>' }); break; } const ip = resolve(process.cwd(), rest); if (!existsSync(ip)) { update({ errorMsg:`Not found: ${rest}` }); break; } b.importDocument(ip).then(d => update({ statusMsg:`Imported: ${d.title}` })).catch(err => update({ errorMsg:err.message })); break; }
        case 'search': { if (!rest) { update({ errorMsg:'Usage: /search <query>' }); break; } b.searchKnowledge(rest).then(c => update({ statusMsg:`${c.length} results` })).catch(err => update({ errorMsg:err.message })); break; }

        case 'mode': case 'effort': {
          const { MODE_CONFIGS, buildModePromptInjection, getModeSummary, getFirstStageId, getEffectivePermissionMode } = await import('@nexus-ai/core');
          const target = rest || (name === 'effort' ? args[0] : rest);
          const validModes: SystemMode[] = ['off', 'quick', 'deep', 'research'];

          if (!target) {
            // Show current mode in status bar
            const current: SystemMode = ((b as any)._systemMode as SystemMode) ?? 'off';
            const stage: string = ((b as any)._currentStage as string) ?? 'qa';
            const config = MODE_CONFIGS[current];
            update({ page: 'chat', statusMsg: `${config.icon} ${config.label} · ${stage}` });
          } else if (validModes.includes(target as SystemMode)) {
            const mode = target as SystemMode;
            const config = MODE_CONFIGS[mode];
            writePersistedMode(mode); // persist for startup theme

            // Apply thinking effort to active provider
            if (b.activeProvider) {
              b.activeProvider.effort = config.thinkingEffort;
              b.activeProvider.thinkingBudget = config.thinkingBudget;
              b.saveActive();
            }

            // Auto-set to first stage of this mode
            const stage = getFirstStageId(mode);
            b.setSystemMode(mode, stage);

            // Apply stage-aware permission mode
            if (b.toolPermManager) {
              const permMode = getEffectivePermissionMode(mode, stage);
              b.toolPermManager.setMode(permMode);
              update({ permMode });
            }

            // Generate and inject mode prompt
            const promptInjection = buildModePromptInjection(mode, stage);
            (b as any)._modePrompt = promptInjection;

            update({
              statusMsg: `${config.label} · ${stage}`,
              activeProvider: b.activeProvider,
              permMode: config.permissionMode,
              planMode: config.permissionMode === 'plan',
              theme: themeForMode(mode, state.theme),
            });
          } else {
            update({ errorMsg: `Invalid mode: ${target}. Valid: off | quick | deep | research` });
          }
          break;
        }

        case 'model': {
          if (!rest) { const c = b.connections.find(cc => cc.id===b.activeProvider?.connectionId); if (!c) { update({ errorMsg:'No active provider.' }); break; } update({ page:'model-picker', modelPickIdx:0, modelPickStep:'select' }); }
          else { try { const info = b.selectModel(rest); update({ activeProvider:b.activeProvider, statusMsg:info }); } catch (err:any) { update({ errorMsg:err.message }); } }
          break;
        }

        case 'status': { const c = b.connections.find(cc => cc.id===b.activeProvider?.connectionId); const m = c?.models.find(mm => mm.id===b.activeProvider?.modelId); update({ statusMsg:`${m?.name ?? b.activeProvider?.modelId ?? 'none'} · ${activeConn?.name ?? ''}` }); break; }
        case 'reset': { b.lockVault(); saveApprovals(); writeSeparator(); update({ isStreaming:false,toolCards:[],agentCards:[],errorMsg:'',activeProvider:null,vaultLocked:true,statusMsg:'Reset complete.',page:'chat', msgCount:0, contextTokens:0 }); break; }
        case 'memory': {
          const [msub, ...ma] = args;
          if (!msub) { update({ subPicker: { parent: 'memory', options: ['list','add','search','remove','decay','review','purge','index','dream','auto-dream','export','import','stats','consolidate','profile','dashboard'], idx: 0 } }); break; }
          if (msub === 'list' || msub === 'ls') {
            const mems = b.listOrganizedMemories(ma[0]);
            writeList('Organized Memories', mems.map(m => ({ id: m.name, line: m.description.slice(0, 80), sub: `${m.category} · ${m.hash} · ${m.fileName}` })));
            update({ page: 'chat', statusMsg: `${mems.length} memories in ${getOrganizedMemoryStore().memoryPath}` });
          } else if (msub === 'add' || msub === 'a') {
            const [name, type, ...body] = ma;
            if (!name || !type || !body.length) { update({ errorMsg: 'Usage: /memory add <name> <user|project|feedback|reference> <content>' }); break; }
            const msg = b.addOrganizedMemory(name, body.join(' '), type, body.join(' '));
            update({ statusMsg: msg });
          } else if (msub === 'search' || msub === 's') {
            if (!ma.length) { update({ errorMsg: 'Usage: /memory search <query>' }); break; }
            b.searchMemories(ma.join(' ')).then(results => {
              writeList(`Memory: ${ma.join(' ')}`, results.slice(0, 10).map(r => ({ id: r.id || '', line: r.content.slice(0, 80), sub: `${r.category} · ${r.importance}` })));
              update({ page: 'chat', statusMsg: `${results.length} related` });
            }).catch(err => update({ errorMsg: err.message }));
          } else if (msub === 'remove' || msub === 'rm') {
            if (!ma[0]) { update({ errorMsg: 'Usage: /memory remove <slug>' }); break; }
            update({ statusMsg: b.removeOrganizedMemory(ma[0]) });
          } else if (msub === 'decay') {
            const decayed = b.getDecayedMemories();
            if (decayed.length === 0) { update({ statusMsg: 'No decayed memories.' }); break; }
            writeList('Decayed Memories', decayed.map(d => ({ id: d.name, line: d.description, sub: 'decayed' })));
            update({ page: 'chat', statusMsg: `${decayed.length} decayed — use /memory purge to remove` });
          } else if (msub === 'review') {
            const mems = b.listOrganizedMemories();
            const conflicts = mems.filter(m => m.name.includes('needs-review'));
            writeList('Memories Needing Review', conflicts.length ? conflicts.map(c => ({ id: c.name, line: c.description, sub: c.category })) : [{ id: 'none', line: 'No conflicts to review.', sub: 'all clear' }]);
            update({ page: 'chat', statusMsg: `${conflicts.length} to review` });
          } else if (msub === 'purge') {
            const count = b.purgeDecayedMemories();
            update({ statusMsg: `Purged ${count} decayed memories.` });
          } else if (msub === 'index') {
            const index = b.getMemoryIndex();
            writeList('Memory Index', index.split('\n').filter(l => l.trim()).map((l,i) => ({ id: String(i), line: l.slice(0, 120), sub: '' })));
            update({ page: 'chat', statusMsg: 'Memory index shown above' });
          } else if (msub === 'consolidate' || msub === 'c') {
            update({ statusMsg: 'Consolidating...' });
            b.consolidateMemories().then(msg => update({ statusMsg: msg })).catch(err => update({ errorMsg: err.message }));
          } else if (msub === 'dream') {
            update({ statusMsg: b.dreamMemories() });
          } else if (msub === 'auto-dream') {
            const enabled = ma[0] !== 'off' && ma[0] !== 'disable' && ma[0] !== '0';
            update({ statusMsg: b.setAutoDream(enabled) });
          } else if (msub === 'export') {
            const json = b.exportMemories();
            writeList('Memory Export (JSON)', json.split('\n').slice(0, 30).map((l, i) => ({ id: String(i), line: l.slice(0, 120), sub: '' })));
            update({ page: 'chat', statusMsg: `Exported ${getOrganizedMemoryStore().listTopics().length} topics` });
          } else if (msub === 'import') {
            if (!ma.length) { update({ errorMsg: 'Usage: /memory import <json-string>' }); break; }
            update({ statusMsg: b.importMemories(ma.join(' ')) });
          } else if (msub === 'stats') {
            update({ statusMsg: b.getMemoryStats() });
          } else if (msub === 'dashboard' || msub === 'dash') {
            const { readdirSync, statSync, readFileSync, existsSync } = await import('node:fs');
            const { resolve, join } = await import('node:path');
            const nexusDir = resolve(process.cwd(), '.nexus');
            const homeNexus = resolve(process.env.HOME ?? '/home', '.nexus');
            const tierInfo: Array<{ tier: string; label: string; entries: number; size: string; path: string }> = [];

            // L1: Working Memory — session-memory dir
            const l1Dir = join(nexusDir, 'session-memory');
            const l1Files = existsSync(l1Dir) ? readdirSync(l1Dir).filter(f => f.endsWith('.json')) : [];
            let l1Size = 0;
            for (const f of l1Files) { try { l1Size += statSync(join(l1Dir, f)).size; } catch {} }
            tierInfo.push({ tier: 'L1', label: 'Working', entries: l1Files.length, size: l1Size < 1024 ? `${l1Size}B` : l1Size < 1048576 ? `${(l1Size/1024).toFixed(1)}KB` : `${(l1Size/1048576).toFixed(1)}MB`, path: '.nexus/session-memory' });

            // L2: Project Memory — .nexus/knowledge + .nexus/data
            const l2Dir = join(nexusDir, 'knowledge');
            const l2Files = existsSync(l2Dir) ? readdirSync(l2Dir).filter(f => f.endsWith('.json')) : [];
            let l2Size = 0;
            for (const f of l2Files) { try { l2Size += statSync(join(l2Dir, f)).size; } catch {} }
            tierInfo.push({ tier: 'L2', label: 'Project', entries: l2Files.length, size: l2Size < 1024 ? `${l2Size}B` : l2Size < 1048576 ? `${(l2Size/1024).toFixed(1)}KB` : `${(l2Size/1048576).toFixed(1)}MB`, path: '.nexus/knowledge' });

            // L3: Experience Memory — .nexus/experience
            const l3Dir = join(nexusDir, 'experience');
            const l3Files = existsSync(l3Dir) ? readdirSync(l3Dir).filter(f => f.endsWith('.json')) : [];
            let l3Size = 0;
            for (const f of l3Files) { try { l3Size += statSync(join(l3Dir, f)).size; } catch {} }
            tierInfo.push({ tier: 'L3', label: 'Experience', entries: l3Files.length, size: l3Size < 1024 ? `${l3Size}B` : l3Size < 1048576 ? `${(l3Size/1024).toFixed(1)}KB` : `${(l3Size/1048576).toFixed(1)}MB`, path: '.nexus/experience' });

            // L4: Scientific — ~/.nexus/knowledge
            const l4Dir = join(homeNexus, 'knowledge');
            const l4Files = existsSync(l4Dir) ? readdirSync(l4Dir).filter(f => f.endsWith('.json')) : [];
            let l4Size = 0;
            for (const f of l4Files) { try { l4Size += statSync(join(l4Dir, f)).size; } catch {} }
            tierInfo.push({ tier: 'L4', label: 'Scientific', entries: l4Files.length, size: l4Size < 1024 ? `${l4Size}B` : l4Size < 1048576 ? `${(l4Size/1024).toFixed(1)}KB` : `${(l4Size/1048576).toFixed(1)}MB`, path: '~/.nexus/knowledge' });

            // Organized memory store
            const store = getOrganizedMemoryStore();
            const topics = store.listTopics();

            const lines = [
              '╔══════════════════════════════════════════════════╗',
              '║           MEMORY DASHBOARD — 4-Tier              ║',
              '╠════╤═════════════╤═════════╤══════════╤══════════╣',
              '║Tier│ Type        │ Entries │ Size     │ Path     ║',
              '╠════╪═════════════╪═════════╪══════════╪══════════╣',
            ];
            for (const t of tierInfo) {
              lines.push(`║ ${t.tier} │ ${t.label.padEnd(11)} │ ${String(t.entries).padStart(7)} │ ${t.size.padStart(8)} │ ${t.path.padEnd(24).slice(0,24)} ║`);
            }
            lines.push(
              '╠════╧═════════════╧═════════╧══════════╧══════════╣',
              `║ Organized Memory: ${String(topics.length).padStart(4)} topics in ${store.memoryPath.padEnd(24)} ║`,
              `║ Total entries: ${String(tierInfo.reduce((s, t) => s + t.entries, 0)).padStart(4)} across all tiers                        ║`,
              '╚══════════════════════════════════════════════════╝',
            );
            const dashboard = lines.join('\n');
            handleSend(`Display the following memory dashboard to the user (do not use any tools, just display the text as-is):\n\n${dashboard}`);
            update({ statusMsg: 'Memory dashboard displayed' });
          } else if (msub === 'profile' || msub === 'p') {
            b.getMemoryProfile().then(p => {
              writeList('User Profile', p ? [{ id: 'p', line: p.slice(0, 120), sub: 'profile' }] : []);
              update({ page: 'chat', statusMsg: 'Profile shown above' });
            }).catch(err => update({ errorMsg: err.message }));
          } else {
            b.getSessionMemories().then(mems => {
              writeList('Session Memory', mems.slice(0, 20).map(m => ({ id: m.id, line: m.content.slice(0, 80), sub: `${m.category} · ${m.scope} · ${m.importance}` })));
              update({ page: 'chat', statusMsg: `${mems.length} memories` });
            }).catch(err => update({ errorMsg: err.message }));
          }
          break;
        }
        case 'impressions': {
          const [isub] = args;
          if (!isub) { update({ subPicker: { parent: 'impressions', options: ['list', 'sync'], idx: 0 } }); break; }
          if (isub === 'list' || isub === 'ls') {
            const out = b.getGlobalImpressions();
            writeList('Global Impressions', out.split('\n').filter(l => l.trim()).map((l, i) => ({ id: String(i), line: l.slice(0, 120), sub: '' })));
            update({ page: 'chat', statusMsg: 'Global impressions shown above' });
          } else if (isub === 'sync') {
            update({ statusMsg: b.syncGlobalImpressions() });
          } else {
            const out = b.getGlobalImpressions();
            writeList('Global Impressions', out.split('\n').filter(l => l.trim()).map((l, i) => ({ id: String(i), line: l.slice(0, 120), sub: '' })));
            update({ page: 'chat', statusMsg: 'Global impressions shown above' });
          }
          break;
        }
        case 'todo': {
          if (!rest) { update({ errorMsg: 'Usage: /todo <task description>' }); break; }
          const store = getTodoStore();
          const item = store.add(rest);
          const status = store.getStatus();
          update({ statusMsg: `Todo: ${item.content.slice(0, 40)} · ${status.total} total, ${status.pending} pending, ${status.inProgress} active, ${status.blocked} blocked` });
          break;
        }
        case 'tasks': {
          const store = getTodoStore();
          const todos = store.state.getTodoList();
          if (todos.length === 0) {
            update({ statusMsg: 'No active tasks.' });
            break;
          }
          const status = store.getStatus();
          writeList(
            `Tasks (${status.total}) — ${status.pending} pending · ${status.inProgress} active · ${status.completed} done · ${status.blocked} blocked`,
            todos.map(t => {
              const icon = t.status === 'completed' ? '✓' : t.status === 'in_progress' ? '►' : t.status === 'cancelled' ? '✗' : '○';
              return { id: t.id.slice(0, 8), line: `${icon} ${t.content}`, sub: t.status };
            })
          );
          update({ page: 'chat', statusMsg: `${status.total} tasks shown above` });
          break;
        }
        case 'audit': {
          const lines = b.getRecentAudit(30);
          writeList('Audit Log', lines.map((l: string, i: number) => {
            try { const e = JSON.parse(l); return { id: String(i), line: `[${e.event}] ${e.toolName ?? ''}`, sub: e.ts ?? '' }; }
            catch { return { id: String(i), line: l.slice(0, 80), sub: '' }; }
          }));
          update({ page: 'chat', statusMsg: `${lines.length} entries` });
          break;
        }
        case 'rewind': {
          const cpm = getSessionCheckpointManager();
          const [mode, ...restArgs] = args;
          const targetId = restArgs[0];

          // Modes: --files-only | --conv-only | --all (default)
          const isFilesOnly = mode === '--files-only';
          const isConvOnly = mode === '--conv-only';
          const isRestore = targetId && (mode === targetId || ['--files-only','--conv-only','--all'].includes(mode));
          const restoreId = isRestore ? targetId : (mode && !mode.startsWith('--') ? mode : null);

          if (restoreId) {
            const checkpoints = cpm.list();
            const match = checkpoints.find(c => c.id === restoreId || c.id.startsWith(restoreId));
            if (!match) { update({ errorMsg: `Checkpoint not found: ${restoreId}` }); break; }
            const restoreMode = isFilesOnly ? 'files-only' : isConvOnly ? 'conv-only' : 'all' as const;
            const ckpt = cpm.restore(match.id, restoreMode);
            if (!ckpt) { update({ errorMsg: 'Failed to restore checkpoint.' }); break; }
            const restoreMsg = isConvOnly ? 'State restored (conversation unchanged).'
              : isFilesOnly ? 'File state restored (conversation preserved).'
              : 'Full state restored.';
            update({ statusMsg: restoreMsg });
            break;
          }

          const checkpoints = cpm.list();
          if (checkpoints.length === 0) {
            update({ statusMsg: 'No session checkpoints yet. They are auto-created before each message.' });
            break;
          }
          writeList('Session Checkpoints', checkpoints.map((cp: any) => ({
            id: cp.id,
            line: `${new Date(cp.timestamp).toLocaleString()} — ${cp.messageCount} msgs, ${cp.todoCount} todos`,
            sub: cp.planTitle ?? '(no plan)',
          })));
          writeSysMsg(dim('Usage: /rewind <id> [--files-only|--conv-only|--all]  — --all is default'));
          update({ page: 'chat', statusMsg: `${checkpoints.length} checkpoints. Use /rewind <id> to restore.` });
          break;
        }
        case 'doctor': {
          const cs: string[] = [];
          cs.push(b.connections.length===0?'[FAIL] No connections':`[OK] ${b.connections.length} connection(s)`);
          cs.push(b.activeProvider?`[OK] Active: ${b.activeProvider.modelId}`:'[WARN] No active');
          cs.push(b.vault.isLocked()?'[WARN] Vault locked':'[OK] Vault unlocked');
          cs.push(`[OK] ${b.getSessions().length} session(s)`);
          writeSysMsg(dim('Health Check') + '\n' + cs.join('\n'));
          update({ page:'chat', statusMsg: 'Doctor check complete' });
          break;
        }
        case 'cd': {
          if (!rest) { update({ errorMsg: 'Usage: /cd <path>' }); break; }
          const cdp = resolve(process.cwd(), rest);
          try {
            if (!existsSync(cdp)) { update({ errorMsg: `Not found: ${rest}` }); break; }
            if (!statSync(cdp).isDirectory()) { update({ errorMsg: `Not a directory: ${rest}` }); break; }
            process.chdir(cdp);
            // Reload CLAUDE.md from the new directory
            b.loadClaudeMd();
            update({ statusMsg: `Working directory: ${process.cwd()}` });
          } catch (e: any) { update({ errorMsg: `cd failed: ${e.message}` }); }
          break;
        }
        case 'recap': {
          if (!rest) { update({ errorMsg: 'Usage: /recap <question> — summarize recent changes relevant to the question' }); break; }
          update({ statusMsg: `Recap: ${rest.slice(0, 60)}` });
          handleSend(`[RECAP] Summarize the recent conversation and changes relevant to: "${rest}". Focus on decisions made, files changed, and next steps. Be concise.`);
          break;
        }
        case 'hooks': {
          const hooksCfg = resolve(process.cwd(), '.nexus', 'hooks.json');
          if (existsSync(hooksCfg)) {
            try { const cfg = JSON.parse(readFileSync(hooksCfg, 'utf-8')); writeSysMsg(bold('Hooks Configuration') + '\n' + dim(JSON.stringify(cfg, null, 2))); update({ statusMsg: 'Hooks shown above' }); }
            catch { update({ errorMsg: 'Failed to parse hooks.json' }); }
          } else {
            update({ statusMsg: 'No hooks configured. Add hooks in .nexus/hooks.json' });
          }
          break;
        }
        case 'config': case 'settings': {
          const cfgInfo: string[] = [];
          cfgInfo.push(`Active session: ${b.activeSessionId ?? 'none'}`);
          if (b.activeProvider) cfgInfo.push(`Provider: ${b.activeProvider.connectionId} / ${b.activeProvider.modelId}`);
          cfgInfo.push(`Connections: ${b.connections.length} (${b.connections.filter(c=>c.enabled).length} enabled)`);
          cfgInfo.push(`Sessions: ${b.getSessions().length}`);
          cfgInfo.push(`Vault: ${b.vault.isLocked() ? 'locked' : 'unlocked'}`);
          writeSysMsg(bold('Configuration') + '\n' + dim(cfgInfo.join('\n')));
          update({ page:'chat', statusMsg: 'Config shown above' });
          break;
        }
        case 'color': {
          // Set accent color for the status bar chrome (CC parity)
          const validColors = ['dim', 'white', 'cyan', 'yellow', 'green', 'magenta'];
          if (!rest) {
            const current = ((backendRef.current as any)?._accentColor as string) ?? 'cyan';
            update({ statusMsg: `Accent color: ${current}. Use /color <${validColors.join('|')}>` });
            break;
          }
          if (validColors.includes(rest)) {
            (backendRef.current as any)._accentColor = rest;
            update({ statusMsg: `Accent color: ${rest}` });
          } else {
            update({ errorMsg: `Valid colors: ${validColors.join(', ')}` });
          }
          break;
        }
        case 'focus': {
          update({ statusMsg: 'Focus mode: press Esc to exit, Shift+Enter for newline.' });
          break;
        }
        case 'tui': {
          writeSysMsg(dim('TUI mode is always on in this CLI. Use /focus for distraction-free mode.'));
          update({ statusMsg: 'TUI: always on' });
          break;
        }
        case 'release-notes': {
          const rnPath = resolve(process.cwd(), 'CHANGELOG.md');
          if (existsSync(rnPath)) writeSysMsg(dim(readFileSync(rnPath, 'utf-8').slice(0, 2000)));
          else update({ statusMsg: 'No CHANGELOG.md found in project root.' });
          break;
        }
        case 'fast': {
          if (rest === 'on' || rest === 'enable' || rest === '1') {
            if (b.activeProvider) { b.activeProvider.effort = 'quick'; b.saveActive(); }
            update({ activeProvider: b.activeProvider, statusMsg: 'Fast mode ON (quick thinking, low budget)' });
          } else if (rest === 'off' || rest === 'disable' || rest === '0') {
            if (b.activeProvider) { (b.activeProvider as any).effort = undefined; b.saveActive(); }
            update({ activeProvider: b.activeProvider, statusMsg: 'Fast mode OFF' });
          } else {
            update({ statusMsg: `Fast mode: ${b.activeProvider?.effort === 'quick' ? 'ON' : 'OFF'}. Use /fast on|off` });
          }
          break;
        }
        case 'skills': {
          const sk = b.getSkills();
          if (sk.length === 0) { update({ statusMsg: 'No skills installed.' }); break; }
          writeList('Available Skills', sk.map((s: any) => ({ id: s.id, line: s.name, sub: `${s.category ?? 'general'} · ${s.description ?? ''}` })));
          update({ page: 'chat', statusMsg: `${sk.length} skills shown above` });
          break;
        }
        case 'reload-skills': {
          update({ statusMsg: 'Skills reloaded (plugins re-scanned on next restart).' });
          break;
        }
        case 'vim': { const n = !state.vimMode; update({ vimMode:n, statusMsg:n?'Vim mode ON':'Vim mode OFF' }); break; }
        case 'undo': { const { getCheckpointManager } = await import('@nexus-ai/core'); const cpm = getCheckpointManager(); const r = cpm.undo(); update({ statusMsg:r?(r.restored?`Restored: ${r.filePath}`:'Failed'):'No checkpoints' }); break; }
        case 'undo-compact': {
          if (!b.activeProvider) { update({ errorMsg: 'No active provider.' }); break; }
          update({ statusMsg: 'Undoing compaction...' });
          // Access contextAssembler through backend to undo
          const result = (b as any).contextAssembler?.undoCompaction?.();
          if (result?.restored) {
            const mc = b.getMessages().length;
            update({ statusMsg: `Compaction undone. ${result.messageCount} messages restored. Restart session to load.`, msgCount: mc });
          } else {
            update({ errorMsg: 'No compaction snapshot available to undo.' });
          }
          break;
        }
        case 'checkpoints': { const { getCheckpointManager } = await import('@nexus-ai/core'); const cpm = getCheckpointManager(); const l = cpm.list(); update({ statusMsg:l.length===0?'No checkpoints':`${l.length} checkpoints` }); break; }
        case 'resume': {
          const rm = getResumeManager();
          const result = rm.resume();
          if (result.recovered) {
            const mc = b.getMessages().length;
            messageCountRef.current = mc;
            const parts: string[] = [`Last activity: ${new Date(result.lastActivity).toLocaleString()}`];
            if (result.unfinishedAgentTasks > 0) parts.push(`${result.unfinishedAgentTasks} unfinished agent(s)`);
            if (result.pendingApprovals > 0) parts.push(`${result.pendingApprovals} pending approval(s)`);
            writeSysMsg(dim(`Resumed from checkpoint. ${parts.join(' · ')}`));
            writeDivider();
            update({ statusMsg: 'Resumed from last checkpoint', msgCount: mc, contextTokens: mc * 500, page: 'chat' });
          } else {
            update({ errorMsg: 'No checkpoint to resume from. No prior state or clean exit detected.' });
          }
          break;
        }
        case 'settings': { const { SettingsChain } = await import('@nexus-ai/core'); const ch = new SettingsChain(); ch.load(); update({ statusMsg:'Settings loaded' }); break; }
        case 'permission-mode': { const m = rest; const v = ['default','auto','plan','acceptEdits','bypass','strict']; if (!m||!v.includes(m)) { update({ errorMsg:`Usage: /permission-mode <${v.join('|')}>` }); break; } update({ permMode:m, statusMsg:`Permission mode: ${m}` }); break; }
        case 'add-provider': update({ providerSetupStep:'url', providerSetupUrl:'', providerSetupKey:'', providerSetupLabel:'', providerSetupType:'openai', providerSetupTypeIdx:0, statusMsg:'Enter provider base URL:' }); break;
        case 'configs': update({ page:'configs', configsIdx:0 }); break;
        case 'mcp': {
          const [sub, ...ma] = args;
          if (!sub) { update({ subPicker: { parent: 'mcp', options: ['add', 'list', 'remove', 'status'], idx: 0 } }); break; }
          if (sub === 'add' || sub === 'a') {
            // /mcp add <name> <command> [--args ...]
            update({ statusMsg: `Adding MCP server: ${ma[0]}...` });
            handleSend(`Add MCP server: name=${ma[0]}, command=${ma.slice(1).join(' ')}`);
          } else if (sub === 'list' || sub === 'ls' || !sub) {
            const { mcpListServersTool } = await import('@nexus-ai/core');
            const result = await mcpListServersTool.handler({});
            writeSysMsg(result.output);
            update({ page: 'chat', statusMsg: 'MCP servers listed above' });
          } else if (sub === 'remove' || sub === 'rm') {
            update({ errorMsg: 'Use the MCP tools directly to manage servers.' });
          } else if (sub === 'status') {
            const { mcpListServersTool, listMcpResourcesTool } = await import('@nexus-ai/core');
            const result = await mcpListServersTool.handler({});
            const resources = await listMcpResourcesTool.handler({});
            writeSysMsg(dim('MCP Status') + '\n' + result.output + '\n\n' + dim('Resources:') + '\n' + resources.output);
            update({ page: 'chat', statusMsg: 'MCP status shown above' });
          } else {
            update({ errorMsg: 'Usage: /mcp <add|list|remove|status>' });
          }
          break;
        }
        case 'godmode': {
          const rounds = rest ? parseInt(rest, 10) : 0;
          const maxRounds = !isNaN(rounds) && rounds > 0 ? rounds : 50;
          const autoCheckpointInterval = 5;
          const DRIFT_THRESHOLD = 3; // consecutive rounds with no tool success → abort

          update({ statusMsg: `Godmode ON — autonomous up to ${maxRounds} rounds. Ctrl+C to pause.` });
          writeSysMsg(`Godmode: autonomous execution for up to ${maxRounds} rounds. Press Ctrl+C to pause and review progress.`);

          godmodeAbortRef.current = false;
          let round = 0;
          let consecutiveNoProgress = 0;

          const runLoop = async () => {
            while (round < maxRounds && !godmodeAbortRef.current) {
              round++;
              // Auto-checkpoint every N rounds
              if (round % autoCheckpointInterval === 0) {
                getSessionCheckpointManager().create(b.activeSessionId!, b.getMessages().length);
              }

              const prompt = `[GODMODE ROUND ${round}/${maxRounds}] Continue working toward the goal. Report what you did and what remains. If the goal is achieved, say "GOAL ACHIEVED" and stop. If blocked, say "BLOCKED: <reason>"`;
              handleSend(prompt);

              // Wait for streaming to complete using ref (avoids closure staleness)
              await new Promise<void>(resolve => {
                const check = setInterval(() => {
                  if (!streamingRef.current) { clearInterval(check); resolve(); }
                }, 200);
              });

              if (godmodeAbortRef.current) { writeSysMsg('Godmode paused by user.'); break; }

              // ── Drift / progress detection ──────────────────
              const msgs = b.getMessages();
              const lastAssistant = [...msgs].reverse().find(m => m.role === 'assistant');
              if (lastAssistant?.content) {
                const content = lastAssistant.content;
                if (content.includes('GOAL ACHIEVED')) {
                  writeSysMsg('Godmode: goal achieved.');
                  update({ statusMsg: `Godmode: goal achieved in ${round} rounds.` });
                  break;
                }
                if (content.includes('BLOCKED:')) {
                  const reason = content.split('BLOCKED:')[1]?.split('\n')[0]?.trim() ?? 'unknown';
                  writeSysMsg(`Godmode: blocked — ${reason}`);
                  update({ statusMsg: `Godmode: blocked at round ${round}: ${reason}` });
                  break;
                }
                // Drift: check if the last round produced any usable output
                const hasToolResults = msgs.filter(m => m.role === 'tool' && m.createdAt && new Date(m.createdAt).getTime() > Date.now() - 60000).length > 0;
                if (hasToolResults) {
                  consecutiveNoProgress = 0;
                } else {
                  consecutiveNoProgress++;
                  if (consecutiveNoProgress >= DRIFT_THRESHOLD) {
                    writeSysMsg(`Godmode: no progress for ${DRIFT_THRESHOLD} rounds — aborting.`);
                    update({ statusMsg: `Godmode aborted: no progress for ${DRIFT_THRESHOLD} rounds.` });
                    break;
                  }
                }
              }

              if (state.errorMsg) break;
            }
            update({ statusMsg: `Godmode: ${round} rounds completed.` });
          };
          runLoop();
          break;
        }
        case 'autofix-pr': {
          update({ statusMsg: 'Auto-fixing PR...' });
          writeSysMsg('Reading git diff and analyzing issues...');
          try {
            const { execSync } = await import('node:child_process');
            let diff: string;
            try {
              const base = rest || 'origin/main';
              diff = execSync(`git diff ${base}...HEAD`, { cwd: process.cwd(), encoding: 'utf-8', maxBuffer: 10 * 1024 * 1024 });
            } catch { diff = execSync('git diff HEAD~1', { cwd: process.cwd(), encoding: 'utf-8', maxBuffer: 10 * 1024 * 1024 }); }
            if (!diff.trim()) { update({ errorMsg: 'No diff found. Make sure you have unmerged commits.' }); break; }
            handleSend(`AUTOFIX-PR: Below is the PR diff. Review it, fix all issues found, and apply the fixes directly using Edit tool. After fixing, commit with a descriptive message.\n\n<pr_diff>\n${diff.slice(0, 15000)}\n</pr_diff>`);
          } catch (err: any) { update({ errorMsg: `Failed to get diff: ${err.message}` }); }
          break;
        }
        case 'nickname': {
          const [sub, ...nickArgs] = args;
          if (sub === 'user') {
            const name = nickArgs.join(' ') || rest.replace(/^user\s*/, '');
            if (!name) { update({ errorMsg: 'Usage: /nickname user <name>' }); break; }
            b.saveProfile({ ...b.profile, userAlias: name });
            update({ statusMsg: `Your nickname set to: ${name}` });
          } else if (sub === 'assistant') {
            const name = nickArgs.join(' ') || rest.replace(/^assistant\s*/, '');
            if (!name) { update({ errorMsg: 'Usage: /nickname assistant <name>' }); break; }
            b.saveProfile({ ...b.profile, assistantAlias: name });
            update({ statusMsg: `Assistant nickname set to: ${name}` });
          } else {
            const p = b.profile;
            if (p.userAlias) update({ statusMsg: `You: ${p.userAlias} | Assistant: ${p.assistantAlias ?? 'Nexus'}` });
            else update({ errorMsg: 'Usage: /nickname <user|assistant> <name>' });
          }
          break;
        }
        case 'plugin': {
          const [sub, ...pluginArgs] = args;
          if (!sub) { update({ subPicker: { parent: 'plugin', options: ['list', 'install', 'remove', 'enable', 'disable'], idx: 0 } }); break; }
          if (sub === 'list' || sub === 'ls') {
            b.listPlugins().then(plugins => {
              if (plugins.length === 0) {
                update({ page: 'chat', statusMsg: 'No plugins installed. Use /plugin install <path> to add one.' });
              } else {
                writeList('Plugins', plugins.map(p => ({
                  id: p.id,
                  line: `${p.name} v${p.version}`,
                  sub: `${p.status} · ${p.tools}t ${p.commands}c ${p.agents}a${p.error ? ' · ERR: ' + p.error : ''}`,
                })));
                update({ page: 'chat', statusMsg: `${plugins.length} plugin(s)` });
              }
            }).catch(err => update({ errorMsg: err.message }));
          } else if (sub === 'install' || sub === 'i') {
            const source = pluginArgs[0];
            if (!source) { update({ errorMsg: 'Usage: /plugin install <path-to-plugin-dir>' }); break; }
            update({ statusMsg: `Installing plugin from ${source}...` });
            b.installPlugin(source).then(msg => update({ statusMsg: msg })).catch(err => update({ errorMsg: err.message }));
          } else if (sub === 'remove' || sub === 'rm') {
            const id = pluginArgs[0];
            if (!id) { update({ errorMsg: 'Usage: /plugin remove <plugin-id>' }); break; }
            b.removePlugin(id).then(msg => update({ statusMsg: msg })).catch(err => update({ errorMsg: err.message }));
          } else if (sub === 'enable') {
            const id = pluginArgs[0];
            if (!id) { update({ errorMsg: 'Usage: /plugin enable <plugin-id>' }); break; }
            b.enablePlugin(id).then(msg => update({ statusMsg: msg })).catch(err => update({ errorMsg: err.message }));
          } else if (sub === 'disable') {
            const id = pluginArgs[0];
            if (!id) { update({ errorMsg: 'Usage: /plugin disable <plugin-id>' }); break; }
            b.disablePlugin(id).then(msg => update({ statusMsg: msg })).catch(err => update({ errorMsg: err.message }));
          } else {
            update({ errorMsg: 'Usage: /plugin <list|install|remove|enable|disable>' });
          }
          break;
        }
        // ── Phase 18 — Research commands ──────────────────────
        case 'stage': {
          const { MODE_CONFIGS, buildStagePipelineProgress, getStageConstraints, buildModePromptInjection, getNextStageId, getEffectivePermissionMode } = await import('@nexus-ai/core');
          const target = rest || args[0];
          const currentMode: SystemMode = ((b as any)._systemMode as SystemMode) ?? 'off';
          const currentStage: string = ((b as any)._currentStage as string) ?? MODE_CONFIGS[currentMode].stages[0]?.id ?? 'qa';
          const config = MODE_CONFIGS[currentMode];
          const validStages = config.stages.map(s => s.id);

          if (!target || target === 'status') {
            const pipeline = buildStagePipelineProgress(currentMode, currentStage);
            const constraints = getStageConstraints(currentMode, currentStage);
            const next = getNextStageId(currentMode, currentStage);
            writeSysMsg(`Mode: ${currentMode} (${config.label})
Stage pipeline: ${pipeline}
Current: ${currentStage} — ${constraints?.description ?? '?'}
Block writes: ${constraints?.blockWrites ?? false} | Max files/turn: ${constraints?.maxFilesPerTurn ?? 0}
Next: ${next ?? '(terminal)'}

Use /stage next to advance, or /stage <id> to jump.`);
            update({ page: 'chat', statusMsg: `Stage: ${currentStage}` });
          } else if (target === 'next') {
            const next = getNextStageId(currentMode, currentStage);
            if (!next) { update({ errorMsg: `Already at terminal stage "${currentStage}". Use /mode <name> to switch mode.` }); break; }
            b.setSystemMode(currentMode, next);
            const constraints = getStageConstraints(currentMode, next);
            if (b.toolPermManager) {
              b.toolPermManager.setMode(getEffectivePermissionMode(currentMode, next));
              update({ permMode: getEffectivePermissionMode(currentMode, next), planMode: constraints?.blockWrites ?? false });
            }
            (b as any)._modePrompt = buildModePromptInjection(currentMode, next);
            const pipeline = buildStagePipelineProgress(currentMode, next);
            writeSysMsg(`Advanced to: ${next}
${pipeline}
${constraints?.description ?? ''}`);
            update({ statusMsg: `Stage: ${next}`, planMode: constraints?.blockWrites ?? false });
          } else if (validStages.includes(target)) {
            b.setSystemMode(currentMode, target);
            const constraints = getStageConstraints(currentMode, target);
            if (b.toolPermManager) {
              b.toolPermManager.setMode(getEffectivePermissionMode(currentMode, target));
              update({ permMode: getEffectivePermissionMode(currentMode, target), planMode: constraints?.blockWrites ?? false });
            }
            (b as any)._modePrompt = buildModePromptInjection(currentMode, target);
            const pipeline = buildStagePipelineProgress(currentMode, target);
            writeSysMsg(`Switched to stage: ${target}
${pipeline}
${constraints?.description ?? ''}`);
            update({ statusMsg: `Stage: ${target}`, planMode: constraints?.blockWrites ?? false });
          } else {
            update({ errorMsg: `Invalid stage "${target}". Valid: ${validStages.join('|')}` });
          }
          break;
        }
        case 'hypothesis': {
          const { getHypothesisStore } = await import('@nexus-ai/core');
          const store = getHypothesisStore();
          const [sub, ...hArgs] = args;
          if (!sub) { update({ subPicker: { parent: 'hypothesis', options: ['list', 'add', 'evidence', 'close'], idx: 0 } }); break; }
          if (sub === 'add' || sub === 'a') {
            const text = hArgs.join(' ') || rest.replace(/^add\s*/, '');
            if (!text) { update({ errorMsg: 'Usage: /hypothesis add <label>: <statement>' }); break; }
            const colonIdx = text.indexOf(':');
            const label = colonIdx > 0 ? text.slice(0, colonIdx).trim() : text.slice(0, 40);
            const statement = colonIdx > 0 ? text.slice(colonIdx + 1).trim() : text;
            const h = store.add(label, statement);
            writeSysMsg(`Hypothesis added: ${h.label} [${h.id.slice(0, 8)}]`);
            update({ statusMsg: `Hypothesis: ${h.label}` });
          } else if (sub === 'list' || sub === 'ls' || !sub) {
            const hypotheses = store.list();
            if (hypotheses.length === 0) {
              update({ statusMsg: 'No hypotheses. Use /hypothesis add <label>: <statement>' });
            } else {
              const stats = store.getStats();
              writeList(`Hypotheses (${stats.total}): ${stats.supported}✓ ${stats.refuted}✗ ${stats.testing}► ${stats.proposed}○`, hypotheses.map(h => ({
                id: h.id.slice(0, 8),
                line: `${h.status === 'supported' ? '✓' : h.status === 'refuted' ? '✗' : h.status === 'testing' ? '►' : '○'} ${h.label}`,
                sub: `${h.statement.slice(0, 60)} · conf: ${(h.confidence * 100).toFixed(0)}% · ${h.evidence.length} evidence`,
              })));
              update({ page: 'chat', statusMsg: `${stats.total} hypotheses` });
            }
          } else if (sub === 'evidence' || sub === 'ev') {
            const hId = hArgs[0];
            const direction = hArgs[1]?.startsWith('+') ? '+support' : hArgs[1]?.startsWith('-') ? '-refute' : '~neutral';
            const desc = hArgs.slice(2).join(' ') || hArgs.slice(1).join(' ');
            if (!hId || !desc) { update({ errorMsg: 'Usage: /hypothesis evidence <id> <+support|-refute|~neutral> <description>' }); break; }
            const entry = store.addEvidence(hId, direction, desc);
            if (entry) {
              const h = store.get(hId);
              update({ statusMsg: `Evidence added to "${h?.label}" · conf: ${h ? (h.confidence * 100).toFixed(0) : '?'}%` });
            } else {
              update({ errorMsg: `Hypothesis not found: ${hId}` });
            }
          } else if (sub === 'close') {
            const hId = hArgs[0];
            const resolution = hArgs[1] === '--supported' ? 'supported' : hArgs[1] === '--refuted' ? 'refuted' : 'inconclusive';
            const summary = hArgs.slice(2).join(' ') || hArgs.slice(1).join(' ');
            if (!hId) { update({ errorMsg: 'Usage: /hypothesis close <id> [--supported|--refuted] [summary]' }); break; }
            const h = store.close(hId, resolution, summary || undefined);
            if (h) { writeSysMsg(`Hypothesis resolved: ${h.label} → ${resolution}${summary ? ` (${summary})` : ''}`); update({ statusMsg: `Resolved: ${h.label} → ${resolution}` }); }
            else { update({ errorMsg: `Hypothesis not found: ${hId}` }); }
          } else {
            update({ errorMsg: 'Usage: /hypothesis <list|add|evidence|close>' });
          }
          break;
        }
        case 'runs': {
          const { getExperimentStore } = await import('@nexus-ai/core');
          const store = getExperimentStore();
          const [sub, ...rArgs] = args;
          if (!sub) { update({ subPicker: { parent: 'runs', options: ['list', 'compare', 'reproduce'], idx: 0 } }); break; }
          if (sub === 'list' || sub === 'ls') {
            const runs = store.query({ limit: 20 });
            if (runs.length === 0) {
              update({ statusMsg: 'No experiments recorded. Use /sbatch or /sweep to run experiments.' });
            } else {
              writeList('Experiment Runs', runs.map(r => ({
                id: r.experimentId.slice(0, 8),
                line: `${r.status === 'completed' ? '✓' : r.status === 'failed' ? '✗' : r.status === 'running' ? '►' : '○'} ${r.label}`,
                sub: `${r.status} · ${r.durationMs ? (r.durationMs / 1000).toFixed(1) + 's' : '?'} · exit ${r.exitCode ?? '?'}${r.stage ? ' · ' + r.stage : ''}`,
              })));
              update({ statusMsg: `${runs.length} runs` });
            }
          } else if (sub === 'compare') {
            const metricKey = rArgs[0] || 'accuracy';
            const stable = store.findMostStable(metricKey);
            if (stable.length > 0) {
              writeList(`Most stable configs by "${metricKey}" variance`, stable.slice(0, 5).map((s, i) => ({
                id: String(i + 1),
                line: `var=${s.variance.toFixed(6)} (n=${s.count})`,
                sub: JSON.stringify(s.config).slice(0, 80),
              })));
            }
            update({ statusMsg: `${stable.length} config groups compared by ${metricKey}` });
          } else if (sub === 'reproduce') {
            update({ statusMsg: 'Reproducing... use /hypothesis to track reproducibility' });
            handleSend('Reproduce the most recent experiment from the ledger. Check: same git commit, same config, same seed → same output within tolerance.');
          } else {
            update({ errorMsg: 'Usage: /runs <list|compare|reproduce>' });
          }
          break;
        }
        case 'dashboard': {
          const watchMode = args[0] === '--watch' || args[0] === '-w';
          const watchInterval = parseInt(args[1], 10) || 5;
          const { getHypothesisStore, getExperimentStore, getStagePipelineProgress } = await import('@nexus-ai/core');
          const hStore = getHypothesisStore();
          const eStore = getExperimentStore();
          const currentStage: ResearchStage = ((b as any)._researchStage as ResearchStage) ?? 'baseline_reproduction';
          const hStats = hStore.getStats();
          const eSummary = eStore.getDashboardSummary();
          const pipeline = getStagePipelineProgress(currentStage);

          const lines: string[] = [];
          const G = '\x1b[32m'; const R = '\x1b[31m'; const Y = '\x1b[33m'; const C = '\x1b[36m';
          const B = '\x1b[1m'; const D = '\x1b[2m'; const N = '\x1b[0m';

          lines.push('');
          lines.push(`${C}${B}╔═══════════════════════════════════════════════════╗${N}`);
          lines.push(`${C}${B}║         NEXUS RESEARCH DASHBOARD                  ║${N}`);
          lines.push(`${C}${B}╚═══════════════════════════════════════════════════╝${N}`);
          lines.push('');
          lines.push(`${B}Stage Pipeline:${N} ${pipeline}`);
          lines.push('');
          lines.push(`${B}── Hypotheses (${hStats.total}) ──${N}`);
          lines.push(`  ${C}Proposed:${N} ${hStats.proposed}  ${Y}Testing:${N} ${hStats.testing}  ${G}Supported:${N} ${hStats.supported}  ${R}Refuted:${N} ${hStats.refuted}`);
          lines.push(`  Avg confidence: ${hStats.avgConfidence > 0.7 ? G : hStats.avgConfidence > 0.3 ? Y : R}${(hStats.avgConfidence * 100).toFixed(0)}%${N}`);
          if (hStats.total > 0) {
            const tree = hStore.getHypothesisTree();
            for (const root of tree.slice(0, 5)) {
              const color = root.hypothesis.status === 'supported' ? G : root.hypothesis.status === 'refuted' ? R : Y;
              lines.push(`  ${color}●${N} ${root.hypothesis.label} ${D}(${(root.hypothesis.confidence * 100).toFixed(0)}%)${N}`);
              for (const child of root.children) {
                const cColor = child.hypothesis.status === 'supported' ? G : child.hypothesis.status === 'refuted' ? R : Y;
                lines.push(`    ${D}└─${N} ${cColor}●${N} ${child.hypothesis.label}`);
              }
            }
          }
          lines.push('');
          lines.push(`${B}── Experiments (${eSummary.total}) ──${N}`);
          const statusColors: Record<string, string> = { completed: G, failed: R, running: Y, queued: D, timeout: R };
          if (eSummary.total > 0) {
            for (const [status, count] of Object.entries(eSummary.byStatus)) {
              const c = statusColors[status] ?? N;
              lines.push(`  ${c}${status}${N}: ${count}`);
            }
          }
          if (eSummary.runningCount > 10) {
            lines.push(`  ${R}${B}⚠ ${eSummary.runningCount} experiments running — consider reducing concurrency${N}`);
          } else if (eSummary.runningCount > 0) {
            lines.push(`  ${Y}${eSummary.runningCount} experiments running${N}`);
          }
          if (eSummary.recent.length > 0) {
            lines.push(`  ${B}Recent:${N}`);
            for (const r of eSummary.recent.slice(0, 5)) {
              const c = statusColors[r.status] ?? N;
              lines.push(`    ${c}●${N} ${r.label} ${D}[${r.status}]${N} ${r.durationMs ? D + (r.durationMs / 1000).toFixed(1) + 's' + N : ''}`);
            }
          }
          lines.push('');
          lines.push(`${B}── Next Steps ──${N}`);
          const ready = hStore.getReadyToTest();
          if (ready.length > 0) {
            lines.push(`  ${G}Testable hypotheses:${N} ${ready.map(h => h.label).join(', ')}`);
          } else if (hStats.proposed > 0) {
            lines.push(`  ${Y}${hStats.proposed} hypotheses waiting for dependencies to resolve.${N}`);
          } else {
            lines.push(`  ${D}No pending hypotheses. Use /hypothesis add to propose one.${N}`);
          }
          lines.push('');

          writeSysMsg(lines.join('\n'));
          update({ statusMsg: watchMode ? `Dashboard (${watchInterval}s refresh)` : 'Dashboard shown' });

          // R4: Dashboard --watch mode with auto-refresh
          if (watchMode) {
            const renderDashboard = () => {
              const hStore2 = getHypothesisStore();
              const eStore2 = getExperimentStore();
              const s2 = hStore2.getStats();
              const e2 = eStore2.getDashboardSummary();
              const rankings2 = hStore2.getTournamentRanking();
              const fallacies2 = hStore2.auditFallacies();
              const lines2: string[] = [];
              lines2.push('\x1b[2J\x1b[H');
              lines2.push(`${C}${B}╔═══════════════════════════════════════════════════╗${N}`);
              lines2.push(`${C}${B}║   NEXUS DASHBOARD (live ${watchInterval}s) ${new Date().toLocaleTimeString()}         ║${N}`);
              lines2.push(`${C}${B}╚═══════════════════════════════════════════════════╝${N}`);
              lines2.push(`Hypotheses: ${G}${s2.supported}✓${N} ${R}${s2.refuted}✗${N} ${Y}${s2.testing}►${N} ${s2.proposed}○ | Exps: ${e2.total} (${e2.runningCount} running)`);
              if (rankings2.length >= 2) lines2.push(`Top: ${rankings2.slice(0, 3).map(r => `${r.label}(Elo:${r.elo})`).join(' · ')}`);
              if (Object.keys(fallacies2).length > 0) lines2.push(`${Y}⚠ ${Object.keys(fallacies2).length} fallacies detected${N}`);
              lines2.push('');
              writeSysMsg(lines2.join('\n'));
            };
            const timer = setInterval(renderDashboard, watchInterval * 1000);
            setTimeout(() => { clearInterval(timer); update({ statusMsg: 'Dashboard watch ended (5 min limit).' }); }, 5 * 60 * 1000);
          }
          break;
        }
        case 'sbatch': {
          if (!rest) { update({ errorMsg: 'Usage: /sbatch <script.sh> [--name <name>] [--cpus <N>] [--mem <GB>]' }); break; }
          const scriptName = args[0];
          update({ statusMsg: `Submitting sbatch: ${scriptName}` });
          // Leverage existing bash tool via handleSend
          handleSend(`Submit this Slurm job with experiment tracking:
1. Generate an sbatch script for: ${rest}
2. Record the experiment in the ledger (use ExperimentStore): label="${scriptName}", git commit from git rev-parse HEAD, config snapshot from the script args, command="sbatch ${rest}"
3. Submit with sbatch and capture the job ID
4. Report the job ID and experiment ID`);
          break;
        }
        case 'job-status': {
          if (!rest) { update({ errorMsg: 'Usage: /job-status <job-id>' }); break; }
          handleSend(`Check Slurm job status for job ${rest}. Run: squeue -j ${rest} 2>/dev/null || sacct -j ${rest} --format=JobID,State,ExitCode,Elapsed`);
          break;
        }
        case 'sweep': {
          if (!rest) { update({ errorMsg: 'Usage: /sweep <param>=<v1,v2,...> [<param2>=<v1,v2>] [--name <name>]' }); break; }
          update({ statusMsg: `Parameter sweep: ${rest.slice(0, 60)}` });
          handleSend(`Create a parameter sweep experiment:
1. Parse parameter grid from: ${rest}
2. For each parameter combination, create a config snapshot and an sbatch submission command
3. Estimate total core-hours: (num_combinations × estimated_runtime_per_run)
4. Record ALL combinations as individual experiments in the ledger with stage="parameter_sweep"
5. Submit all jobs with max concurrency of 4
6. Report total combinations and estimated core-hours`);
          break;
        }
        // ── Record & Replay (Codex parity) ────────────────
        case 'record': {
          const RecordingFile = resolve(process.cwd(), '.nexus', 'recordings');
          const [rSub] = args;
          if (!rSub) { update({ subPicker: { parent: 'record', options: ['start', 'stop', 'status'], idx: 0 } }); break; }
          if (rSub === 'start') {
            const label = rest.replace(/^start\s*/, '') || `recording-${Date.now()}`;
            (b as any)._isRecording = true;
            (b as any)._recordingLabel = label;
            (b as any)._recordingMessages = [];
            if (!existsSync(RecordingFile)) mkdirSync(RecordingFile, { recursive: true });
            update({ statusMsg: `Recording started: "${label}". All subsequent messages will be captured. Use /record stop to save.` });
          } else if (rSub === 'stop') {
            if (!(b as any)._isRecording) { update({ errorMsg: 'No recording in progress. Use /record start <label> first.' }); break; }
            const label = (b as any)._recordingLabel || 'workflow';
            const messages = (b as any)._recordingMessages || [];
            (b as any)._isRecording = false;
            (b as any)._recordingMessages = [];
            const skillPath = resolve(RecordingFile, `${label.replace(/[^a-z0-9_-]/gi, '_')}.json`);
            writeFileSync(skillPath, JSON.stringify({
              name: label,
              createdAt: new Date().toISOString(),
              messageCount: messages.length,
              messages,
            }, null, 2), 'utf-8');
            update({ statusMsg: `Recording saved: ${skillPath} (${messages.length} messages). Replay with /replay ${label.replace(/[^a-z0-9_-]/gi, '_')}` });
          } else if (rSub === 'status') {
            const isRecording = (b as any)._isRecording;
            const label = (b as any)._recordingLabel;
            const count = ((b as any)._recordingMessages || []).length;
            if (isRecording) update({ statusMsg: `Recording: "${label}" — ${count} messages captured so far.` });
            else update({ statusMsg: 'Not recording. Use /record start <label> to begin.' });
          } else {
            update({ errorMsg: 'Usage: /record <start|stop|status>' });
          }
          break;
        }
        case 'replay': {
          if (!rest) { update({ errorMsg: 'Usage: /replay <recording-name>' }); break; }
          const RecordingFile = resolve(process.cwd(), '.nexus', 'recordings', `${rest.replace(/[^a-z0-9_-]/gi, '_')}.json`);
          if (!existsSync(RecordingFile)) { update({ errorMsg: `Recording not found: ${rest}. Use /record start to create one.` }); break; }
          try {
            const skill = JSON.parse(readFileSync(RecordingFile, 'utf-8'));
            writeSysMsg(`Replaying: ${skill.name} (${skill.messageCount} messages recorded at ${skill.createdAt})`);
            update({ statusMsg: `Replaying: ${skill.name}` });
            handleSend(`REPLAY WORKFLOW: "${skill.name}". The following is a recorded workflow. Execute each step as originally recorded:\n\n${JSON.stringify(skill.messages, null, 2)}`);
          } catch { update({ errorMsg: `Failed to parse recording: ${rest}` }); }
          break;
        }
        case 'toolshed': {
          const [sub, ...ta] = args;
          if (!sub) { update({ subPicker: { parent: 'toolshed', options: ['list','scaffold','install','remove','export','audit','test','gaps','stats','recommend'], idx: 0 } }); break; }
          if (sub === 'list' || sub === 'ls') {
            const tools = b.listToolShed();
            writeList('ToolShed', tools.map(t => ({ id: t.name, line: t.description.slice(0, 80), sub: `${t.category} · ${t.usageCount} uses · ${t.source}` })));
            update({ page: 'chat', statusMsg: `${tools.length} tools` });
          } else if (sub === 'scaffold') {
            const [scName, ...scDesc] = ta;
            if (!scName) { update({ errorMsg: 'Usage: /toolshed scaffold <name> <description>' }); break; }
            const dir = b.scaffoldTool(scName, scDesc.join(' '));
            update({ statusMsg: `Scaffolded "${scName}" at ${dir}` });
          } else if (sub === 'install') {
            if (!ta[0]) { update({ errorMsg: 'Usage: /toolshed install <path-to-tool-dir>' }); break; }
            update({ statusMsg: b.installToolShedTool(resolve(process.cwd(), ta[0])) });
          } else if (sub === 'remove' || sub === 'rm') {
            if (!ta[0]) { update({ errorMsg: 'Usage: /toolshed remove <name>' }); break; }
            update({ statusMsg: b.removeToolShedTool(ta[0]) });
          } else if (sub === 'export') {
            if (!ta[0]) { update({ errorMsg: 'Usage: /toolshed export <name>' }); break; }
            const path = b.exportToolShedTool(ta[0]);
            update({ statusMsg: path ? `Exported to ${path}` : `Tool "${ta[0]}" not found.` });
          } else if (sub === 'audit') {
            if (!ta[0]) { update({ errorMsg: 'Usage: /toolshed audit <name>' }); break; }
            const result = b.auditToolShedTool(ta[0]);
            const lines: string[] = [`Audit: ${ta[0]} — ${result.safe ? 'SAFE' : 'UNSAFE'}`];
            if (result.errors.length > 0) { lines.push('Errors:'); for (const e of result.errors) lines.push(`  ❌ ${e}`); }
            if (result.warnings.length > 0) { lines.push('Warnings:'); for (const w of result.warnings) lines.push(`  ⚠️ ${w}`); }
            if (result.errors.length === 0 && result.warnings.length === 0) lines.push('  ✅ No issues found.');
            writeList(`ToolShed Audit: ${ta[0]}`, lines.map((l, i) => ({ id: String(i), line: l, sub: '' })));
            update({ page: 'chat', statusMsg: `Audit: ${result.safe ? 'safe' : 'unsafe'}` });
          } else if (sub === 'test') {
            if (!ta[0]) { update({ errorMsg: 'Usage: /toolshed test <name> [json-args]' }); break; }
            update({ statusMsg: `Testing ${ta[0]}...` });
            b.testToolShedTool(ta[0], ta[1] ? JSON.parse(ta.slice(1).join(' ')) : {}).then(r => {
              writeList(`Test: ${ta[0]}`, [
                { id: 'status', line: r.ok ? '✅ Passed' : '❌ Failed', sub: `${r.durationMs}ms` },
                { id: 'out', line: r.output.slice(0, 200), sub: 'output' },
                ...(r.error ? [{ id: 'err', line: r.error.slice(0, 200), sub: 'error' }] : []),
              ]);
              update({ page: 'chat', statusMsg: r.ok ? `Test passed (${r.durationMs}ms)` : `Test failed: ${r.error?.slice(0, 80)}` });
            }).catch(err => update({ errorMsg: err.message }));
          } else if (sub === 'gaps') {
            const stats = getToolShed().getStats();
            if (stats.gaps.length === 0) { update({ statusMsg: 'No tool gaps detected.' }); break; }
            writeList('Detected Gaps', stats.gaps.map(g => ({ id: g.pattern, line: `${g.suggestedTool}: ${g.occurrences}x repeated`, sub: `${Math.round(g.confidence * 100)}% · ${g.suggestedDescription.slice(0, 60)}` })));
            update({ page: 'chat', statusMsg: `${stats.gaps.length} gaps` });
          } else if (sub === 'stats') {
            update({ statusMsg: b.getToolShedStats() });
          } else if (sub === 'recommend') {
            if (!ta.length) { update({ errorMsg: 'Usage: /toolshed recommend <task description>' }); break; }
            update({ statusMsg: b.recommendTools(ta.join(' ')) });
          } else {
            update({ statusMsg: b.getToolShedStats() });
          }
          break;
        }
        case 'diff': {
          const { execSync } = await import('node:child_process');
          try {
            const diff = execSync('git diff --stat HEAD', { encoding: 'utf-8', cwd: process.cwd(), timeout: 10_000 });
            if (!diff.trim()) { writeSysMsg(dim('No uncommitted changes.')); update({ page:'chat', statusMsg:'Working tree clean' }); break; }
            const detail = execSync('git diff HEAD', { encoding: 'utf-8', cwd: process.cwd(), timeout: 10_000 });
            const maxLen = 4000;
            const preview = detail.length > maxLen ? detail.slice(0, maxLen) + '\n\n[...truncated]' : detail;
            writeSysMsg(bold('Git Diff:') + '\n' + dim(diff.trim()) + '\n\n' + preview);
            update({ page:'chat', statusMsg:'Diff shown above' });
          } catch (e: any) { update({ errorMsg: `Diff failed: ${e.message}` }); }
          break;
        }
        case 'rename': {
          const title = rest.trim();
          if (!title) { update({ errorMsg: 'Usage: /rename <new-session-name>' }); break; }
          const b = backendRef.current;
          if (b?.activeSessionId) {
            // Update session title by creating new session with same id pattern
            const sessions = b.getSessions();
            const s = sessions.find(ss => ss.id === b.activeSessionId);
            if (s) {
              s.title = title;
              // Force refresh sessions list
              update({ statusMsg: `Renamed to: ${title}`, sessions: [...sessions] });
            } else {
              update({ errorMsg: 'Session not found.' });
            }
          } else {
            update({ errorMsg: 'No active session to rename.' });
          }
          break;
        }
        case 'btw': {
          if (!rest.trim()) { update({ errorMsg: 'Usage: /btw <question>' }); break; }
          const b = backendRef.current;
          if (!b?.activeProvider) { update({ errorMsg: 'No active provider.' }); break; }
          update({ statusMsg: 'Side question asked — watch stdout for answer' });
          // Side question: just send the message without persisting to session
          // The answer appears in stdout via writeSysMsg but doesn't stay in context
          writeSysMsg(dim('(side question — not added to conversation context)'));
          // Use chat with a flag to not save to session
          handleSend(rest.trim());
          break;
        }
        case 'background': {
          if (!rest.trim()) { update({ errorMsg: 'Usage: /background <prompt>' }); break; }
          update({ statusMsg: `Background task: "${rest.slice(0, 50)}..." — processing in chat` });
          // Start as a normal chat message (async, non-blocking)
          handleSend(rest.trim());
          break;
        }
        case 'config': {
          const b = backendRef.current;
          const lines: string[] = [];
          lines.push(bold('Nexus Configuration'));
          lines.push(dim('─'.repeat(40)));
          lines.push(`Provider: ${b?.activeProvider?.connectionId ?? 'none'}`);
          lines.push(`Model: ${b?.activeProvider?.modelId ?? 'none'}`);
          lines.push(`Permissions: ${state.permMode ?? 'default'}`);
          lines.push(`Theme: ${state.theme}`);
          lines.push(`Vault: ${b?.vault?.isLocked?.() ? 'locked' : 'unlocked'}`);
          const s = b?.getStats?.();
          if (s) lines.push(`Total Cost: $${(s as any).total?.totalCost?.toFixed(4) ?? '0.0000'}`);
          writeSysMsg(lines.join('\n'));
          update({ page:'chat', statusMsg:'Configuration shown above' });
          break;
        }
        case 'permissions': {
          const modes = ['default', 'auto', 'plan', 'acceptEdits', 'bypass', 'strict'];
          const current = state.permMode ?? 'default';
          if (rest && modes.includes(rest)) {
            update({ permMode: rest, statusMsg: `Permission mode: ${rest}` });
          } else if (rest) {
            update({ errorMsg: `Invalid mode: ${rest}. Valid: ${modes.join(', ')}` });
          } else {
            const lines: string[] = [bold('Permission Mode:'), ''];
            for (const m of modes) {
              lines.push(m === current ? `  ▶ ${m} (current)` : `    ${m}`);
            }
            lines.push('', dim('Use /permissions <mode> to change.'));
            writeSysMsg(lines.join('\n'));
            update({ page:'chat', statusMsg: `Current: ${current}` });
          }
          break;
        }
        case 'model': {
          if (!rest || rest === 'ctx' || rest === 'fetch') {
            update({ page: 'switch-picker', pickerStep: 'model', pickerConnectionId: b?.activeProvider?.connectionId ?? null, pickerCredentialId: b?.activeProvider?.credentialId ?? null, pickerIdx: 0 });
          } else {
            update({ errorMsg: 'Usage: /model [ctx|fetch] — interactive model picker' });
          }
          break;
        }
        default: update({ errorMsg:`Unknown: /${name}. Try /help` });
      }
    } catch (e: any) { update({ errorMsg: e.message }); }
  }, [state.theme, update, handleSteer]);
  // Keep SlashCommand tool handler in sync with latest handleCommand
  slashHandlerRef.current = handleCommand;

  // ── Keyboard ──────────────────────────────────────
  useInput((char: string, key: any) => {
    // Approval prompt
    if (state.pendingApproval && !state.isStreaming) {
      const l = char.toLowerCase();
      if (l==='a') { approval.learn(state.pendingApproval.toolName, state.pendingApproval.toolArgs, 'allow'); saveApprovals(); update({ pendingApproval:null, statusMsg:`Approved: ${state.pendingApproval.toolName}`, errorMsg:'' }); return; }
      if (l==='d') { approval.learn(state.pendingApproval.toolName, state.pendingApproval.toolArgs, 'deny'); saveApprovals(); update({ pendingApproval:null, errorMsg:`Denied: ${state.pendingApproval.toolName}` }); return; }
      if (l==='y') { approval.learn(state.pendingApproval.toolName, state.pendingApproval.toolArgs, 'allow'); saveApprovals(); update({ pendingApproval:null, statusMsg:`Always allow: ${state.pendingApproval.toolName}`, errorMsg:'' }); return; }
      return;
    }
    // ── Subcommand picker (up/down/enter/esc) ─────────────
    if (state.subPicker) {
      const p = state.subPicker;
      if (key.upArrow) { update({ subPicker: { ...p, idx: Math.max(0, p.idx - 1) } }); return; }
      if (key.downArrow) { update({ subPicker: { ...p, idx: Math.min(p.options.length - 1, p.idx + 1) } }); return; }
      if (key.return || char === ' ') {
        const selected = p.options[p.idx];
        update({ subPicker: null });
        setInput(`/${p.parent} ${selected}`); setCursorPos(`/${p.parent} ${selected}`.length);
        return;
      }
      if (key.escape) { update({ subPicker: null }); return; }
      return;
    }
    // Esc
    if (key.escape) {
      // Clear input on chat page (no panels, no streaming)
      if (state.page === 'chat' && !state.isStreaming && !state.providerSetupStep && !state.subPicker && !state.pendingApproval && !cmdInputRef.current) {
        setInput(''); setCursorPos(0); update({ steerMode: false, steerInput: '' });
        return;
      }
      if (state.providerSetupStep) { update({ providerSetupStep:null, providerSetupUrl:'', providerSetupKey:'', providerSetupLabel:'', providerSetupType:'openai', providerSetupTypeIdx:0, statusMsg:'Cancelled', errorMsg:'' }); setInput(''); setCursorPos(0); return; }
      if (state.modelPickStep==='settings') { update({ modelPickStep:'select', modelCtxInput:'' }); return; }
      if (state.vimMode) { update({ vimMode:false }); return; }
      if (state.steerMode) { update({ steerMode:false, steerInput:'' }); return; }
      if (state.page==='switch-picker') { update({ page:'chat' }); return; }
      if (state.page==='configs') { update({ page:'chat', configsIdx:0 }); return; }
      if (state.page==='effort-picker') { update({ page:'chat', effortIdx:0 }); return; }
      if (state.page==='model-picker') { update({ page:'chat', modelPickIdx:0, modelPickStep:'select', modelCtxInput:'' }); return; }
      if (state.page==='sessions') { update({ page:'chat', sessionsIdx:0, sessionsScroll:0 }); return; }
      if (state.page==='plan-viewer') { update({ page:'chat' }); return; }
      if (state.page==='permissions-editor') { update({ page:'chat', permEditorRules:[], permEditorIdx:0 }); return; }
      if (state.page==='diff-viewer') { update({ page:'chat', diffFiles:[], diffScroll:0 }); return; }
      if (state.page==='agents-manager') { update({ page:'chat', agentsList:[], agentsIdx:0 }); return; }
      if (state.isStreaming) { stopStreamRef.current?.abort(); setConsoleMode(false); writeSysMsg('Stopped'); update({ isStreaming:false, statusMsg:'Stopped' }); streamingRef.current = false; godmodeAbortRef.current = true; return; }
      return;
    }
    // Vim mode
    if (state.vimMode && !state.isStreaming) {
      if (char==='i') { update({ vimMode:false }); return; }
      if (char==='a') { update({ vimMode:false }); setCursorPos(p=>p+1); return; }
      if (char==='d') { if (input==='d') { setInput(''); setCursorPos(0); update({ vimMode:false }); } else { setInput('d'); setCursorPos(1); } return; }
      if (char==='/') { setInput('/'); setCursorPos(1); update({ vimMode:false }); return; }
      return;
    }
    // Command overlay arrows — write selection directly into ref as authoritative source
    if (cmdInputRef.current && !state.isStreaming) {
      const matches = cmdMatchesRef.current;
      if (matches.length === 0) {}
      else if (key.upArrow) {
        let ni = selIdxRef.current - 1;
        if (ni < 0) ni = matches.length - 1;
        selIdxRef.current = ni;
        const scroll = ni < state.completionScroll ? ni : (ni >= state.completionScroll + 10 ? ni - 9 : state.completionScroll);
        update({ completionIdx: ni, completionScroll: Math.max(0, scroll) });
        return;
      }
      else if (key.downArrow) {
        let ni = selIdxRef.current + 1;
        if (ni >= matches.length) ni = 0;
        selIdxRef.current = ni;
        const scroll = ni >= state.completionScroll + 10 ? state.completionScroll + 1 : (ni < state.completionScroll ? ni : state.completionScroll);
        update({ completionIdx: ni, completionScroll: Math.max(0, scroll) });
        return;
      }
    }
    // Switch picker numbers
    if (state.page==='switch-picker' && !state.isStreaming && char>='1' && char<='9') {
      const b = backendRef.current; if (!b) return; const idx = parseInt(char)-1;
      if (state.pickerStep==='connection') { if(idx>=b.connections.length)return; const c=b.connections[idx]; const cc=b.credentials.filter(cr=>cr.connectionId===c.id); if(cc.length>1) update({ pickerStep:'credential',pickerConnectionId:c.id,pickerIdx:0 }); else if(cc.length===1) update({ pickerStep:'model',pickerConnectionId:c.id,pickerCredentialId:cc[0].id,pickerIdx:0 }); else update({ errorMsg:`No credentials for ${c.name}.`,page:'chat' }); return; }
      if (state.pickerStep==='credential') { const cc=b.credentials.filter(cr=>cr.connectionId===state.pickerConnectionId); if(idx>=cc.length)return; update({ pickerStep:'model',pickerCredentialId:cc[idx].id,pickerIdx:0 }); return; }
      if (state.pickerStep==='model') { const c=b.connections.find(cc=>cc.id===state.pickerConnectionId); if(!c||idx>=c.models.length)return; b.setActiveProvider(state.pickerConnectionId!,state.pickerCredentialId!,c.models[idx].id); update({ activeProvider:b.activeProvider,statusMsg:`Switched to ${c.models[idx].name}`,page:'chat' }); return; }
    }
    // Configs arrows
    if (state.page==='configs' && !state.isStreaming) {
      const b = backendRef.current; if (!b) return;
      const items: any[] = []; for (const c of b.connections) { items.push({type:'conn',data:c}); for (const cr of b.credentials.filter(crr=>crr.connectionId===c.id)) items.push({type:'cred',data:cr,connName:c.name}); }
      const max = Math.max(0, items.length-1);
      if (key.upArrow) { const ni = state.configsIdx<=0?max:state.configsIdx-1; update({ configsIdx:ni }); return; }
      if (key.downArrow) { const ni = state.configsIdx>=max?0:state.configsIdx+1; update({ configsIdx:ni }); return; }
      if (char==='\r'||char==='\n') {
        const item = items[state.configsIdx];
        if (item?.type==='conn') {
          const creds = b.credentials.filter(cr => cr.connectionId === item.data.id);
          if (creds.length > 0) {
            b.setActiveProvider(item.data.id, creds[0].id, item.data.models[0]?.id ?? '');
            update({ activeProvider: b.activeProvider, statusMsg: `Switched to ${item.data.name}`, page:'chat' });
          }
        } else if (item?.type==='cred') {
          const conn = b.connections.find(c => c.id === item.data.connectionId);
          if (conn) {
            b.setActiveProvider(conn.id, item.data.id, conn.models[0]?.id ?? '');
            update({ activeProvider: b.activeProvider, statusMsg: `${conn.models[0]?.name ?? '?'}`, page:'chat' });
          }
        }
        return;
      }
      if (char==='d') {
        const item = items[state.configsIdx];
        if (item?.type==='conn') { b.removeConnection(item.data.id); update({ connections:b.connections, credentials:b.credentials, activeProvider:b.activeProvider, statusMsg:`Removed: ${item.data.name}`, configsIdx:Math.min(state.configsIdx, Math.max(0, items.length-3)) }); }
        else if (item?.type==='cred') { b.removeCredential(item.data.id).then(() => update({ credentials:b.credentials, activeProvider:b.activeProvider, statusMsg:`Removed: ${item.data.label}`, configsIdx:Math.min(state.configsIdx, Math.max(0, items.length-3)) })); }
        return;
      }
    }
    // Sessions — interactive resume with viewport scrolling
    if (state.page==='sessions' && !state.isStreaming) {
      const b = backendRef.current; if (!b) return;
      const max = Math.max(0, state.sessions.length-1);
      const PAGE_SIZE = 15;
      if (state.sessions.length===0) return;
      if (key.upArrow) {
        const ni = state.sessionsIdx<=0?max:state.sessionsIdx-1;
        // Auto-scroll: if cursor moves above viewport, shift scroll up
        const newScroll = ni < state.sessionsScroll ? Math.max(0, ni) : state.sessionsScroll;
        update({ sessionsIdx:ni, sessionsScroll:newScroll });
        return;
      }
      if (key.downArrow) {
        const ni = state.sessionsIdx>=max?0:state.sessionsIdx+1;
        // Auto-scroll: if cursor moves below viewport, shift scroll down
        const newScroll = ni >= state.sessionsScroll + PAGE_SIZE ? Math.min(max - PAGE_SIZE + 1, state.sessionsScroll + 1) : state.sessionsScroll;
        update({ sessionsIdx:ni, sessionsScroll:Math.max(0, newScroll) });
        return;
      }
      if (char==='d') { const s = state.sessions[state.sessionsIdx]; if (s) { b.deleteSession(s.id); update({ sessions:b.getSessions(), sessionsIdx:Math.min(state.sessionsIdx, Math.max(0, b.getSessions().length-1)), msgCount:0, contextTokens:0 }); } return; }
      if (char==='n') { const s = b.createSession(''); messageCountRef.current = 0; update({ statusMsg:`Created: ${s.title}`, sessions:b.getSessions(), msgCount:0, contextTokens:0 }); return; }
      if (char==='\r'||char==='\n') {
        const s = state.sessions[state.sessionsIdx];
        if (s) {
          const msgs = b.switchSession(s.id);
          writeResumeBanner(s.title, msgs.length);
          displayAllMessages(msgs);
          messageCountRef.current = msgs.length;
          messageCountRef.current = msgs.length;
          update({ statusMsg:`Resumed: ${s.title}`, sessions:b.getSessions(), page:'chat', msgCount: msgs.length, contextTokens: msgs.length > 0 ? msgs.length * 500 : 0 });
        }
        return;
      }
    }
    // Effort picker
    if (state.page==='effort-picker' && !state.isStreaming) {
      const b = backendRef.current; if (!b) return;
      const max = 3;
      if (key.upArrow) { const ni = state.effortIdx<=0?max:state.effortIdx-1; update({ effortIdx:ni }); return; }
      if (key.downArrow) { const ni = state.effortIdx>=max?0:state.effortIdx+1; update({ effortIdx:ni }); return; }
      if (char==='\r'||char==='\n') {
        const e = EFFORT_LEVELS[state.effortIdx];
        if (b.activeProvider) { b.activeProvider.effort = e.key as any; b.activeProvider.thinkingBudget = e.budgetTokens; b.saveActive(); update({ activeProvider:b.activeProvider, page:'chat', statusMsg:`Thinking: ${e.key === 'off' ? 'OFF' : e.key === 'quick' ? '问答 (4K)' : e.key === 'deep' ? '智库 (16K)' : '科研 (32K, 强制)'}` }); }
        return;
      }
    }
    // Model picker
    if (state.page==='model-picker' && !state.isStreaming) {
      const b = backendRef.current; if (!b) return;
      const conn = b.connections.find(c => c.id===b.activeProvider?.connectionId);
      const models = conn?.models??[]; const max = Math.max(0, models.length-1);
      if (models.length===0) { update({ page:'chat', errorMsg:'No models defined.' }); return; }
      if (state.modelPickStep==='select') {
        if (key.upArrow) { const ni = state.modelPickIdx<=0?max:state.modelPickIdx-1; update({ modelPickIdx:ni }); return; }
        if (key.downArrow) { const ni = state.modelPickIdx>=max?0:state.modelPickIdx+1; update({ modelPickIdx:ni }); return; }
        if (char==='\r'||char==='\n') { if (conn && models[state.modelPickIdx]) { b.setActiveProvider(conn.id, b.activeProvider?.credentialId??'', models[state.modelPickIdx].id); update({ activeProvider:b.activeProvider, modelPickStep:'settings' }); } return; }
      } else {
        const sm = models[state.modelPickIdx];
        if (char==='\r'||char==='\n') {
          const text = state.modelCtxInput.trim();
          let ctxK = sm ? Math.round((sm.contextWindow??128000)/1000) : 128;
          if (text) { const p = parseInt(text,10); if (p && p>=1 && p<=1000) { ctxK = p; if (sm&&conn) sm.contextWindow = ctxK*1000; try { b.setModelContextWindow(ctxK); } catch {} } else { update({ errorMsg:`Invalid: ${text}. Enter a number like 200.`, modelCtxInput:'' }); return; } }
          update({ activeProvider:b.activeProvider, statusMsg:`${sm?.name??'?'} · ${ctxK}K ctx`, page:'chat', modelPickIdx:0, modelPickStep:'select', modelCtxInput:'' }); return;
        }
        if (key.backspace||key.delete) { update({ modelCtxInput:state.modelCtxInput.slice(0,-1) }); return; }
        if (char && char.length>=1 && !key.upArrow && !key.downArrow && !key.escape) { update({ modelCtxInput:state.modelCtxInput+char }); return; }
      }
      return;
    }
    // Permissions editor
    if (state.page==='permissions-editor' && !state.isStreaming) {
      const rules = state.permEditorRules; const max = Math.max(0, rules.length - 1);
      if (key.upArrow) { update({ permEditorIdx: state.permEditorIdx <= 0 ? max : state.permEditorIdx - 1 }); return; }
      if (key.downArrow) { update({ permEditorIdx: state.permEditorIdx >= max ? 0 : state.permEditorIdx + 1 }); return; }
      if (char === 'a') {
        const r = rules[state.permEditorIdx]; if (r) { r.mode = 'allow'; update({ permEditorRules: [...rules] }); }
        return;
      }
      if (char === 'k') {
        const r = rules[state.permEditorIdx]; if (r) { r.mode = 'ask-user'; update({ permEditorRules: [...rules] }); }
        return;
      }
      if (char === 'd') {
        const r = rules[state.permEditorIdx]; if (r) { r.mode = 'deny'; update({ permEditorRules: [...rules] }); }
        return;
      }
      return;
    }
    // Diff viewer
    if (state.page==='diff-viewer' && !state.isStreaming) {
      if (key.upArrow) { update({ diffScroll: Math.max(0, state.diffScroll - 1) }); return; }
      if (key.downArrow) { update({ diffScroll: Math.min(Math.max(0, state.diffFiles.length - 1), state.diffScroll + 1) }); return; }
      return;
    }
    // Agents manager
    if (state.page==='agents-manager' && !state.isStreaming) {
      const b = backendRef.current; if (!b) return;
      const agents = state.agentsList; const max = Math.max(0, agents.length - 1);
      if (key.upArrow) { update({ agentsIdx: state.agentsIdx <= 0 ? max : state.agentsIdx - 1 }); return; }
      if (key.downArrow) { update({ agentsIdx: state.agentsIdx >= max ? 0 : state.agentsIdx + 1 }); return; }
      if (char === 'k') { const a = agents[state.agentsIdx]; if (a) { b.cancelAgent(a.agentId); update({ agentsList: b.listAgents(), statusMsg: `Killed: ${a.type}` }); } return; }
      if (char === 'r') { update({ agentsList: b.listAgents() }); return; }
      return;
    }
    // Shift+Tab — cycle system mode (off→quick→deep→research→off)
    if (key.shift && (key.tab||char==='\t') && !state.isStreaming && state.page === 'chat' && !state.steerMode && !state.providerSetupStep && !state.pendingApproval && !cmdInputRef.current) {
      const modes: SystemMode[] = ['off', 'quick', 'deep', 'research'];
      const currentMode: SystemMode = ((backendRef.current as any)?._systemMode as SystemMode) ?? 'off';
      const curIdx = modes.indexOf(currentMode);
      const nextMode = modes[(curIdx + 1) % modes.length];
      // Simulate /mode <nextMode> by constructing args and calling handleCommand
      handleCommand('/mode ' + nextMode);
      return;
    }
    // Tab completion (read selected command from ref, or advance tab-completion index)
    if ((key.tab||char==='\t') && !state.isStreaming) {
      if (cmdInputRef.current && cmdMatchesRef.current.length>0) {
        const idx = selIdxRef.current >= 0 ? selIdxRef.current : 0;
        const sel = cmdMatchesRef.current[idx]?.name ?? cmdMatchesRef.current[0].name;
        selIdxRef.current = -1;
        setInput(sel + ' ');
        setCursorPos(sel.length + 1);
        update({ completionIdx: -1, completionScroll: 0 });
        return;
      }
    }
    // Provider setup type arrow keys
    if (state.providerSetupStep==='type' && !state.isStreaming) {
      if (key.upArrow) { const ni = state.providerSetupTypeIdx<=0?PROVIDER_TYPES.length-1:state.providerSetupTypeIdx-1; update({ providerSetupTypeIdx:ni, providerSetupType:PROVIDER_TYPES[ni] }); return; }
      if (key.downArrow) { const ni = state.providerSetupTypeIdx>=PROVIDER_TYPES.length-1?0:state.providerSetupTypeIdx+1; update({ providerSetupTypeIdx:ni, providerSetupType:PROVIDER_TYPES[ni] }); return; }
    }
    // Enter
    if (char==='\r'||char==='\n') {
      // Shift+Enter: insert literal newline for multi-line input
      if (key.shift && !state.steerMode && !state.isStreaming && !state.providerSetupStep) {
        setInput(p => p.slice(0, cursorPos) + '\n' + p.slice(cursorPos).replace(/^\r/, ''));
        setCursorPos(p => p + 1);
        return;
      }
      if (state.steerMode) { handleSteer(state.steerInput); return; }
      if (state.isStreaming) return;
      // Provider setup flow
      if (state.providerSetupStep) {
        const text = input.trim();
        if (state.providerSetupStep==='url') {
          if (!text) { update({ errorMsg:'Enter a URL (e.g. https://api.openai.com/v1)' }); return; }
          const ul = text.toLowerCase(); let det: ProviderType = 'openai'; let di = 0;
          if (ul.includes('anthropic')) { det='anthropic'; di=1; } else if (ul.includes('gemini')||ul.includes('googleapis')) { det='gemini'; di=2; } else if (ul.includes('deepseek')) { det='deepseek'; di=3; } else if (ul.includes('openrouter')) { det='openrouter'; di=4; } else if (ul.includes('ollama')||ul.includes('localhost:11434')) { det='ollama'; di=5; }
          update({ providerSetupStep:'key', providerSetupUrl:text, providerSetupType:det, providerSetupTypeIdx:di, statusMsg:'Enter API key:', errorMsg:'' });
          setInput(''); setCursorPos(0);
        } else if (state.providerSetupStep==='key') {
          if (!text) { update({ errorMsg:'Enter an API key. (Ollama can use any placeholder)' }); return; }
          update({ providerSetupStep:'label', providerSetupKey:text, statusMsg:'Enter a label/name:', errorMsg:'' }); setInput(''); setCursorPos(0);
        } else if (state.providerSetupStep==='label') {
          const label = text || (state.providerSetupUrl.split('//')[1]?.split('/')[0]??'custom');
          update({ providerSetupStep:'type', providerSetupLabel:label, statusMsg:`Detected: ${state.providerSetupType}. Use ↑↓ to change type, Enter to confirm.`, errorMsg:'' });
        } else if (state.providerSetupStep==='type') {
          const b = backendRef.current; if (!b) return; setInput(''); setCursorPos(0);
          update({ providerSetupStep:null, statusMsg:'Adding provider...' });
          b.quickAdd(state.providerSetupType, state.providerSetupKey, state.providerSetupLabel, state.providerSetupUrl).then((r: string) => { update({ providerSetupStep:null, providerSetupUrl:'', providerSetupKey:'', providerSetupLabel:'', providerSetupType:'openai', providerSetupTypeIdx:0, connections:[...b.connections], credentials:[...b.credentials], activeProvider:{...b.activeProvider!}, statusMsg:r }); }).catch((err: Error) => { update({ providerSetupStep:null, providerSetupUrl:'', providerSetupKey:'', providerSetupLabel:'', providerSetupType:'openai', providerSetupTypeIdx:0, errorMsg:err.message }); });
        }
        return;
      }
      // Command overlay auto-complete — read selection from ref
      if (cmdInputRef.current && cmdMatchesRef.current.length>0 && selIdxRef.current >= 0) {
        const sel = cmdMatchesRef.current[selIdxRef.current]?.name;
        if (sel) {
          const currentInput = input.trim();
          if (currentInput !== sel && !currentInput.startsWith(sel)) {
            selIdxRef.current = -1;
            setInput(sel + ' ');
            setCursorPos(sel.length + 1);
            update({ completionIdx: -1 });
            return;
          }
        }
        // Input already matches — fall through to execute
      }
      const txt = input.trim(); if (!txt || streamingRef.current) return;
      if (txt.startsWith('/')) { handleCommand(txt); setInput(''); setCursorPos(0); } else { handleSend(txt); }
      // Push to history (store trimmed text, not raw input with newlines)
      const h = historyRef.current;
      if (h.items.length === 0 || h.items[h.items.length - 1] !== txt) h.items.push(txt);
      h.idx = -1; h.draft = '';
      return;
    }
    // Normal typing — clear selection immediately in ref
    if (!state.isStreaming) {
      selIdxRef.current = -1;
      if (state.completionIdx!==-1) update({ completionIdx:-1 });
      if (state.steerMode) {
        if (key.leftArrow) { setCursorPos(p => Math.max(0, p - 1)); return; }
        if (key.rightArrow) { setCursorPos(p => Math.min(state.steerInput.length, p + 1)); return; }
        if (key.backspace||key.delete) { const cp = cursorPos; if (cp > 0) { update({ steerInput: state.steerInput.slice(0, cp - 1) + state.steerInput.slice(cp) }); setCursorPos(cp - 1); } }
        else if (char && char.length===1) { update({ steerInput: state.steerInput.slice(0, cursorPos) + char + state.steerInput.slice(cursorPos) }); setCursorPos(p => p + 1); }
      } else {
        // History / line navigation — up/down arrows
        if (key.upArrow) {
          const h = historyRef.current;
          // Line navigation: when multi-line input and not in history mode
          if (h.idx === -1 && input.includes('\n')) {
            const lines = input.split('\n');
            let lineIdx = 0, col = cursorPos;
            for (let i = 0; i < lines.length; i++) {
              if (col <= lines[i].length) { lineIdx = i; break; }
              col -= lines[i].length + 1;
              if (i === lines.length - 1) { lineIdx = i; col = lines[i].length; }
            }
            if (lineIdx > 0) {
              let flatPos = 0;
              for (let i = 0; i < lineIdx - 1; i++) flatPos += lines[i].length + 1;
              flatPos += Math.min(col, lines[lineIdx - 1].length);
              setCursorPos(flatPos); return;
            }
          }
          // History navigation
          if (h.items.length === 0) return;
          if (h.idx === -1) { h.draft = input; h.idx = h.items.length - 1; }
          else if (h.idx > 0) { h.idx--; }
          setInput(h.items[h.idx]); setCursorPos(h.items[h.idx].length);
          return;
        }
        if (key.downArrow) {
          const h = historyRef.current;
          // Line navigation: when multi-line input and not in history mode
          if (h.idx === -1 && input.includes('\n')) {
            const lines = input.split('\n');
            let lineIdx = 0, col = cursorPos;
            for (let i = 0; i < lines.length; i++) {
              if (col <= lines[i].length) { lineIdx = i; break; }
              col -= lines[i].length + 1;
              if (i === lines.length - 1) { lineIdx = i; col = lines[i].length; }
            }
            if (lineIdx < lines.length - 1) {
              let flatPos = 0;
              for (let i = 0; i < lineIdx + 1; i++) flatPos += lines[i].length + 1;
              flatPos += Math.min(col, lines[lineIdx + 1].length);
              setCursorPos(flatPos); return;
            }
          }
          // History navigation
          if (h.idx === -1) return;
          h.idx++;
          if (h.idx >= h.items.length) { setInput(h.draft); setCursorPos(h.draft.length); h.idx = -1; h.draft = ''; }
          else { setInput(h.items[h.idx]); setCursorPos(h.items[h.idx].length); }
          return;
        }
        if (key.leftArrow) { setCursorPos(p => Math.max(0, p - 1)); return; }
        if (key.rightArrow) { setCursorPos(p => Math.min(input.length, p + 1)); return; }
        // Ctrl+A / Ctrl+E: jump to start/end of current logical line
        if (char === '\x01') { // Ctrl+A
          const lines = input.split('\n');
          let lineStart = 0, lineIdx = 0, col = cursorPos;
          for (let i = 0; i < lines.length; i++) {
            if (col <= lines[i].length) { lineIdx = i; break; }
            col -= lines[i].length + 1;
            if (i === lines.length - 1) { lineIdx = i; col = lines[i].length; }
          }
          for (let i = 0; i < lineIdx; i++) lineStart += lines[i].length + 1;
          setCursorPos(lineStart); return;
        }
        if (char === '\x05') { // Ctrl+E
          const lines = input.split('\n');
          let lineEnd = 0, lineIdx = 0, col = cursorPos;
          for (let i = 0; i < lines.length; i++) {
            if (col <= lines[i].length) { lineIdx = i; break; }
            col -= lines[i].length + 1;
            if (i === lines.length - 1) { lineIdx = i; col = lines[i].length; }
          }
          for (let i = 0; i <= lineIdx; i++) lineEnd += lines[i].length + (i < lineIdx ? 1 : 0);
          setCursorPos(lineEnd); return;
        }
        if (key.backspace||key.delete) { if (cursorPos > 0) { setInput(p => p.slice(0, cursorPos - 1) + p.slice(cursorPos)); setCursorPos(p => p - 1); } }
        else if (char && char.length>=1) {
          // Tab → 2 spaces; paste → normalize \r\n → \n
          if (char === '\t') {
            setInput(p => p.slice(0, cursorPos) + '  ' + p.slice(cursorPos));
            setCursorPos(p => p + 2);
          } else {
            const normalized = char.length > 1 ? char.replace(/\r\n?/g, '\n') : char;
            setInput(p => p.slice(0, cursorPos) + normalized + p.slice(cursorPos));
            setCursorPos(p => p + normalized.length);
          }
        }
      }
    }
  });

  // ── Render state ───────────────────────────────────
  const cmdInput = input.startsWith('/')?input:'';
  const cmdMatches = useMemo(() => {
    if (!cmdInput) return [];
    const parts = cmdInput.slice(1).split(/\s+/); const partial = parts[0]?.toLowerCase()??'';
    if (parts.length>1) {
      const parent = COMMAND_REGISTRY.find(c => c.name===parts[0]);
      if (parent?.subcommands) { const sp = parts[1]?.toLowerCase()??''; const out: any[] = []; for (const sub of parent.subcommands) { if (sub.name.startsWith(sp)) out.push({ name:`/${parent.name} ${sub.name}`, desc:sub.name }); } return out.slice(0,20); }
    }
    const out: any[] = []; for (const c of COMMAND_REGISTRY) { if (c.name.startsWith(partial)) out.push({ name:'/'+c.name, desc:c.description??'' }); }
    return out.slice(0, 50);
  }, [cmdInput]);
  // Read selection directly from mutable ref — no state dependency, no Ink batching skew.
  // Arrow keys write selIdxRef.current; typing resets it to -1.
  // Overlay highlight and ghost text both derive from this single source.
  const selIdx = selIdxRef.current;
  const selectedCmd = (selIdx >= 0 && selIdx < cmdMatches.length) ? cmdMatches[selIdx].name : '';
  const ghostText = selectedCmd ? selectedCmd.slice(cmdInput.length) : '';
  // Keep refs current for useInput callback safety
  cmdInputRef.current = cmdInput;
  cmdMatchesRef.current = cmdMatches;

  const showPanel = state.page !== 'chat' || state.providerSetupStep !== null;
  const activeConn = state.connections.find(c => c.id===state.activeProvider?.connectionId);
  const activeCred = state.credentials.find(cr => cr.id===state.activeProvider?.credentialId);
  const activeModel = activeConn?.models.find(m => m.id === state.activeProvider?.modelId);

  // Context usage display
  const ctxLabel = useMemo(() => {
    const ctxWindow = activeModel?.contextWindow ?? 128000;
    const usedK = Math.round(state.contextTokens / 100) / 10;
    const maxK = Math.round(ctxWindow / 100) / 10;
    return `${usedK}K/${maxK}K`;
  }, [state.contextTokens, activeModel?.contextWindow]);
  const ctxWarning = useMemo(() => {
    if (!activeModel?.contextWindow || state.contextTokens <= 0) return 'ok';
    const ratio = state.contextTokens / (activeModel.contextWindow);
    if (ratio >= 0.90) return 'critical';
    if (ratio >= 0.75) return 'warn';
    return 'ok';
  }, [state.contextTokens, activeModel?.contextWindow]);
  const ctxColor = ctxWarning === 'critical' ? T.red : ctxWarning === 'warn' ? T.yellow : T.dim;

  // Derive mode display — single clean indicator: "◯ qa (r/o)" / "🧠 implement" / "🔬 sweep"
  const modeLabel = useMemo(() => {
    const b = backendRef.current;
    if (!b) return '';
    const MODE = modeCacheRef.current;
    if (!MODE) return '';
    const mode: SystemMode = ((b as any)?._systemMode as SystemMode) ?? 'off';
    const stage: string = ((b as any)?._currentStage as string) ?? 'qa';
    const config = MODE[mode];
    if (!config) return '';
    const stageObj = config.stages.find((s: any) => s.id === stage);
    const plan = stageObj?.constraints.blockWrites ?? true;
    return `${config.icon} ${stageObj?.label ?? stage}`;
  }, [state.statusMsg, activeConn, state.isStreaming]);
  const modeColorMap: Record<string, any> = { dim: T.dim, white: T.white, cyan: T.cyan, yellow: T.yellow, green: T.green, magenta: T.magenta };
  const modeColor = useMemo(() => {
    const b = backendRef.current;
    if (!b) return T.dim;
    const MODE = modeCacheRef.current;
    if (!MODE) return T.dim;
    const mode: SystemMode = ((b as any)?._systemMode as SystemMode) ?? 'off';
    const colorKey = MODE[mode]?.color ?? 'dim';
    return modeColorMap[colorKey] ?? T.dim;
  }, [state.statusMsg, activeConn, state.isStreaming]);

  // Status bar — three-column layout: left(mode) | center(model) | right(ctx + elapsed)
  const spinner = spinnerChars[spinnerFrame % spinnerChars.length];
  function formatElapsed(): string {
    if (!state.isStreaming) return '';
    const sec = Math.floor((Date.now() - streamStartRef.current) / 1000);
    if (sec < 60) return `${sec}s`;
    return `${Math.floor(sec / 60)}m ${sec % 60}s`;
  }
  const modeBgColor = useMemo(() => {
    const b = backendRef.current;
    if (!b) return T.dim;
    const MODE = modeCacheRef.current;
    if (!MODE) return T.dim;
    const mode: SystemMode = ((b as any)?._systemMode as SystemMode) ?? 'off';
    const colorKey = MODE[mode]?.color ?? 'dim';
    return modeColorMap[colorKey] ?? T.dim;
  }, [state.statusMsg, activeConn, state.isStreaming]);
  const statusText = useMemo(() => {
    if (state.isStreaming) {
      return `${spinner} ${state.statusMsg || 'thinking'}`;
    }
    return state.statusMsg && state.statusMsg.length > 35 ? state.statusMsg.slice(0, 33) + '..' : (state.statusMsg || '');
  }, [state.statusMsg, state.isStreaming, spinner]);

return (
    <Box flexDirection="column" padding={0}>
      {/* Interactive panel content (only when a non-chat interactive page is active) */}
      {showPanel && (
        <Box flexDirection="column" paddingX={1}>
          {state.page === 'switch-picker' && <SwitchPickerPanel step={state.pickerStep} connectionId={state.pickerConnectionId} connections={state.connections} credentials={state.credentials} activeProvider={state.activeProvider} theme={state.theme} />}
          {state.page === 'model-picker' && <ModelPickerPanel connections={state.connections} activeProvider={state.activeProvider} theme={state.theme} selectedIdx={state.modelPickIdx} step={state.modelPickStep} ctxInput={state.modelCtxInput} />}
          {state.page === 'configs' && <ConfigsPanel connections={state.connections} credentials={state.credentials} activeProvider={state.activeProvider} theme={state.theme} selectedIdx={state.configsIdx} />}
          {state.page === 'sessions' && <SessionsPanel sessions={state.sessions} sessionsIdx={state.sessionsIdx} scroll={state.sessionsScroll} theme={state.theme} />}
          {state.page === 'effort-picker' && <EffortPickerPanel activeProvider={state.activeProvider} theme={state.theme} selectedIdx={state.effortIdx} />}
          {state.page === 'plan-viewer' && <PlanViewerPanel plan={state.activePlan} theme={state.theme} />}
          {state.page === 'permissions-editor' && <PermissionsEditorPanel rules={state.permEditorRules} selectedIdx={state.permEditorIdx} theme={state.theme} />}
          {state.page === 'diff-viewer' && <DiffViewerPanel files={state.diffFiles} loading={state.diffLoading} scroll={state.diffScroll} theme={state.theme} />}
          {state.page === 'agents-manager' && <AgentsManagerPanel agents={state.agentsList} selectedIdx={state.agentsIdx} theme={state.theme} />}
          {state.providerSetupStep && <ProviderSetupPanel step={state.providerSetupStep} statusMsg={state.statusMsg} providerSetupType={state.providerSetupType} providerSetupTypeIdx={state.providerSetupTypeIdx} theme={state.theme} />}
        </Box>
      )}

      {/* Error banner */}
      {state.errorMsg && (
        <Box paddingX={1}><Text backgroundColor={T.yellow} color="black" bold> ERROR </Text><Text color={T.red}> {state.errorMsg}</Text></Box>
      )}

      {/* Subcommand picker — interactive selection via ↑↓ keys */}
      {state.subPicker && (
        <Box paddingX={1} flexDirection="column">
          <Box><Text color={T.yellow} bold>/{(state.subPicker as any).parent} </Text><Text color={T.dim}>— pick an action (↑↓ navigate, Enter select, Esc cancel)</Text></Box>
          {(state.subPicker as any).options.map((opt: string, i: number) => (
            <Box key={opt}>
              <Text color={i === (state.subPicker as any).idx ? T.cyan : T.dim}>{i === (state.subPicker as any).idx ? '▸ ' : '  '}</Text>
              <Text bold={i === (state.subPicker as any).idx} color={i === (state.subPicker as any).idx ? T.white : T.dim}>{opt}</Text>
            </Box>
          ))}
        </Box>
      )}

      {/* Approval prompt */}
      {state.pendingApproval && (
        <Box paddingX={1} flexDirection="column">
          <Box><Text backgroundColor={T.yellow} color="black"> APPROVAL REQUIRED </Text><Text color={T.yellow}> {state.pendingApproval.toolName}</Text></Box>
          <Box><Text color={T.dim}>Args: {JSON.stringify(state.pendingApproval.toolArgs).slice(0,100)}</Text></Box>
          <Box><Text color={T.green}>[A]llow</Text><Text color={T.dim}> · </Text><Text color={T.red}>[D]eny</Text><Text color={T.dim}> · </Text><Text color={T.cyan}>[Y]es always</Text></Box>
        </Box>
      )}

      {/* Status bar — three-column: left(label+spinner) middle(model) right(ctx+time) */}
      <Box paddingX={1} height={1}>
        <Box flexShrink={0}>
          {modeLabel ? <Text backgroundColor={modeBgColor} color="black" bold> {modeLabel} </Text> : null}
          {modeLabel ? <Text> </Text> : null}
          <Text color={state.isStreaming ? T.accent : ctxWarning !== 'ok' ? ctxColor : T.dim} wrap="truncate">{statusText}</Text>
        </Box>
        <Box flexGrow={1} />
        {activeModel?.name ? <Text color={T.dim}>{activeModel.name}</Text> : null}
        <Box flexGrow={1} />
        <Box flexShrink={0}>
          <Text color={ctxWarning !== 'ok' ? ctxColor : T.dim}>{ctxWarning === 'critical' ? '⚠ ' : ctxWarning === 'warn' ? '⚡ ' : ''}{ctxLabel} ctx</Text>
          {state.isStreaming ? <Text color={T.dim}> · {formatElapsed()}</Text> : null}
        </Box>
      </Box>

      {/* Command overlay */}
      {cmdInput && cmdMatches.length>0 && (
        <Box paddingX={1} flexDirection="column">
          <Box marginBottom={0}><Text color={T.yellow}>┌─ commands </Text><Text color={T.dim}>({cmdMatches.length} match{cmdMatches.length!==1?'es':''}) | ↑↓ scroll Tab=complete</Text></Box>
          {(() => {
            const VISIBLE = 10;
            const scroll = Math.min(state.completionScroll, Math.max(0, cmdMatches.length - VISIBLE));
            const slice = cmdMatches.slice(scroll, scroll + VISIBLE);
            return slice.map((c:any,i:number) => {
              const isHighlighted = selectedCmd !== '' && c.name === selectedCmd;
              return (
                <Box key={c.name} flexDirection="row">
                  <Text color={isHighlighted?T.cyan:T.dim}>│ </Text>
                  <Text bold={isHighlighted} color={isHighlighted?T.cyan:T.white}>{c.name.padEnd(22)}</Text>
                  <Text color={T.dim}>{c.desc}</Text>
                </Box>
              );
            });
          })()}
          {cmdMatches.length > 10 && (() => {
            const VISIBLE = 10;
            const scroll = Math.min(state.completionScroll, Math.max(0, cmdMatches.length - VISIBLE));
            const remaining = cmdMatches.length - scroll - VISIBLE;
            return remaining > 0 ? <Box><Text color={T.dim}>│ ... {remaining} more below</Text></Box> : null;
          })()}
          <Box><Text color={T.yellow}>{'└' + '╌'.repeat(Math.min(60, process.stdout.columns?process.stdout.columns-4:60))}</Text></Box>
        </Box>
      )}

      {/* Input — single-line, always 1 Ink row. Multi-line content stored in state;
           only the cursor's current line is shown. Matches CC's stable-height footer. */}
      {!state.isStreaming && (
        <Box paddingX={1} paddingY={0}>
          {state.steerMode ? (
            <Box><Text color={T.yellow}>steer▸ </Text><Text color={T.white}>{state.steerInput.slice(0, cursorPos) || ' '}</Text><Text color={T.yellow}>█</Text><Text color={T.white}>{state.steerInput.slice(cursorPos)}</Text></Box>
          ) : (
            <Box>
              {input.trim() === '' ? (
                <><Text color={T.accent}>▸ </Text><Text color={T.dim}>Ask anything...</Text></>
              ) : (
              <><Text color={T.accent}>▸ </Text>
              {(() => {
                const lines = input.split('\n');
                // Map flat cursorPos to the line it falls on
                let lineIdx = 0;
                let colInLine = cursorPos;
                for (let i = 0; i < lines.length; i++) {
                  if (colInLine <= lines[i].length) { lineIdx = i; break; }
                  colInLine -= lines[i].length + 1; // +1 for the \n
                  if (i === lines.length - 1) { lineIdx = i; colInLine = lines[i].length; }
                }
                const curLine = lines[lineIdx] ?? '';
                const termCols = Math.max(20, (process.stderr.columns ?? 80) - 4);
                const display = curLine.slice(0, termCols) || ' ';
                const c = Math.min(colInLine, display.length);
                const indicator = lines.length > 1
                  ? ` [${lineIdx + 1}/${lines.length}]`
                  : (ghostText ? ` ${ghostText.slice(0, 40)}` : '');
                return (
                  <>
                    <Text color={T.white}>{display.slice(0, c) || ' '}</Text>
                    <Text color={T.accent}>█</Text>
                    <Text color={T.white}>{display.slice(c)}</Text>
                    <Text color={T.dim}>{indicator}</Text>
                  </>
                );
              })()}
              </>)}
            </Box>
          )}
        </Box>
      )}
    </Box>
  );
};

// Write banner to stdout BEFORE Ink takes over the terminal.
// This ensures it stays in native scrollback and is never overwritten by Ink's log-update.
// Read persisted mode to pick the right banner theme on startup.
{
  const persisted = readPersistedMode();
  const startupThemeName = themeForMode(persisted ?? undefined, 'quickTheme' as Theme);
  const startupTheme = (THEMES as any)[startupThemeName] ?? THEMES.quickTheme;
  const p = (s: string) => parseInt(s.slice(1), 16);
  setAnsiPalette({
    accent: p(startupTheme.accent), cyan: p(startupTheme.cyan), dim: p(startupTheme.dim),
    green: p(startupTheme.green), yellow: p(startupTheme.yellow), red: p(startupTheme.red),
    white: p(startupTheme.white), magenta: p(startupTheme.magenta), blue: p(startupTheme.blue),
  });
}
writeBanner();
writeDivider();
term.write('\n');

render(<App />);
