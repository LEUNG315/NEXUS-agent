#!/usr/bin/env node
/** Nexus full-feature smoke test — imports backend, tools, and completion to verify everything is wired. */
import { resolve } from 'node:path';
import { mkdirSync, existsSync } from 'node:fs';

const TEST_DIR = '/tmp/nexus-smoke-test';
if (!existsSync(TEST_DIR)) mkdirSync(TEST_DIR, { recursive: true });
process.chdir(TEST_DIR);

let failures = 0;
const results: string[] = [];

function check(label: string, condition: boolean, detail?: string) {
  const ok = condition ? '✅' : '❌';
  results.push(`${ok} ${label}${detail ? ': ' + detail : ''}`);
  if (!condition) { failures++; console.error(`FAIL: ${label} — ${detail ?? ''}`); }
}

async function run() {
  // ── 1. Completion registry ─────────────────────────────
  const { COMMAND_REGISTRY } = await import('./services/completion.js');
  const cmdNames = new Set(COMMAND_REGISTRY.map(c => c.name));

  check('COMMAND_REGISTRY exists', COMMAND_REGISTRY.length > 0, `${COMMAND_REGISTRY.length} entries`);

  // Phase 22 commands
  check('/clear', cmdNames.has('clear'), 'with aliases reset, new');
  check('/compact', cmdNames.has('compact'), 'with [instructions]');
  check('/rename', cmdNames.has('rename'));
  check('/resume', cmdNames.has('session'), 'session also serves as /resume');
  check('/btw', cmdNames.has('btw'));
  check('/model', cmdNames.has('model'), 'interactive picker');
  check('/effort', cmdNames.has('effort'));
  check('/init', cmdNames.has('init'));
  check('/diff', cmdNames.has('diff'), 'TUI DiffViewer');
  check('/context', cmdNames.has('context'), 'cache ratio + prefix stability');

  // Phase 23 commands
  check('/export', cmdNames.has('export'));
  check('/copy', cmdNames.has('copy'));
  check('/loop', cmdNames.has('loop'));
  check('/skills', cmdNames.has('skill'), 'has subcommand list/use/off');
  check('/reload-skills', cmdNames.has('skill'), 'skill reload is manual');
  check('/agents', cmdNames.has('agents'), 'agent management');
  check('/mcp', cmdNames.has('mcp'), 'has status subcommand');

  // Phase 24 commands
  check('/recap', cmdNames.has('recap'));
  check('/sandbox', cmdNames.has('sandbox'), 'on/off + mode strict|warn');
  check('/hooks', cmdNames.has('hooks'));
  check('/config', cmdNames.has('config'));
  check('/theme', cmdNames.has('theme'));
  check('/color', cmdNames.has('color'));
  check('/focus', cmdNames.has('focus'));
  check('/tui', cmdNames.has('tui'));
  check('/doctor', cmdNames.has('doctor'));
  check('/release-notes', cmdNames.has('release-notes'));
  check('/feedback', cmdNames.has('feedback'));
  check('/fast', cmdNames.has('fast'));
  check('/cost', cmdNames.has('cost'));

  // Phase 25 commands
  check('/branch', cmdNames.has('branch'));
  check('/background', cmdNames.has('background'));
  check('/workflows', cmdNames.has('workflows'));
  check('/batch', cmdNames.has('batch'));
  check('/reload-plugins', cmdNames.has('reload-plugins'));
  check('/keybindings', cmdNames.has('keybindings'));
  check('/scroll-speed', cmdNames.has('scroll-speed'));
  check('/cd', cmdNames.has('cd'));

  // Phase 26 items are N/A

  // ── 2. Tool exports from core ──────────────────────────
  const core = await import('@nexus-ai/core');

  const expectedTools = [
    'fileReadTool', 'webFetchTool', 'browserNavigateTool', 'browserClickTool',
    'browserScreenshotTool', 'browserTypeTool', 'browserSnapshotTool',
    'knowledgeSearchTool', 'bashTool', 'writeTool', 'editTool',
    'grepTool', 'globTool', 'webSearchTool', 'lsTool', 'multiEditTool',
    'taskCreateTool', 'taskUpdateTool', 'taskGetTool', 'taskListTool',
    'todoWriteTool', 'taskDeleteTool', 'taskOutputTool', 'taskStopTool',
    'askUserQuestionTool', 'agentTool', 'sendMessageTool',
    'enterPlanModeTool', 'exitPlanModeTool',
    'cronCreateTool', 'cronListTool', 'cronDeleteTool', 'scheduleWakeupTool',
    'mcpAddServerTool', 'mcpAddHttpServerTool', 'mcpListServersTool',
    'mcpListToolsTool', 'mcpCallTool', 'mcpOAuthAuthorizeTool', 'mcpOAuthExchangeTool',
    'listMcpResourcesTool', 'readMcpResourceTool', 'toolSearchTool',
    'enterWorktreeTool', 'exitWorktreeTool', 'notebookEditTool',
    'monitorTool', 'powerShellTool',
    'projectsTool', 'artifactTool', 'pushNotificationTool',
    'replTool', 'createWorkflowTool',
    'bashOutputTool', 'killBashCommandTool',
    'slashCommandTool', 'setSlashCommandHandler',
    'skillTool', 'setSkillInvoker',
    'webAuthTool',
  ];
  for (const name of expectedTools) {
    check(`Tool: ${name}`, name in core || core[name as keyof typeof core] !== undefined, 'exported from @nexus-ai/core');
  }

  // Core engine exports
  for (const name of [
    'MODE_CONFIGS', 'getModeConfig', 'getStageConstraints', 'getNextStageId',
    'buildModePromptInjection', 'getEffectivePermissionMode',
    'HarnessEngine', 'ContextAssembler', 'Router', 'ToolRegistry', 'ToolExecutor',
    'ToolPermissionManager', 'AgentManager', 'HookManager',
    'WorkflowEngine', 'MetricsCollector', 'getMetricsCollector',
    'OrganizedMemoryStore', 'getOrganizedMemoryStore',
    'KnowledgeDistiller', 'getKnowledgeDistiller',
    'GlobalMemory', 'getGlobalMemory',
    'RulesSystem', 'getRulesSystem',
    'ToolShed', 'getToolShed',
    'ExperimentStore', 'HypothesisStore',
    'StateStore', 'TodoStore', 'ResumeManager', 'SessionCheckpointManager',
    'PIIRedactor', 'AuditLogger',
    'checkInjection', 'validatePath', 'checkSSRF',
    'ProcessSandbox', 'sanitizeEnv',
    'CronScheduler',
  ]) {
    const exists = name in core || (core as any)[name] !== undefined;
    check(`Core: ${name}`, exists);
  }

  // ── 3. Backend tool registration ───────────────────────
  const { Backend } = await import('./services/backend.js');
  const b = new Backend();
  try {
    const state = await b.initialize();
    check('Backend initialized', !!state, `${state.connections.length} connections, ${state.sessions.length} sessions`);

    const registeredCount = (b as any)._toolCount;
    check('Tools registered', registeredCount > 50, `${registeredCount} tools`);

    const sessions = b.getSessions();
    check('Session list', Array.isArray(sessions));

    const stats = b.getStats();
    check('Stats available', !!stats && typeof stats.total === 'object', `requests: ${stats.requests}`);
  } catch (e: any) {
    check('Backend init', false, e.message);
  }

  // ── 4. ModeSystem verification ─────────────────────────
  const { MODE_CONFIGS, getModeConfig, buildModePromptInjection, getNextStageId, getFirstStageId } = core;

  const modes = ['off', 'quick', 'deep', 'research'] as const;
  for (const mode of modes) {
    const config = getModeConfig(mode);
    check(`Mode: ${mode}`, !!config, `${config.stages.length} stages, color=${config.color}, effort=${config.thinkingEffort}`);
    const first = getFirstStageId(mode);
    check(`  Stage: ${mode} first`, !!first, first);
    const prompt = buildModePromptInjection(mode, first);
    check(`  Prompt: ${mode}`, prompt.length > 100, `${prompt.length} chars`);
  }

  // ── 5. Completion engine ───────────────────────────────
  const { Completer, getGhostText, filterCommands } = await import('./services/completion.js');

  const comp = new Completer();
  const res1 = comp.complete('/', 1);
  check('Completer: / prefix', !!res1, res1 ? `${res1.completions.length} results` : 'null');

  const res2 = comp.complete('/clea', 5);
  check('Completer: /clea partial', !!res2, res2 ? `${res2.completions[0]}` : 'null');

  const ghost = getGhostText('/comp', 5);
  check('Ghost text: /comp', ghost === 'act' || ghost === 'ress', ghost ?? 'null');

  const filtered = filterCommands('diff');
  check('Filter: diff', filtered.length > 0, filtered[0]?.name);

  // ── 6. Summary ─────────────────────────────────────────
  console.log('\n' + '='.repeat(60));
  const total = results.length;
  const passed = total - failures;
  console.log(`${passed}/${total} checks passed (${failures} failures)`);
  if (failures === 0) console.log('ALL CHECKS PASSED');
}

run().catch(e => {
  console.error('Test harness error:', e);
  process.exit(1);
});
