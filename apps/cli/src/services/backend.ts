// Backend service layer — wraps all Portable AI packages into a clean API for the TUI
import { resolve } from 'node:path';
import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { homedir } from 'node:os';
import {
  getDatabase, SessionRepository, MessageRepository, ProviderRepository, CredentialRepository, UsageRepository,
  Vault, FileStore, PathResolver,
} from '@nexus-ai/storage';
import {
  HarnessEngine, Router, ContextAssembler, UsageTracker,
  ProviderFactory, ToolExecutor, ToolRegistry, ToolPermissionManager,
  AgentManager, HookManager, SmartApproval,
  MemoryExtractor, getAuditLogger, PluginManager, getOutputStyleFilter,
  fileReadTool, webFetchTool, knowledgeSearchTool,
  browserNavigateTool, browserClickTool, browserScreenshotTool, browserTypeTool, browserSnapshotTool,
  bashTool, writeTool, editTool,
  grepTool, globTool, webSearchTool, setWebSearchConfigGetter,
  taskCreateTool, taskUpdateTool, taskGetTool, taskListTool, todoWriteTool, taskDeleteTool,
  askUserQuestionTool, agentTool,
  enterPlanModeTool, exitPlanModeTool,
  cronCreateTool, cronListTool, cronDeleteTool,
  scheduleWakeupTool, sendMessageTool, setAgentManagerForSendMessage,
  taskOutputTool, taskStopTool,
  notebookEditTool,
  enterWorktreeTool, exitWorktreeTool,
  monitorTool, powerShellTool,
  toolSearchTool, setToolSearchRegistry,
  listMcpResourcesTool, readMcpResourceTool,
  mcpAddServerTool, mcpListServersTool, mcpListToolsTool, mcpCallTool,
  mcpAddHttpServerTool, mcpOAuthAuthorizeTool, mcpOAuthExchangeTool,
  lsTool, multiEditTool,
  projectsTool, artifactTool, pushNotificationTool,
  replTool, createWorkflowTool,
  webAuthTool,
  bashOutputTool, killBashCommandTool,
  slashCommandTool, setSlashCommandHandler,
  skillTool, setSkillInvoker,
  WorkflowEngine, getMetricsCollector,
  getSessionCheckpointManager,
} from '@nexus-ai/core';
import {
  KnowledgeEngine, DocumentImporter, Chunker, Embedder, VectorStore, Retriever,
  MemoryEngine, SkillEngine,
  getSessionMemoryContext, updateSessionMemoryField,
} from '@nexus-ai/memory';
import {
  getTodoStore,
  getOrganizedMemoryStore,
  getKnowledgeDistiller,
  getGlobalMemory,
  getRulesSystem,
  getToolShed,
} from '@nexus-ai/core';
import type { MemoryFrontmatter, MemoryType, ToolShedEntry } from '@nexus-ai/core';
import {
  createDefaultProviderConnection, KNOWN_PROVIDERS,
  type ProviderConnection, type ApiKeyCredential, type ActiveProvider,
  type ChatRequest, type UnifiedMessage,
  type HarnessStreamEvent, type ChatSession, type KnowledgeDocument,
  type KnowledgeCitation, type SkillDefinition, type TokenUsage,
  type AgentConfig, type AgentEvent,
} from '@nexus-ai/shared';

const DATA_DIR = resolve(process.cwd(), '.nexus', 'data');
const CONFIG_DIR = resolve(process.cwd(), '.nexus', 'config');
const CONNECTIONS_PATH = resolve(CONFIG_DIR, 'connections.json');
const ACTIVE_PATH = resolve(CONFIG_DIR, 'active.json');

/** Read persisted system mode from active.json (for startup theme selection). */
export function readPersistedMode(): string | null {
  try {
    const raw = readFileSync(ACTIVE_PATH, 'utf-8');
    const obj = JSON.parse(raw);
    return obj.systemMode ?? null;
  } catch { return null; }
}

/** Write system mode to active.json so next startup uses the matching theme. */
export function writePersistedMode(mode: string): void {
  try {
    let obj: Record<string, unknown> = {};
    try { obj = JSON.parse(readFileSync(ACTIVE_PATH, 'utf-8')); } catch { /* OK */ }
    obj.systemMode = mode;
    writeFileSync(ACTIVE_PATH, JSON.stringify(obj, null, 2) + '\n', 'utf-8');
  } catch { /* OK */ }
}

export interface BackendState {
  connections: ProviderConnection[];
  credentials: ApiKeyCredential[];
  sessions: ChatSession[];
  activeSessionId: string | null;
  activeProvider: ActiveProvider | null;
  activeSkillId: string | null;
  vaultLocked: boolean;
  vaultExists: boolean;
  messages: UnifiedMessage[];
  claudeMdContent: string | null;
}

// ── Config loader (reads ~/.nexus/config.json on first call, caches result) ─
let _configCache: Record<string, string> | null = null;

function _loadConfig(key: string): string | undefined {
  if (_configCache === null) {
    try {
      const configPath = resolve(homedir(), '.nexus', 'config.json');
      if (existsSync(configPath)) {
        _configCache = JSON.parse(readFileSync(configPath, 'utf-8'));
      }
    } catch { /* ignore parse errors */ }
    if (!_configCache) _configCache = {};
  }
  return _configCache[key] || undefined;
}

export class Backend {
  vault!: Vault;
  sessionRepo!: SessionRepository;
  messageRepo!: MessageRepository;
  providerRepo!: ProviderRepository;
  credentialRepo!: CredentialRepository;
  usageRepo!: UsageRepository;
  engine!: HarnessEngine;
  router!: Router;
  usageTracker!: UsageTracker;
  knowledgeEngine!: KnowledgeEngine;
  memoryEngine!: MemoryEngine;
  skillEngine!: SkillEngine;
  pluginManager!: PluginManager;
  agentManager!: AgentManager;
  hookManager!: HookManager;
  approval!: SmartApproval;
  toolPermManager!: ToolPermissionManager;
  memoryExtractor!: MemoryExtractor;

  private pathResolver!: PathResolver;

  connections: ProviderConnection[] = [];
  credentials: ApiKeyCredential[] = [];
  activeSessionId: string | null = null;
  activeProvider: ActiveProvider | null = null;
  activeSkillId: string | null = null;
  claudeMdContent: string | null = null;
  profile: { userAlias?: string; assistantAlias?: string } = {};
  /** SessionStart hook additionalContext — injected into system prompt (CC parity). */
  _sessionStartContext: string | undefined;
  /** AutoDream idle timer — automatically consolidates memories after inactivity. */
  private _autoDreamTimer: ReturnType<typeof setTimeout> | null = null;
  private _autoDreamEnabled = false;
  private _autoDreamIdleMs = 5 * 60 * 1000; // 5 minutes idle → auto-consolidate
  /** TUI slash command handler — set by app.tsx after init. */
  private _tuiSlashHandler: ((cmd: string) => Promise<string>) | null = null;

  /** Register the TUI's slash command handler so the SlashCommand tool works. */
  setSlashHandler(handler: (cmd: string) => Promise<string>): void {
    this._tuiSlashHandler = handler;
  }

  /** Enable/disable AutoDream automatic consolidation during idle periods. */
  setAutoDream(enabled: boolean, idleMs?: number): string {
    this._autoDreamEnabled = enabled;
    if (idleMs) this._autoDreamIdleMs = idleMs;
    if (enabled) {
      this._scheduleAutoDream();
      return `AutoDream enabled (consolidates after ${this._autoDreamIdleMs / 60000}m idle).`;
    } else {
      this._cancelAutoDream();
      return 'AutoDream disabled.';
    }
  }

  private _scheduleAutoDream(): void {
    this._cancelAutoDream();
    if (!this._autoDreamEnabled) return;
    this._autoDreamTimer = setTimeout(async () => {
      try {
        const result = getOrganizedMemoryStore().consolidate();
        if (result.merged > 0 || result.replaced > 0 || result.pruned > 0) {
          getAuditLogger().log({
            ts: new Date().toISOString(),
            event: 'session',
            toolName: 'AUTODREAM',
            toolResult: `auto-consolidation: merged=${result.merged} replaced=${result.replaced} pruned=${result.pruned}`,
            sessionId: this.activeSessionId ?? undefined,
          });
        }
      } catch { /* silent */ }
    }, this._autoDreamIdleMs);
  }

  private _cancelAutoDream(): void {
    if (this._autoDreamTimer) { clearTimeout(this._autoDreamTimer); this._autoDreamTimer = null; }
  }

  async initialize(): Promise<BackendState> {
    // Dirs
    for (const d of [DATA_DIR, CONFIG_DIR, resolve(DATA_DIR, 'knowledge', 'documents')]) {
      if (!existsSync(d)) mkdirSync(d, { recursive: true });
    }

    this.pathResolver = new PathResolver(DATA_DIR);
    this.pathResolver.ensureDirectories();

    const db = getDatabase(this.pathResolver.getDbPath());
    this.sessionRepo = new SessionRepository();
    this.messageRepo = new MessageRepository();
    this.providerRepo = new ProviderRepository();
    this.credentialRepo = new CredentialRepository();
    this.usageRepo = new UsageRepository();

    const fileStore = new FileStore();
    this.vault = new Vault(fileStore);

    const providerFactory = new ProviderFactory();
    const contextAssembler = new ContextAssembler();
    this.contextAssembler = contextAssembler;
    this.router = new Router();
    this.router.setStrategy('smart');
    this.usageTracker = new UsageTracker();

    const toolRegistry = new ToolRegistry();
    this._toolRegistry = toolRegistry;

    // ── Register ALL tools ────────────────────────────────
    // Core tools
    toolRegistry.register(fileReadTool);
    toolRegistry.register(webFetchTool);
    // Browser tools (Phase 13 — Playwright-based)
    toolRegistry.register(browserNavigateTool);
    toolRegistry.register(browserClickTool);
    toolRegistry.register(browserScreenshotTool);
    toolRegistry.register(browserTypeTool);
    toolRegistry.register(browserSnapshotTool);
    toolRegistry.register(knowledgeSearchTool);
    toolRegistry.register(bashTool);
    toolRegistry.register(writeTool);
    toolRegistry.register(editTool);
    toolRegistry.register(grepTool);
    toolRegistry.register(globTool);
    toolRegistry.register(webSearchTool);
    // ── Web search API config from env vars or ~/.nexus/config.json ─
    setWebSearchConfigGetter(() => {
      const serperKey = process.env.SERPER_API_KEY ?? _loadConfig('serperApiKey');
      if (serperKey) {
        return { apiKey: serperKey, endpoint: 'https://google.serper.dev/search' };
      }
      const braveKey = process.env.BRAVE_API_KEY ?? _loadConfig('braveApiKey');
      if (braveKey) {
        return { apiKey: braveKey, endpoint: 'https://api.search.brave.com/res/v1/web/search' };
      }
      const googleKey = process.env.GOOGLE_API_KEY ?? _loadConfig('googleApiKey');
      const googleCse = process.env.GOOGLE_CSE_ID ?? _loadConfig('googleCseId');
      if (googleKey && googleCse) {
        return { apiKey: googleKey, endpoint: `https://www.googleapis.com/customsearch/v1?key=${googleKey}&cx=${googleCse}` };
      }
      return null;
    });
    // Task tools
    toolRegistry.register(taskCreateTool);
    toolRegistry.register(taskUpdateTool);
    toolRegistry.register(taskGetTool);
    toolRegistry.register(taskListTool);
    toolRegistry.register(todoWriteTool);
    toolRegistry.register(taskDeleteTool);
    toolRegistry.register(taskOutputTool);
    toolRegistry.register(taskStopTool);
    // Agent + interaction
    toolRegistry.register(askUserQuestionTool);
    toolRegistry.register(agentTool);
    toolRegistry.register(sendMessageTool);
    // Plan mode
    toolRegistry.register(enterPlanModeTool);
    toolRegistry.register(exitPlanModeTool);
    // Cron
    toolRegistry.register(cronCreateTool);
    toolRegistry.register(cronListTool);
    toolRegistry.register(cronDeleteTool);
    toolRegistry.register(scheduleWakeupTool);
    // MCP
    toolRegistry.register(mcpAddServerTool);
    toolRegistry.register(mcpAddHttpServerTool);
    toolRegistry.register(mcpListServersTool);
    toolRegistry.register(mcpListToolsTool);
    toolRegistry.register(mcpCallTool);
    toolRegistry.register(mcpOAuthAuthorizeTool);
    toolRegistry.register(mcpOAuthExchangeTool);
    toolRegistry.register(listMcpResourcesTool);
    toolRegistry.register(readMcpResourceTool);
    toolRegistry.register(toolSearchTool);
    // Worktree
    toolRegistry.register(enterWorktreeTool);
    toolRegistry.register(exitWorktreeTool);
    // Other
    toolRegistry.register(notebookEditTool);
    toolRegistry.register(monitorTool);
    toolRegistry.register(powerShellTool);
    // LS + Multi-edit
    toolRegistry.register(lsTool);
    toolRegistry.register(multiEditTool);
    // CC-parity tools (Phase 19)
    toolRegistry.register(projectsTool);
    toolRegistry.register(artifactTool);
    toolRegistry.register(pushNotificationTool);
    // REPL tool (Phase 20)
    toolRegistry.register(replTool);
    // Bash output + kill (Phase 23)
    toolRegistry.register(bashOutputTool);
    toolRegistry.register(killBashCommandTool);
    // SlashCommand + Skill tools (Phase 23)
    toolRegistry.register(slashCommandTool);
    toolRegistry.register(skillTool);
    // WebAuth tool (Phase 25)
    toolRegistry.register(webAuthTool);
    // Workflow tool (Phase 20 — wrap WorkflowEngine)
    toolRegistry.register(createWorkflowTool(() => this._workflowEngine!));

    // ── Tool aliases ───────────────────────────────────
    toolRegistry.addAlias('read-file', 'file-read');
    toolRegistry.addAlias('read', 'file-read');
    toolRegistry.addAlias('Read', 'file-read');
    toolRegistry.addAlias('Edit', 'edit');
    toolRegistry.addAlias('Write', 'write');
    toolRegistry.addAlias('Grep', 'grep');
    toolRegistry.addAlias('Glob', 'glob');
    toolRegistry.addAlias('LS', 'ls');
    toolRegistry.addAlias('Bash', 'bash');
    toolRegistry.addAlias('web_fetch', 'web-fetch');
    toolRegistry.addAlias('web_search', 'web-search');
    toolRegistry.addAlias('fetch_web', 'web-fetch');

    // Set registry for ToolSearch
    setToolSearchRegistry(toolRegistry);
    this._toolCount = toolRegistry.list().length;

    this.approval = new SmartApproval();
    this.toolPermManager = new ToolPermissionManager();
    this.memoryExtractor = new MemoryExtractor();

    // Hook manager (must be created before ToolExecutor for PreToolUse enforcement)
    this.hookManager = new HookManager();
    this.hookManager.loadConfig(resolve(process.cwd(), '.nexus', 'hooks.json'));

    const toolExecutor = new ToolExecutor(toolRegistry, this.toolPermManager, undefined, {
      onEdit: (filePath: string) => this.recordEdit(filePath),
      hookManager: this.hookManager,
    });

    this.engine = new HarnessEngine(
      providerFactory, contextAssembler, this.router, this.usageTracker, toolExecutor,
      undefined, // confirmationHandler — wired by TUI
      this.hookManager,
    );

    // WorkflowEngine for the Workflow tool (Phase 20)
    this._workflowEngine = new WorkflowEngine(this.engine);

    const documentImporter = new DocumentImporter();
    const chunker = new Chunker();
    const vectorStore = new VectorStore();
    const embedder = new Embedder({ apiKey: '', model: 'text-embedding-3-small' });
    const retriever = new Retriever();
    this.knowledgeEngine = new KnowledgeEngine(documentImporter, chunker, embedder, vectorStore, retriever);
    this.memoryEngine = new MemoryEngine();
    this.skillEngine = new SkillEngine();

    // ── KnowledgeBus: lazy-init unified knowledge bus (L1-L4) ─
    try {
      // @ts-expect-error — @nexus-ai/rag is optional, built separately
      const rag = await import('@nexus-ai/rag');
      rag.setKnowledgeBus(new rag.KnowledgeBus({ persistPath: resolve(DATA_DIR, 'knowledge-bus.json'), maxEntries: 50000 }));
    } catch { /* @nexus-ai/rag package not yet built — skip */ }

    // ── Plugin system ────────────────────────────────────
    this.pluginManager = new PluginManager();
    this.pluginManager.setToolRegistry(toolRegistry);
    this.pluginManager.setHookManager(this.hookManager);
    this.pluginManager.discoverPlugins().then(async (manifests) => {
      const loaded: string[] = [];
      const failed: string[] = [];
      for (const m of manifests) {
        try {
          const ok = await this.pluginManager.loadPlugin(m);
          if (ok) {
            loaded.push(m.name);
            // Auto-register plugin tools into ToolRegistry
            if (m.tools && m.tools.length > 0) {
              const count = toolRegistry.registerPluginTools(m.id, m.tools);
              if (count > 0) console.log(`[nexus] plugin "${m.name}": ${count} tool(s) registered`);
            }
            // Auto-register plugin commands into COMMAND_REGISTRY
            if (m.commands && m.commands.length > 0) {
              for (const cmd of m.commands) {
                try {
                  const { COMMAND_REGISTRY } = await import('./completion.js');
                  if (!COMMAND_REGISTRY.find(c => c.name === cmd.name)) {
                    COMMAND_REGISTRY.push({ name: cmd.name, description: cmd.description ?? `Plugin: ${m.name}` });
                  }
                } catch { /* best-effort */ }
              }
            }
            // Auto-register plugin agents
            if (m.agents && m.agents.length > 0) {
              for (const agent of m.agents) {
                try {
                  const promptContent = existsSync(agent.prompt) ? readFileSync(agent.prompt, 'utf-8') : agent.prompt;
                  if (promptContent) {
                    this.agentManager.registerCustomAgent(m.id, agent.name, agent.model ?? 'sonnet', agent.tools ?? [], promptContent);
                  }
                } catch { /* best-effort */ }
              }
            }
          } else {
            failed.push(m.name);
          }
        } catch {
          failed.push(m.name);
        }
      }
      if (loaded.length > 0) console.log(`[nexus] plugins loaded: ${loaded.join(', ')}`);
      if (failed.length > 0) console.warn(`[nexus] plugins failed to load: ${failed.join(', ')}`);
    });

    this.agentManager = new AgentManager(this.hookManager);
    setAgentManagerForSendMessage(this.agentManager);


    // Wire slash command handler for SlashCommand tool (Phase 23)
    // The TUI layer (app.tsx) overrides this via setSlashHandler() after init
    setSlashCommandHandler(async (cmd: string) => {
      // Delegate to the TUI-registered handler if available
      if (this._tuiSlashHandler) return this._tuiSlashHandler(cmd);
      return `Unknown slash command: ${cmd}. Slash commands are handled by the TUI layer.`;
    });

    // Wire skill invoker for Skill tool (Phase 23)
    setSkillInvoker(async (skillId: string, _args: Record<string, unknown>) => {
      const skill = this.skillEngine.getSkill(skillId);
      if (!skill) return `Skill "${skillId}" not found.`;
      const rendered = this.skillEngine.renderPrompt(skillId, {});
      if (rendered) {
        this.activeSkillId = skillId;
        return `Skill "${skill.name}" activated:\n${rendered.template.slice(0, 500)}`;
      }
      return `Skill "${skill.name}" activated (no prompt template).`;
    });

    this.connections = this.loadConnections();
    this.credentials = this.credentialRepo.listAll();

    if (this.connections.length === 0) {
      for (const known of KNOWN_PROVIDERS) {
        const config = createDefaultProviderConnection(known.type);
        config.enabled = false;
        this.connections.push(config);
        this.connections = [...this.connections];
        this.providerRepo.create(config);
      }
      this.saveConnections();
    } else {
      for (const c of this.connections) {
        if (!this.providerRepo.getById(c.id)) this.providerRepo.create(c);
      }
    }

    // Sync credentials from DB

    // ── Register model pricing with UsageTracker ────────────────
    for (const conn of this.connections) {
      // If models have no pricing, try OpenRouter lookup
      const needsPricing = conn.models.every(m => m.pricing.inputPer1k === 0 && m.pricing.outputPer1k === 0);
      if (needsPricing && conn.models.length > 0) {
        this.fetchPricingFromOpenRouter(conn.models).catch(() => {});
      }
      for (const model of conn.models) {
        this.usageTracker.registerModel(conn.id, model);
      }
    }
    for (const cred of this.credentials) {
      if (!this.credentialRepo.getById(cred.id)) this.credentialRepo.create(cred);
    }

    // Load active provider
    this.activeProvider = this.loadActive();

    // Auto-select first enabled connection
    if (!this.activeProvider) {
      const enabled = this.connections.filter(c => c.enabled);
      if (enabled.length > 0) {
        const conn = enabled[0];
        const connCreds = this.credentials.filter(cr => cr.connectionId === conn.id);
        this.activeProvider = {
          connectionId: conn.id,
          credentialId: connCreds[0]?.id ?? '',
          modelId: conn.models[0]?.id ?? '',
        };
        this.saveActive();
      }
    }

    // Load NEXUS.md (with CLAUDE.md fallback)
    this.loadClaudeMd();

    // Load profile (nicknames etc.)
    this.loadProfile();

    // Auto-unlock vault (empty password = plaintext storage, no startup prompt)
    try { await this.vault.unlock(''); } catch {}

    const vaultPath = resolve(process.cwd(), '.nexus', 'config', 'vault.enc');
    const vaultExists = existsSync(vaultPath);

    return {
      connections: this.connections,
      credentials: this.credentials,
      sessions: this.sessionRepo.list(),
      activeSessionId: this.activeSessionId,
      activeProvider: this.activeProvider,
      activeSkillId: null,
      vaultLocked: false,
      vaultExists,
      messages: [],
      claudeMdContent: this.claudeMdContent,
    };
  }

  async *chat(message: string, opts?: { planMode?: boolean }): AsyncGenerator<HarnessStreamEvent> {
    if (!this.activeProvider) throw new Error('No active provider set');

    if (!this.activeSessionId) {
      const now = new Date().toISOString();
      const session: ChatSession = {
        id: crypto.randomUUID(),
        title: message.replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 50) + (message.length > 50 ? '...' : ''),
        providerId: this.activeProvider.connectionId,
        modelId: this.activeProvider.modelId,
        messageCount: 0,
        createdAt: now, updatedAt: now,
      };
      this.sessionRepo.create(session);
      this.activeSessionId = session.id;

      // Fire SessionStart hooks (first message in new session = session start)
      this.fireSessionStartHooks().catch(() => { /* non-blocking */ });
    }

    const existingMessages = this.messageRepo.getBySession(this.activeSessionId);

    // Reset AutoDream idle timer on user activity
    this._scheduleAutoDream();

    // Inject system-reminders into user message (CC pattern: preserves prompt cache)
    const reminders = this.buildSystemReminders();
    const content = reminders.length > 0
      ? message + '\n\n<system-reminder>\n' + reminders.join('\n') + '\n</system-reminder>'
      : message;

    const userMsg: UnifiedMessage = {
      id: crypto.randomUUID(),
      sessionId: this.activeSessionId,
      role: 'user',
      content,
      createdAt: new Date().toISOString(),
    };
    this.messageRepo.add(userMsg);

    // Auto-create session checkpoint before each message
    getSessionCheckpointManager().create(this.activeSessionId!, existingMessages.length + 1);

    const request: ChatRequest = {
      sessionId: this.activeSessionId,
      messages: [...existingMessages, userMsg],
      providerId: this.activeProvider.connectionId,
      modelId: this.activeProvider.modelId,
      credentialId: this.activeProvider.credentialId,
      planMode: opts?.planMode,
      effort: this.activeProvider.effort,
      thinkingBudget: this.activeProvider.thinkingBudget,
    };

    if (this.activeSkillId) {
      const rendered = this.skillEngine.renderPrompt(this.activeSkillId, {});
      if (rendered) request.skillPrompt = rendered.template;
    }

    // L1: NEXUS.md from merged priority sources
    if (this.claudeMdContent) {
      request.systemPrompt = this.claudeMdContent;
    }

    // L3: Session memory context (zero API calls)
    const sessionMemCtx = getSessionMemoryContext(this.activeSessionId);
    if (sessionMemCtx) {
      request.memoryContext = sessionMemCtx;
    }

    // L3.5: Rules system (CC: ~/.claude/rules/*.md and .claude/rules/*.md)
    const rulesCtx = getRulesSystem().getContextForPrompt();
    if (rulesCtx) {
      const existing = request.memoryContext ?? '';
      request.memoryContext = existing
        ? `${existing}\n\n${rulesCtx}`
        : rulesCtx;
    }

    // L4: Consolidated cross-session memory (cached, persistent)
    const consolidatedMem = this.memoryEngine.readConsolidatedMemory();
    if (consolidatedMem) {
      const existing = request.memoryContext ?? '';
      request.memoryContext = existing
        ? `${existing}\n\n<!-- consolidated memory -->\n${consolidatedMem.slice(0, 1500)}`
        : consolidatedMem.slice(0, 1500);
    }

    // L4: Organized memory store (CC-style frontmatter files: user/project/feedback/reference)
    const organizedCtx = getOrganizedMemoryStore().getContextForPrompt();
    if (organizedCtx) {
      const existing = request.memoryContext ?? '';
      request.memoryContext = existing
        ? `${existing}\n\n${organizedCtx}`
        : organizedCtx;
    }

    // L4: Global cross-project impressions (low weight)
    const globalCtx = getGlobalMemory().getContextForPrompt(3);
    if (globalCtx) {
      const existing = request.memoryContext ?? '';
      request.memoryContext = existing
        ? `${existing}\n\n${globalCtx}`
        : globalCtx;
    }

    // L4: Todo list context (persisted task state across sessions)
    const todoCtx = getTodoStore().getContext();
    if (todoCtx) {
      request.todoContext = todoCtx;
    }

    let fullContent = '';
    let toolResults: Array<{ toolName: string; output: string; error?: string }> = [];
    const styleFilter = getOutputStyleFilter();
    for await (const event of this.engine.processStream(
      request,
      this.connections,
      (credId) => this.getApiKey(credId),
    )) {
      // ── Apply hard output style filter on every text delta ──
      if (event.type === 'text-delta') {
        const filtered = styleFilter.filterDelta(event.content);
        fullContent += filtered;
        yield { ...event, content: filtered };
        continue;
      }
      if (event.type === 'tool-result') {
        const toolName = request.tools?.find(t => t.name === event.result.toolCallId)?.name ?? 'tool';
        toolResults.push({ toolName, output: event.result.output ?? '', error: event.result.error });
        // Feed into ToolShed for gap detection (Phase 20)
        getToolShed().recordToolCall(toolName, event.result.output ?? '');
        // Audit log tool calls
        getAuditLogger().logToolCall(toolName, {} as Record<string, unknown>, event.result.output ?? '', event.result.error ? 'error' : 'success', this.activeSessionId ?? undefined);
      }
      if (event.type === 'done') {
        // ── Full-message style filter audit (jargon replacement, filler detection) ──
        if (fullContent) {
          const { filtered, warnings } = styleFilter.filter(fullContent);
          if (warnings.length > 0) {
            // Log style warnings to audit for observability
            for (const w of warnings) {
              getAuditLogger().logError('STYLE_WARNING', 'output-filter', w, this.activeSessionId ?? undefined);
            }
          }
          if (filtered !== fullContent) {
            fullContent = filtered;
          }
          // Save the assistant message
          this.messageRepo.add({
            id: crypto.randomUUID(),
            sessionId: this.activeSessionId,
            role: 'assistant',
            content: fullContent,
            tokenUsage: event.usage,
            createdAt: new Date().toISOString(),
          });
        }
        // Auto-extract and store memories
        this.autoStoreMemories(fullContent, toolResults);
        // Distill knowledge from response
        this.distillKnowledge(fullContent);
        // Update session memory (decisions, status)
        this.updateSessionMemoryFromResponse(fullContent, toolResults);
        // Audit log API call
        getAuditLogger().logApiCall(this.activeProvider?.connectionId ?? '', this.activeProvider?.modelId ?? '', event.usage?.totalTokens ?? 0, 0, this.activeSessionId ?? undefined);
        // Track cache hit ratio for adaptive compaction threshold
        if (event.usage?.cacheReadTokens !== undefined) {
          const totalInput = (event.usage.inputTokens ?? 0) + (event.usage.cacheReadTokens ?? 0);
          const ratio = totalInput > 0 ? event.usage.cacheReadTokens / totalInput : 0.5;
          this.contextAssembler.setCacheHitRatio(ratio);
        }
      }
      yield event;
    }
  }

  getMessages(): UnifiedMessage[] {
    if (!this.activeSessionId) return [];
    return this.messageRepo.getBySession(this.activeSessionId);
  }

  /** Count of registered built-in tools (for /context display). */
  getRegisteredToolCount(): number {
    return this._toolCount;
  }
  private _toolCount = 0;

  /** Propagate mode+stage to the engine for tool filtering and model binding. */
  setSystemMode(mode: import('@nexus-ai/core').SystemMode, stageId?: string): void {
    (this as any)._systemMode = mode;
    (this as any)._currentStage = stageId;
    this.engine.setSystemMode(mode, stageId);
  }

  getSessions(): ChatSession[] {
    return this.sessionRepo.list();
  }

  switchSession(id: string): UnifiedMessage[] {
    const s = this.sessionRepo.getById(id);
    if (!s) throw new Error('Session not found');
    this.activeSessionId = s.id;
    // Rehydrate plan steps as todos (SessionStart bridge)
    this._rehydratePlanToTodos();
    return this.messageRepo.getBySession(id);
  }

  createSession(title?: string): ChatSession {
    const now = new Date().toISOString();
    const s: ChatSession = {
      id: crypto.randomUUID(),
      title: (title || 'New Session').replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 50),
      providerId: this.activeProvider?.connectionId ?? 'none',
      modelId: this.activeProvider?.modelId ?? 'unknown',
      messageCount: 0, createdAt: now, updatedAt: now,
    };
    this.sessionRepo.create(s);
    this.activeSessionId = s.id;
    // Rehydrate plan steps as todos (SessionStart bridge)
    this._rehydratePlanToTodos();
    return s;
  }

  /** SessionStart bridge: sync active plan steps to todo list for cross-session continuity. */
  private _rehydratePlanToTodos(): void {
    try {
      const todoStore = getTodoStore();
      const plan = todoStore.state.getActivePlan();
      if (!plan || plan.status === 'completed' || plan.status === 'rejected') return;
      for (const step of plan.steps) {
        if (step.status === 'completed') continue;
        todoStore.syncPlanStepToTodo(step.id);
      }
    } catch { /* silent — plan/todo rehydration is best-effort */ }
  }

  deleteSession(id: string): void {
    this.messageRepo.deleteBySession(id);
    this.sessionRepo.delete(id);
    if (this.activeSessionId === id) this.activeSessionId = null;
  }

  renameSession(name: string): string {
    if (!this.activeSessionId) throw new Error('No active session.');
    const safe = name.replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 50);
    const s = this.sessionRepo.update(this.activeSessionId, { title: safe });
    if (!s) throw new Error('Session not found.');
    return s.title;
  }

  forkSession(name?: string): ChatSession {
    if (!this.activeSessionId) throw new Error('No active session to fork.');
    const msgs = this.messageRepo.getBySession(this.activeSessionId);
    const newSession = this.createSession(name || `Fork of session`);
    for (const msg of msgs) {
      this.messageRepo.add({ ...msg, id: crypto.randomUUID(), sessionId: newSession.id });
    }
    this.switchSession(newSession.id);
    return newSession;
  }

  // ── Connection management ─────────────────────

  addConnection(type: string): ProviderConnection {
    const config = createDefaultProviderConnection(type as ProviderConnection['type']);
    config.enabled = true;
    this.connections.push(config);
    this.connections = [...this.connections];
    this.providerRepo.create(config);
    this.saveConnections();
    if (!this.activeProvider) {
      this.activeProvider = {
        connectionId: config.id,
        credentialId: '',
        modelId: config.models[0]?.id ?? '',
      };
      this.saveActive();
    }
    return config;
  }

  // ── One-step add: connection + credential + active ──

  /** Auto-detect available models from a provider's API endpoint.
   *  Parses pricing from the response if the provider includes it
   *  (OpenRouter, some proxies), otherwise leaves pricing as 0. */
  async fetchModels(url: string, apiKey: string, type: string): Promise<Array<{ id: string; name: string; contextWindow: number; maxOutputTokens: number; supportsVision: boolean; supportsTools: boolean; tier: import('@nexus-ai/shared').ModelTier; pricing: { inputPer1k: number; outputPer1k: number } }>> {
    const baseUrl = url.replace(/\/+$/, '');
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (type === 'anthropic') {
      headers['x-api-key'] = apiKey;
      headers['anthropic-version'] = '2023-06-01';
    } else {
      headers['Authorization'] = `Bearer ${apiKey}`;
    }

    let modelsUrl: string;
    if (type === 'anthropic') {
      modelsUrl = `${baseUrl}/models?limit=100`;
    } else if (type === 'gemini') {
      modelsUrl = `${baseUrl.replace(/\/v1.*$/, '')}/v1beta/models?key=${encodeURIComponent(apiKey)}`;
    } else {
      modelsUrl = `${baseUrl}/models`;
    }

    const resp = await fetch(modelsUrl, { headers, signal: AbortSignal.timeout(10000) });
    if (!resp.ok) return [];
    const data = await resp.json() as any;

    // ── Parse response ──────────────────────────────
    const rawList: any[] = data?.data ?? data?.models ?? [];
    if (!Array.isArray(rawList) || rawList.length === 0) return [];

    return rawList.map((m: any) => {
      // ID: data[].id or data[].name or flat string
      const id = typeof m === 'string' ? m : (m.id ?? m.name ?? m.model ?? '');
      // Name: m.name (or same as id)
      const name = typeof m === 'string' ? m : (m.name ?? id);
      // Context window: m.context_window or m.contextWindow or m.max_tokens
      const ctx = m.context_window ?? m.contextWindow ?? m.context_length ?? m.max_tokens ?? 128000;
      // Output cap: m.max_output_tokens or m.maxOutputTokens or m.output_limit
      const out = m.max_output_tokens ?? m.maxOutputTokens ?? m.top_provider?.max_completion_tokens ?? 16384;
      // Vision: m.supports_vision or m.supportsVision or m.capabilities?.vision
      const vision = m.supportsVision ?? m.supports_vision ?? m.capabilities?.includes?.('vision') ?? (m.modalities?.includes?.('image') ?? true);
      // Tools: most models support tools, only very old ones don't
      const tools = m.supportsTools ?? m.supports_tools ?? m.capabilities?.includes?.('tools') ?? true;
      // Tier: m.tier or derived from context size
      const tier = (m.tier ?? (ctx >= 200000 ? 'capable' : ctx >= 100000 ? 'balanced' : 'fast')) as any;

      // ── Parse pricing from API response ─────────────
      // OpenRouter: `pricing.prompt`, `pricing.completion` (per-token, need ×1000)
      // Some proxies: `pricing.input`, `pricing.output` or `input_price`, `output_price`
      // DeepSeek/OpenAI official: no pricing in models endpoint — stays 0
      let inputPer1k = 0;
      let outputPer1k = 0;
      const pr = m.pricing;
      if (pr) {
        // OpenRouter format: per-token floats, convert to per-1K
        if (typeof pr.prompt === 'string') inputPer1k = parseFloat(pr.prompt) * 1000;
        else if (typeof pr.prompt === 'number') inputPer1k = pr.prompt * 1000;
        if (typeof pr.completion === 'string') outputPer1k = parseFloat(pr.completion) * 1000;
        else if (typeof pr.completion === 'number') outputPer1k = pr.completion * 1000;
        // Per-1K float format
        if (inputPer1k === 0 && (typeof pr.input === 'number' || typeof pr.inputPer1k === 'number')) inputPer1k = (pr.input ?? pr.inputPer1k) as number;
        if (outputPer1k === 0 && (typeof pr.output === 'number' || typeof pr.outputPer1k === 'number')) outputPer1k = (pr.output ?? pr.outputPer1k) as number;
        // String format
        if (inputPer1k === 0 && typeof pr.input === 'string') inputPer1k = parseFloat(pr.input);
        if (outputPer1k === 0 && typeof pr.output === 'string') outputPer1k = parseFloat(pr.output);
        // OpenRouter top_provider fallback
        const tp = m.top_provider;
        if (inputPer1k === 0 && tp?.pricing?.prompt) {
          inputPer1k = (typeof tp.pricing.prompt === 'string' ? parseFloat(tp.pricing.prompt) : tp.pricing.prompt) * 1000;
          outputPer1k = (typeof tp.pricing.completion === 'string' ? parseFloat(tp.pricing.completion) : tp.pricing.completion) * 1000;
        }
      }

      return { id, name, contextWindow: ctx, maxOutputTokens: out, supportsVision: vision, supportsTools: tools, tier, pricing: { inputPer1k, outputPer1k } };
    }).filter((m: { id: string }) => m.id && m.id.length > 0 && !m.id.startsWith('dall-e') && !m.id.startsWith('tts-') && !m.id.startsWith('whisper') && !m.id.includes('embedding') && !m.id.includes('moderation'));
  }

  /** Fallback: fetch pricing from OpenRouter's public models endpoint.
   *  Only called when the provider's own API didn't return pricing info. */
  private async fetchPricingFromOpenRouter(models: Array<{ id: string; pricing: { inputPer1k: number; outputPer1k: number } }>): Promise<void> {
    try {
      const resp = await fetch('https://openrouter.ai/api/v1/models', { signal: AbortSignal.timeout(8000) });
      if (!resp.ok) return;
      const data = await resp.json() as any;
      const orModels: any[] = data?.data ?? [];
      if (!Array.isArray(orModels)) return;

      for (const m of models) {
        if (m.pricing.inputPer1k > 0) continue; // already has pricing
        // Match by model ID
        const match = orModels.find((orm: any) =>
          orm.id === m.id ||
          orm.slug === m.id ||
          (typeof orm.id === 'string' && m.id.includes(orm.id)) ||
          (typeof orm.id === 'string' && orm.id.includes(m.id))
        );
        if (!match?.pricing) continue;
        const pr = match.pricing;
        const inputPer1k = (typeof pr.prompt === 'string' ? parseFloat(pr.prompt) : pr.prompt ?? 0) * 1000;
        const outputPer1k = (typeof pr.completion === 'string' ? parseFloat(pr.completion) : pr.completion ?? 0) * 1000;
        if (inputPer1k > 0 || outputPer1k > 0) {
          m.pricing = { inputPer1k, outputPer1k };
        }
      }
    } catch { /* best-effort — pricing stays 0 if lookup fails */ }
  }

  async quickAdd(type: string, apiKey: string, label?: string, customUrl?: string): Promise<string> {
    // ── Dedup: skip if same URL+label already configured ──
    const existing = this.connections.find(c => c.baseUrl === customUrl && (!label || (c as any).label === label));
    if (existing) return `Already exists: ${existing.name} (${existing.models.length} models)`;

    // Auto-unlock vault with empty password if locked
    if (this.vault.isLocked()) {
      try { await this.vault.unlock(''); } catch {}
    }

    const config = createDefaultProviderConnection(type as ProviderConnection['type']);
    config.enabled = true;
    if (customUrl) config.baseUrl = customUrl;

    // Try fetching models from the provider's API
    let fetchedModels = 0;
    try {
      const models = await this.fetchModels(customUrl ?? config.baseUrl, apiKey, type);
      if (models.length > 0) {
        config.models = models;
        fetchedModels = models.length;
        // If API didn't return pricing, try OpenRouter as lookup
        if (models.every(m => m.pricing.inputPer1k === 0 && m.pricing.outputPer1k === 0)) {
          await this.fetchPricingFromOpenRouter(models);
        }
      }
    } catch {
      // Use default models from createDefaultProviderConnection
    }

    this.connections.push(config);
    this.connections = [...this.connections];
    this.providerRepo.create(config);
    this.saveConnections();

    const credential: ApiKeyCredential = {
      id: crypto.randomUUID(),
      connectionId: config.id,
      label: label || `${config.name} Key`,
      createdAt: new Date().toISOString(),
    };
    this.credentialRepo.create(credential);
    await this.vault.storeKey(credential.id, apiKey);
    this.credentials = this.credentialRepo.listAll();

    this.activeProvider = {
      connectionId: config.id,
      credentialId: credential.id,
      modelId: config.models[0]?.id ?? '',
    };
    this.saveActive();

    const modelInfo = config.models.length > 0 ? ` (${config.models[0]?.name ?? '?'})` : '';
    const fetchMsg = fetchedModels > 0 ? ` · ${fetchedModels} models` : '';
    return `${config.name} ready${modelInfo}${fetchMsg}`;
  }

  /** Update models for an existing connection (e.g., after fetching from API). */
  updateConnectionModels(connectionId: string, models: Array<{ id: string; name: string; contextWindow: number; maxOutputTokens: number; supportsVision: boolean; supportsTools: boolean; tier: string; pricing: { inputPer1k: number; outputPer1k: number } }>): void {
    const conn = this.connections.find(c => c.id === connectionId);
    if (!conn) return;
    conn.models = models as any;
    conn.updatedAt = new Date().toISOString();
    this.providerRepo.update(conn);
    this.saveConnections();
  }

  // ── Remove credential ──

  async removeCredential(id: string): Promise<void> {
    this.credentialRepo.delete(id);
    await this.vault.removeKey(id);
    this.credentials = this.credentialRepo.listAll();
    if (this.activeProvider?.credentialId === id) {
      const connCreds = this.credentials.filter(cr => cr.connectionId === this.activeProvider!.connectionId);
      this.activeProvider = {
        ...this.activeProvider,
        credentialId: connCreds[0]?.id ?? '',
      };
      if (!this.activeProvider.credentialId) this.activeProvider = null;
      this.saveActive();
    }
  }

  setConnectionEnabled(id: string, enabled: boolean): void {
    const c = this.connections.find(cc => cc.id === id);
    if (!c) throw new Error('Connection not found');
    c.enabled = enabled;
    c.updatedAt = new Date().toISOString();
    this.providerRepo.update(c);
    this.saveConnections();
  }

  removeConnection(id: string): void {
    const idx = this.connections.findIndex(cc => cc.id === id);
    if (idx === -1) throw new Error('Connection not found');
    this.providerRepo.delete(id);
    this.connections.splice(idx, 1);
    this.connections = [...this.connections];
    // Remove related credentials
    const related = this.credentials.filter(cr => cr.connectionId === id);
    for (const cred of related) {
      this.credentialRepo.delete(cred.id);
      this.vault.removeKey(cred.id).catch(() => {});
    }
    this.credentials = this.credentialRepo.listAll();
    if (this.activeProvider?.connectionId === id) {
      this.activeProvider = null;
    }
    this.saveConnections();
  }

  // ── Credential management ─────────────────────

  async addCredential(connectionId: string, apiKey: string, label: string): Promise<ApiKeyCredential> {
    if (this.vault.isLocked()) throw new Error('Vault is locked');
    const conn = this.connections.find(c => c.id === connectionId);
    if (!conn) throw new Error('Connection not found');

    const credential: ApiKeyCredential = {
      id: crypto.randomUUID(),
      connectionId,
      label: label || `${conn.name} Key`,
      createdAt: new Date().toISOString(),
    };
    this.credentialRepo.create(credential);
    await this.vault.storeKey(credential.id, apiKey);
    this.credentials = this.credentialRepo.listAll();

    // Auto-select if no credential set for this connection
    if (!this.activeProvider || this.activeProvider.connectionId === connectionId && !this.activeProvider.credentialId) {
      this.activeProvider = {
        connectionId,
        credentialId: credential.id,
        modelId: conn.models[0]?.id ?? '',
      };
      this.saveActive();
    }

    return credential;
  }

  getApiKey(credentialId: string): string {
    return this.vault.getKey(credentialId) ?? '';
  }

  // ── Active provider ───────────────────────────

  setActiveProvider(connectionId: string, credentialId: string, modelId?: string): string {
    const conn = this.connections.find(c => c.id === connectionId);
    if (!conn) throw new Error('Connection not found');

    this.activeProvider = {
      connectionId,
      credentialId,
      modelId: modelId ?? conn.models[0]?.id ?? '',
    };
    this.saveActive();
    return `Active: ${conn.name} / ${this.credentials.find(cr => cr.id === credentialId)?.label ?? credentialId} / ${this.activeProvider.modelId}`;
  }

  // ── Model selection ───────────────────────────

  selectModel(modelId: string): string {
    for (const c of this.connections) {
      const m = c.models.find(mm => mm.id === modelId);
      if (m) {
        if (this.activeProvider) {
          this.activeProvider = { ...this.activeProvider, connectionId: c.id, modelId: m.id };
          this.saveActive();
        }
        return `${m.name} (${c.name})`;
      }
    }
    throw new Error(`Model '${modelId}' not found`);
  }

  /** Refresh models for the active connection from the provider's API. */
  async refreshModels(): Promise<void> {
    if (!this.activeProvider) return;
    const conn = this.connections.find(c => c.id === this.activeProvider!.connectionId);
    if (!conn) return;
    const cred = this.credentials.find(cr => cr.id === this.activeProvider!.credentialId);
    if (!cred) return;
    try {
      const apiKey = this.vault.getKey(cred.id) ?? '';
      const models = await this.fetchModels(conn.baseUrl, apiKey, conn.type);
      if (models.length > 0) {
        this.updateConnectionModels(conn.id, models);
      }
    } catch {
      // Silently fail
    }
  }

  setModelContextWindow(ctxK: number): string {
    if (!this.activeProvider) throw new Error('No active provider');
    const conn = this.connections.find(c => c.id === this.activeProvider!.connectionId);
    if (!conn) throw new Error('Connection not found');
    const model = conn.models.find(m => m.id === this.activeProvider!.modelId);
    if (!model) throw new Error('Model not found');
    model.contextWindow = ctxK * 1000;
    conn.updatedAt = new Date().toISOString();
    this.providerRepo.update(conn);
    this.saveConnections();
    return `Context window: ${model.name} → ${model.contextWindow.toLocaleString()} tokens`;
  }

  // ── Vault ─────────────────────────────────────

  async unlockVault(password: string): Promise<void> {
    await this.vault.unlock(password);
  }

  async setVaultPassword(newPassword: string): Promise<void> {
    await this.vault.changePassword(newPassword);
  }

  /** Delete vault file and create a fresh one with the given password. Destroys all stored keys. */
  async resetVault(newPassword: string): Promise<void> {
    const vaultPath = resolve(process.cwd(), '.nexus', 'config', 'vault.enc');
    try { await import('node:fs/promises').then(fs => fs.unlink(vaultPath)); } catch { /* doesn't exist */ }
    await this.vault.unlock(newPassword);
  }

  lockVault(): void { this.vault.lock(); }

  async setApiKey(credentialId: string, key: string): Promise<void> {
    if (this.vault.isLocked()) throw new Error('Vault is locked');
    await this.vault.storeKey(credentialId, key);
  }

  // ── Agent ─────────────────────────────────────

  async *spawnAgent(config: AgentConfig): AsyncGenerator<AgentEvent> {
    if (!this.activeProvider) throw new Error('No active provider set');
    yield* this.agentManager.spawn(
      config,
      this.connections,
      (credId) => this.getApiKey(credId),
      this.activeProvider!,
      this.engine,
    );
  }

  listAgents(): Array<{ agentId: string; type: string; status: string }> {
    return this.agentManager.listAgents();
  }

  cancelAgent(agentId: string): boolean {
    return this.agentManager.cancelAgent(agentId);
  }

  // ── Knowledge ─────────────────────────────────

  async importDocument(path: string): Promise<KnowledgeDocument> {
    return this.knowledgeEngine.importDocument(path);
  }

  async listDocuments(): Promise<KnowledgeDocument[]> {
    return this.knowledgeEngine.listDocuments();
  }

  async searchKnowledge(query: string): Promise<KnowledgeCitation[]> {
    return this.knowledgeEngine.search(query, 5);
  }

  async deleteDocument(id: string): Promise<void> {
    await this.knowledgeEngine.deleteDocument(id);
  }

  // ── Skills ────────────────────────────────────

  getSkills(): SkillDefinition[] { return this.skillEngine.listSkills(); }

  setActiveSkill(id: string | null): string {
    this.activeSkillId = id;
    if (!id) return 'Skill deactivated';
    const s = this.skillEngine.getSkill(id);
    return s ? `Skill: ${s.name}` : 'Skill not found';
  }

  // ── Plugins ────────────────────────────────────

  async listPlugins(): Promise<Array<{ id: string; name: string; version: string; status: string; tools: number; commands: number; agents: number; error?: string }>> {
    return this.pluginManager.listPlugins();
  }

  async installPlugin(source: string): Promise<string> {
    const manifest = await this.pluginManager.installPlugin(source);
    await this.pluginManager.loadPlugin(manifest);
    return `Plugin "${manifest.name}" v${manifest.version} installed and activated.`;
  }

  async removePlugin(id: string): Promise<string> {
    await this.pluginManager.removePlugin(id);
    return `Plugin "${id}" removed.`;
  }

  async enablePlugin(id: string): Promise<string> {
    await this.pluginManager.enablePlugin(id);
    return `Plugin "${id}" enabled.`;
  }

  async disablePlugin(id: string): Promise<string> {
    await this.pluginManager.disablePlugin(id);
    return `Plugin "${id}" disabled.`;
  }

  // ── Stats ─────────────────────────────────────

  getStats() {
    const trackerTotal = this.usageTracker.getTotalUsage();
    return {
      total: {
        totalCost: trackerTotal.cost,
        totalTokens: trackerTotal.tokens,
        cacheReadTokens: trackerTotal.cacheReadTokens,
      },
      byModel: this.usageRepo.getUsageByModel(),
      daily: this.usageRepo.getDailyUsage(7),
      requests: this.usageRepo.getRequestCount(),
      activeSessions: this.usageRepo.getActiveSessions(),
    };
  }

  /** Phase 21: Get cache hit ratio diagnostics from MetricsCollector. */
  getCacheDiagnostics() {
    return getMetricsCollector().getCacheDiagnostics();
  }

  // ── Memory operations ─────────────────────────

  async getSessionMemories(): Promise<Array<{ id: string; content: string; category: string; importance: number; scope: string }>> {
    if (!this.activeSessionId) return [];
    try {
      return (await this.memoryEngine.getSessionMemory(this.activeSessionId))
        .map(m => ({ id: m.id, content: m.content, category: m.category, importance: m.importance, scope: m.scope }));
    } catch { return []; }
  }

  async searchMemories(query: string): Promise<Array<{ id: string; content: string; category: string; importance: number }>> {
    try {
      const context = await this.memoryEngine.getMemoryContext(this.activeSessionId ?? '', query);
      // Parse context string back to entries (hack for now)
      return context ? [{ id: '', content: context.slice(0, 500), category: 'search', importance: 1 }] : [];
    } catch { return []; }
  }

  async consolidateMemories(): Promise<string> {
    return this.memoryEngine.consolidate();
  }

  async getMemoryProfile(): Promise<string> {
    try {
      const profile = await this.memoryEngine.buildProfile();
      return JSON.stringify(profile, null, 2);
    } catch { return 'No profile available.'; }
  }

  // ── Organized memory file operations ──────────

  listOrganizedMemories(type?: string): Array<{ name: string; description: string; category: string; hash: string; fileName: string }> {
    const store = getOrganizedMemoryStore();
    const records = type ? store.listByType(type as MemoryType) : store.listTopics();
    return records.map(r => ({
      name: r.frontmatter.name,
      description: r.frontmatter.description,
      category: r.frontmatter.metadata.category ?? r.frontmatter.metadata.type,
      hash: r.hash,
      fileName: r.fileName,
    }));
  }

  getOrganizedMemory(slug: string): string | null {
    const record = getOrganizedMemoryStore().getBySlug(slug);
    if (!record) return null;
    return `# ${record.frontmatter.name}\n\n${record.body}`;
  }

  /** Read a topic file by filename (for agent on-demand reads). */
  readMemoryTopic(topicName: string): string | null {
    const ctx = getOrganizedMemoryStore().getTopicContext(topicName);
    return ctx;
  }

  addOrganizedMemory(name: string, description: string, type: string, body: string): string {
    const store = getOrganizedMemoryStore();
    // Generate a topic filename from the name
    const topicName = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    const fm: MemoryFrontmatter = {
      name,
      description,
      metadata: { node_type: 'memory' as const, type: type as MemoryType, importance: 0.8, source: this.activeSessionId ?? undefined },
    };
    const { record, conflict } = store.upsert(topicName, fm, body);
    if (conflict) return `Conflict: ${conflict.conflictType} — ${conflict.resolution}`;
    return `Memory "${record.frontmatter.name}" stored [${record.frontmatter.metadata.type}] → ${record.fileName}`;
  }

  removeOrganizedMemory(slug: string): string {
    const ok = getOrganizedMemoryStore().deleteTopic(slug);
    return ok ? `Removed memory "${slug}".` : `Memory "${slug}" not found.`;
  }

  getDecayedMemories(): Array<{ name: string; description: string }> {
    return getOrganizedMemoryStore().getDecayedTopics().map(r => ({
      name: r.frontmatter.name,
      description: r.frontmatter.description,
    }));
  }

  purgeDecayedMemories(): number {
    return getOrganizedMemoryStore().purgeDecayed();
  }

  getMemoryIndex(): string {
    const store = getOrganizedMemoryStore();
    const records = store.getActiveTopics();
    const lines: string[] = ['# Active Memories\n'];
    const byType: Record<string, typeof records> = {};
    for (const r of records) {
      const t = r.frontmatter.metadata.type;
      (byType[t] ??= []).push(r);
    }
    for (const [type, items] of Object.entries(byType)) {
      lines.push(`\n## ${type} (${items.length})`);
      for (const item of items) {
        const imp = item.frontmatter.metadata.importance ?? 0.5;
        const stars = imp >= 0.9 ? '***' : imp >= 0.7 ? '**' : '*';
        lines.push(`- ${stars} [${item.frontmatter.name}](${item.fileName}) — ${item.frontmatter.description}`);
      }
    }
    return lines.join('\n');
  }

  /** Consolidate memories — local AutoDream pass. */
  dreamMemories(): string {
    const result = getOrganizedMemoryStore().consolidate();
    return `Dream complete: ${result.merged} merged, ${result.replaced} replaced, ${result.pruned} pruned\n${result.summary}`;
  }

  /** Export memory store to JSON. */
  exportMemories(): string {
    return getOrganizedMemoryStore().exportToJSON();
  }

  /** Import memory store from JSON. */
  importMemories(json: string): string {
    const result = getOrganizedMemoryStore().importFromJSON(json);
    return `Imported ${result.imported} topics (${result.skipped} skipped).`;
  }

  /** Get memory stats. */
  getMemoryStats(): string {
    const stats = getOrganizedMemoryStore().getStats();
    const lines: string[] = [`Total topics: ${stats.total}`];
    for (const [type, count] of Object.entries(stats.byType)) lines.push(`  ${type}: ${count}`);
    return lines.join('\n');
  }

  // ── Knowledge distillation operations ─────────

  getKnowledgeIndex(): string {
    return getKnowledgeDistiller().getIndex();
  }

  getKnowledgeStats(): { subject: number; workflow: number; tool: number; total: number } {
    return getKnowledgeDistiller().getStats();
  }

  searchDistilledKnowledge(query: string, category?: string): Array<{ id: string; title: string; content: string; category: string; confidence: number }> {
    return getKnowledgeDistiller().search(query, category as any).map(e => ({
      id: e.id, title: e.title, content: e.content.slice(0, 200),
      category: e.category, confidence: e.confidence,
    }));
  }

  // ── Global impression operations ──────────────

  getGlobalImpressions(): string {
    const gm = getGlobalMemory();
    const stats = gm.getStats();
    const lines: string[] = [`Global impressions: ${stats.total} total`];
    for (const [cat, count] of Object.entries(stats.byCategory)) {
      lines.push(`  ${cat}: ${count}`);
    }
    const list = gm.list();
    for (const imp of list.slice(0, 20)) {
      lines.push(`- [${imp.category} | ${Math.round(imp.confidence * 100)}% | ${imp.confirmations} projects] ${imp.content.slice(0, 100)}`);
    }
    return lines.join('\n');
  }

  syncGlobalImpressions(): string {
    const store = getOrganizedMemoryStore();
    const gm = getGlobalMemory();
    const userPrefs = store.listByType('user').map(r => r.body);
    const projectMem = store.listByType('project').map(r => r.body);
    const added = gm.extractFromProject(process.cwd(), userPrefs, projectMem, []);
    return `Synced ${added} impressions to global memory.`;
  }

  // ── ToolShed operations (Phase 20) ─────────────

  getToolShedStats(): string {
    const shed = getToolShed();
    const stats = shed.getStats();
    const lines: string[] = [
      `ToolShed: ${stats.totalTools} tools, ${stats.totalUses} total uses, ${(stats.successRate * 100).toFixed(0)}% success rate`,
    ];
    if (stats.topByUsage.length > 0) {
      lines.push('\nTop by usage:');
      for (const t of stats.topByUsage) lines.push(`  ${t.name}: ${t.count} calls`);
    }
    if (stats.gaps.length > 0) {
      lines.push('\nDetected tool gaps:');
      for (const g of stats.gaps) lines.push(`  ${g.suggestedTool}: ${g.occurrences}x repeated pattern (${Math.round(g.confidence * 100)}% confidence)`);
    }
    return lines.join('\n');
  }

  listToolShed(): ToolShedEntry[] {
    return getToolShed().listTools();
  }

  scaffoldTool(name: string, description: string): string {
    return getToolShed().scaffoldTool(name, description);
  }

  installToolShedTool(dir: string): string {
    const entry = getToolShed().installTool(dir);
    if (!entry) return `Failed to install tool from ${dir}. Ensure tool.json exists with a name field.`;
    // Register into ToolRegistry
    this.registerToolShedTool(entry);
    return `Installed "${entry.name}" (${entry.category}).`;
  }

  removeToolShedTool(name: string): string {
    const ok = getToolShed().removeTool(name);
    if (!ok) return `Tool "${name}" not found.`;
    // Unregister from ToolRegistry (it's okay if not registered)
    try { this._toolRegistry?.unregister(name); } catch { /* ok */ }
    return `Removed "${name}" from ToolShed.`;
  }

  exportToolShedTool(name: string): string | null {
    return getToolShed().exportTool(name);
  }

  auditToolShedTool(name: string): { safe: boolean; warnings: string[]; errors: string[] } {
    return getToolShed().auditTool(name);
  }

  testToolShedTool(name: string, args?: Record<string, unknown>): Promise<{ ok: boolean; output: string; error?: string; durationMs: number }> {
    return getToolShed().testRun(name, args ?? {});
  }

  recommendTools(task: string): string {
    const tools = getToolShed().recommendForTask(task);
    if (tools.length === 0) return 'No relevant tools found in ToolShed.';
    return `Recommended tools:\n${tools.map(t => `  ${t.name}: ${t.description}`).join('\n')}`;
  }

  /** Register a ToolShed tool into the ToolRegistry for model use.
   *  Goes through ToolRegistry.registerCustomTool for full pipeline integration. */
  private registerToolShedTool(entry: ToolShedEntry): void {
    if (!this._toolRegistry) return;
    const shed = getToolShed();

    // Register as a custom tool via ToolRegistry — gets full validation pipeline
    try {
      this._toolRegistry.registerCustomTool('toolshed', {
        name: entry.name,
        description: entry.description,
        handler: resolve(shed['dir'], entry.name, entry.entryPoint),
        parameters: entry.parameters as any,
        timeout: 30_000,
      });
      return;
    } catch { /* fall through */ }

    // Fallback: direct manifest registration
    const manifest: import('@nexus-ai/shared').ToolManifest = {
      definition: {
        name: entry.name,
        description: entry.description,
        parameters: entry.parameters as any,
        requiresConfirmation: true,
        timeout: 30_000,
      },
      permission: 'ask-user',
      handler: async (args: Record<string, unknown>) => {
        const result = await shed.testRun(entry.name, args);
        if (result.ok) return { toolCallId: '', output: result.output };
        return { toolCallId: '', output: result.output, error: result.error };
      },
    };
    this._toolRegistry.register(manifest);
  }

  private _toolRegistry: import('@nexus-ai/core').ToolRegistry | null = null;
  private _workflowEngine: import('@nexus-ai/core').WorkflowEngine | null = null;

  // ── Checkpoints ──────────────────────────────

  getCheckpoints(limit = 20): Array<{ ts: string; file: string; sessionId: string }> {
    try {


      const cpFile = resolve(process.cwd(), '.nexus', 'checkpoints', 'checkpoints.jsonl');
      if (!existsSync(cpFile)) return [];
      const lines = readFileSync(cpFile, 'utf-8').trim().split('\n');
      return lines.slice(-limit).reverse().map((l: string) => JSON.parse(l));
    } catch { return []; }
  }

  // ── Audit operations ──────────────────────────

  getRecentAudit(limit = 50): string[] {


    const auditPath = resolve(process.cwd(), '.nexus', 'logs', 'audit.jsonl');
    if (!existsSync(auditPath)) return [];
    try {
      const content = readFileSync(auditPath, 'utf-8');
      const lines = content.trim().split('\n');
      return lines.slice(-limit).reverse();
    } catch { return []; }
  }

  // ── Context Compaction ────────────────────────

  /** Store contextAssembler for /compact delegation. */
  private contextAssembler!: ContextAssembler;

  recordEdit(filePath: string): void {
    this.contextAssembler.recordEdit(filePath);
    // Write a lightweight checkpoint: timestamp + file path
    this.writeCheckpoint(filePath);
  }

  private writeCheckpoint(filePath: string): void {
    try {


      const cpDir = resolve(process.cwd(), '.nexus', 'checkpoints');
      if (!existsSync(cpDir)) mkdirSync(cpDir, { recursive: true });
      const cpFile = resolve(cpDir, 'checkpoints.jsonl');
      // Keep under ~100 entries by trimming old ones
      let trimmed = false;
      if (existsSync(cpFile)) {

        const lines = readFileSync(cpFile, 'utf-8').trim().split('\n');
        if (lines.length > 100) {
          writeFileSync(cpFile, lines.slice(-99).join('\n') + '\n', 'utf-8');
          trimmed = true;
        }
      }
      appendFileSync(cpFile, JSON.stringify({
        ts: new Date().toISOString(),
        file: filePath,
        sessionId: this.activeSessionId,
      }) + '\n', 'utf-8');
    } catch { /* best-effort */ }
  }

  /** Build system-reminder blocks for cache preservation (CC pattern).
   *  Injected into user messages to avoid invalidating the cached system prompt. */
  private buildSystemReminders(): string[] {
    const reminders: string[] = [];

    // Recently edited files — tell the model what changed
    const recentFiles = this.contextAssembler.getFilesToRestore();
    if (recentFiles.length > 0) {
      reminders.push(`The following files were recently modified: ${recentFiles.join(', ')}. Use Read to check current content.`);
    }

    // Auto-compact status
    if (this.contextAssembler.isAutoCompactDisabled()) {
      reminders.push('Auto-compact is disabled (circuit breaker tripped after 3 failures). Use /compact to manually compact context.');
    }

    // Plan + Todo joint view (CC parity: TodoWrite + plan state in context)
    const todoStore = getTodoStore();
    const ptv = todoStore.getPlanTodoView();
    if (ptv.plan || ptv.todos.length > 0) {
      // ... existing plan+todo code ...
      const lines: string[] = [];
      if (ptv.plan) {
        lines.push(`Active plan: "${ptv.plan.title}" [${ptv.plan.status}]`);
        const stepLines = ptv.plan.steps.slice(0, 10).map(s => {
          const icon = s.status === 'completed' ? '✓' : s.status === 'in_progress' ? '►' : '○';
          const linked = ptv.stepCoverage.find(sc => sc.stepId === s.id);
          const todoNote = linked && linked.linkedTodos.length > 0
            ? ` (${linked.linkedTodos.filter(t => t.status === 'completed').length}/${linked.linkedTodos.length} todos done)`
            : '';
          return `  ${icon} ${s.description}${todoNote}`;
        });
        lines.push(...stepLines);
        lines.push('');
      }
      if (ptv.todos.length > 0) {
        const s = ptv.status;
        lines.push(`Tasks: ${s.total} total, ${s.pending} pending, ${s.inProgress} active, ${s.completed} done, ${s.blocked} blocked`);
        const next = todoStore.getNextActionable();
        if (next) lines.push(`Next actionable: ${next.content}`);
        if (s.blocked > 0) {
          const blocked = ptv.todos.filter(t => t.status === 'pending' && (t.dependencies?.length ?? 0) > 0);
          if (blocked.length > 0) lines.push(`Blocked tasks: ${blocked.map(t => t.content.slice(0, 60)).join('; ')}`);
        }
      }
      if (lines.length > 0) reminders.push(lines.join('\n'));
    }

    // SessionStart hook additionalContext (CC parity: injected per-session-start)
    if (this._sessionStartContext) {
      reminders.push(this._sessionStartContext);
      // Clear after first injection (only on session start)
      this._sessionStartContext = undefined;
    }

    // Mode configuration (unified system mode → effort + perms + research layer)
    const modePrompt = (this as any)._modePrompt as string | undefined;
    if (modePrompt) {
      reminders.push(modePrompt);
    }

    return reminders;
  }

  /** Fire SessionStart hooks and collect additionalContext for CC-style injection. */
  private async fireSessionStartHooks(): Promise<void> {
    try {
      const results = await this.hookManager?.fireEvent('SessionStart', {
        sessionId: this.activeSessionId ?? undefined,
        cwd: process.cwd(),
      }) ?? [];
      const contexts: string[] = [];
      for (const r of results) {
        if (r.exitCode === 0 && r.stdout?.trim()) {
          try {
            const parsed = JSON.parse(r.stdout);
            if (parsed.hookSpecificOutput?.additionalContext) {
              contexts.push(parsed.hookSpecificOutput.additionalContext);
            } else if (parsed.additionalContext) {
              contexts.push(parsed.additionalContext);
            }
          } catch {
            if (r.stdout.trim().length > 10) contexts.push(r.stdout.trim());
          }
        }
      }
      if (contexts.length > 0) {
        this._sessionStartContext = contexts.join('\n---\n');
      }
    } catch { /* best-effort */ }
  }

  /** Auto-extract and store memories from assistant response + tool results.
   *  CC pattern: selective — only high-importance cross-session entries.
   *  Not every session — skip trivial/short responses. */
  private autoStoreMemories(assistantContent: string, toolResults: Array<{ toolName: string; output: string; error?: string }>): void {
    if (!assistantContent || assistantContent.length < 200) return; // skip trivial responses
    try {
      const extracted = this.memoryExtractor.extract(assistantContent, toolResults, this.activeSessionId!);
      // Only persist cross-session entries with importance >= 0.6
      const significant = extracted.entries.filter(e => e.scope === 'cross-session' && e.importance >= 0.6);
      for (const entry of significant.slice(0, 5)) {
        // SQLite-based memory engine
        this.memoryEngine.storeEntry({
          sessionId: this.activeSessionId!,
          content: entry.content,
          category: entry.category,
          importance: entry.importance,
          scope: entry.scope,
        }).catch(() => { /* non-blocking */ });

        // Also write to OrganizedMemoryStore as topic file
        try {
          const store = getOrganizedMemoryStore();
          const topicName = this.slugFromContent(entry.content);
          const fmType: MemoryType = entry.category === 'preference' ? 'user' :
            entry.category === 'decision' ? 'project' :
            entry.category === 'bug' ? 'project' : 'project';
          const fm: MemoryFrontmatter = {
            name: topicName,
            description: entry.content.slice(0, 80),
            metadata: {
              node_type: 'memory' as const,
              type: fmType,
              category: entry.category as any,
              importance: entry.importance,
              tags: [entry.category],
              source: this.activeSessionId ?? undefined,
              originSessionId: this.activeSessionId ?? undefined,
            },
          };
          store.upsert(topicName, fm, entry.content);
        } catch { /* non-blocking */ }
      }
    } catch { /* best-effort */ }
  }

  /** Also distill knowledge from assistant responses. */
  private distillKnowledge(assistantContent: string): void {
    if (!assistantContent || assistantContent.length < 100) return;
    try {
      const distiller = getKnowledgeDistiller();
      const stored = distiller.distill(assistantContent, this.activeSessionId ?? undefined);
      if (stored > 0) {
        getAuditLogger().log({
          ts: new Date().toISOString(),
          event: 'session',
          toolName: 'KNOWLEDGE_DISTILLED',
          toolResult: `knowledge-distiller: ${stored} new entries`,
          sessionId: this.activeSessionId ?? undefined,
        });
      }
    } catch { /* best-effort */ }
  }

  private slugFromContent(content: string): string {
    return content
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 50);
  }

  /** Update session memory from response (decisions, status, next steps). */
  private updateSessionMemoryFromResponse(assistantContent: string, toolResults: Array<{ toolName: string; output: string; error?: string }>): void {
    if (!this.activeSessionId) return;
    try {
      // Update status from the last ~100 chars of the response
      const status = assistantContent.slice(-100).replace(/\n/g, ' ').trim();
      if (status) updateSessionMemoryField(this.activeSessionId, 'status', status);
      // Add file changes as next steps
      for (const tr of toolResults.slice(0, 3)) {
        if (tr.toolName === 'Write' || tr.toolName === 'Edit' || tr.toolName === 'edit') {
          updateSessionMemoryField(this.activeSessionId, 'nextSteps', `${tr.toolName}: ${tr.output.slice(0, 80)}`);
        }
      }
    } catch { /* best-effort */ }
  }

  async compactContext(provider: ActiveProvider, connections: ProviderConnection[], instructions?: string): Promise<string> {
    const msgs = this.getMessages();
    if (msgs.length <= 6) return 'Context is already compact (≤6 messages).';

    const tempRequest: ChatRequest = {
      sessionId: this.activeSessionId ?? '',
      messages: msgs,
      providerId: provider.connectionId,
      modelId: provider.modelId,
      credentialId: provider.credentialId,
    };

    const result = await this.contextAssembler.assemble(tempRequest);
    const compaction = this.contextAssembler.getCompactionResult();

    // Replace stored messages with compacted set
    this.messageRepo.deleteBySession(this.activeSessionId!);
    for (const msg of result.messages) {
      this.messageRepo.add(msg);
    }

    // Fire hooks
    void this.hookManager?.fireEvent('PreCompact', { sessionId: this.activeSessionId ?? undefined });
    void this.hookManager?.fireEvent('PostCompact', { sessionId: this.activeSessionId ?? undefined });

    // Report files to restore
    const toRestore = this.contextAssembler.getFilesToRestore();
    const restoreHint = toRestore.length > 0 ? ` | Re-read: ${toRestore.slice(0, 5).join(', ')}` : '';

    return `Compacted: ${msgs.length} → ${result.messages.length} messages (${compaction.level}, ${compaction.preTokens.toLocaleString()}→${compaction.postTokens.toLocaleString()} tokens)${restoreHint}`;
  }

  // ── Persistence ───────────────────────────────

  loadClaudeMd(): string | null {
    // 4-level priority loading:
    //   L1: User-level    — ~/.nexus/NEXUS.md (or ~/.nexus/CLAUDE.md)
    //   L2: Project-level — ./NEXUS.md (or ./CLAUDE.md)
    //   L3: Local-level   — ./.nexus/NEXUS.md (or ./.nexus/CLAUDE.md)
    //   L4: Auto-generated — ./.nexus/CLAUDE.auto.md (from /init)
    //
    // NEXUS.md takes priority over CLAUDE.md at each level.

    const sources: Array<{ path: string; fallback: string; label: string }> = [
      { path: resolve(process.env.HOME ?? '/home', '.nexus', 'NEXUS.md'), fallback: resolve(process.env.HOME ?? '/home', '.nexus', 'CLAUDE.md'), label: 'User-level (~/.nexus/NEXUS.md)' },
      { path: resolve(process.cwd(), 'NEXUS.md'), fallback: resolve(process.cwd(), 'CLAUDE.md'), label: 'Project (./NEXUS.md)' },
      { path: resolve(process.cwd(), '.nexus', 'NEXUS.md'), fallback: resolve(process.cwd(), '.nexus', 'CLAUDE.md'), label: 'Local (./.nexus/NEXUS.md)' },
      { path: resolve(process.cwd(), '.nexus', 'CLAUDE.auto.md'), fallback: '', label: 'Auto-generated' },
    ];

    const parts: string[] = [];
    for (const src of sources) {
      try {
        const filePath = existsSync(src.path) ? src.path : (src.fallback && existsSync(src.fallback) ? src.fallback : null);
        if (filePath) {
          const content = readFileSync(filePath, 'utf-8').trim();
          if (content) {
            parts.push(`<!-- ${src.label} -->\n${content}`);
          }
        }
      } catch { /* skip unreadable files */ }
    }

    this.claudeMdContent = parts.length > 0 ? parts.join('\n\n') : null;
    return this.claudeMdContent;
  }

  loadProfile(): { userAlias?: string; assistantAlias?: string } {
    const profilePath = resolve(process.cwd(), '.nexus', 'config', 'profile.json');
    try {
      if (existsSync(profilePath)) {
        this.profile = JSON.parse(readFileSync(profilePath, 'utf-8'));
      }
    } catch { this.profile = {}; }
    return this.profile;
  }

  saveProfile(profile: { userAlias?: string; assistantAlias?: string }): void {
    const profilePath = resolve(process.cwd(), '.nexus', 'config', 'profile.json');
    const dir = resolve(process.cwd(), '.nexus', 'config');
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    this.profile = profile;
    writeFileSync(profilePath, JSON.stringify(profile, null, 2), 'utf-8');
  }

  private loadConnections(): ProviderConnection[] {
    try {
      if (existsSync(CONNECTIONS_PATH)) return JSON.parse(readFileSync(CONNECTIONS_PATH, 'utf-8'));
    } catch {}
    return [];
  }

  private saveConnections(): void {
    writeFileSync(CONNECTIONS_PATH, JSON.stringify(this.connections, null, 2), 'utf-8');
  }

  private loadActive(): ActiveProvider | null {
    try {
      if (existsSync(ACTIVE_PATH)) return JSON.parse(readFileSync(ACTIVE_PATH, 'utf-8'));
    } catch {}
    return null;
  }

  saveActive(): void {
    writeFileSync(ACTIVE_PATH, JSON.stringify(this.activeProvider, null, 2), 'utf-8');
  }
}
