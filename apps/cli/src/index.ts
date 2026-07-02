#!/usr/bin/env -S npx tsx
import * as readline from 'node:readline';
import { resolve as resolvePath } from 'node:path';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';

// Import all packages
import {
  getDatabase, getDb, closeDatabase,
  SessionRepository, MessageRepository, ProviderRepository, CredentialRepository, UsageRepository,
  Vault, FileStore, PathResolver,
} from '@nexus-ai/storage';

import {
  HarnessEngine, Router, ContextAssembler, UsageTracker,
  ProviderFactory, ToolExecutor, ToolRegistry, ToolPermissionManager,
  AgentManager,
  fileReadTool, webFetchTool, knowledgeSearchTool,
} from '@nexus-ai/core';

import {
  KnowledgeEngine, DocumentImporter, Chunker, Embedder, VectorStore, Retriever,
  MemoryEngine, SkillEngine, PromptLibrary,
} from '@nexus-ai/memory';

import {
  HarnessErrorCode, HarnessError,
  createDefaultProviderConnection, KNOWN_PROVIDERS,
  type ProviderConnection, type ApiKeyCredential, type ActiveProvider,
  type ChatRequest, type UnifiedMessage,
  type HarnessStreamEvent, type ChatSession,
} from '@nexus-ai/shared';

// ─── Application State ────────────────────────────────────────
const DATA_DIR = resolvePath(process.cwd(), '.nexus', 'data');
const CONFIG_DIR = resolvePath(DATA_DIR, '..', 'config');
const CONNECTIONS_PATH = resolvePath(CONFIG_DIR, 'connections.json');
const ACTIVE_PATH = resolvePath(CONFIG_DIR, 'active.json');
const SETTINGS_PATH = resolvePath(CONFIG_DIR, 'settings.json');

let pathResolver: PathResolver;
let vault: Vault;
let sessionRepo: SessionRepository;
let messageRepo: MessageRepository;
let providerRepo: ProviderRepository;
let credentialRepo: CredentialRepository;
let usageRepo: UsageRepository;
let engine: HarnessEngine;
let router: Router;
let usageTracker: UsageTracker;
let knowledgeEngine: KnowledgeEngine;
let memoryEngine: MemoryEngine;
let skillEngine: SkillEngine;
let agentManager: AgentManager;
let connections: ProviderConnection[] = [];
let credentials: ApiKeyCredential[] = [];

let activeSessionId: string | null = null;
let activeProvider: ActiveProvider | null = null;
let activeSkillId: string | null = null;

// ─── Utility Functions ─────────────────────────────────────────
function ensureDirs(): void {
  for (const d of [DATA_DIR, CONFIG_DIR, resolvePath(DATA_DIR, 'knowledge', 'documents')]) {
    if (!existsSync(d)) mkdirSync(d, { recursive: true });
  }
}

function color(text: string, code: number): string {
  return `\x1b[${code}m${text}\x1b[0m`;
}
const c = {
  dim: (t: string) => color(t, 2),
  green: (t: string) => color(t, 32),
  yellow: (t: string) => color(t, 33),
  blue: (t: string) => color(t, 34),
  cyan: (t: string) => color(t, 36),
  red: (t: string) => color(t, 31),
  bold: (t: string) => color(t, 1),
};

function loadConnections(): ProviderConnection[] {
  try {
    if (existsSync(CONNECTIONS_PATH)) {
      return JSON.parse(readFileSync(CONNECTIONS_PATH, 'utf-8'));
    }
  } catch { /* ignore */ }
  return [];
}

function saveConnections(): void {
  writeFileSync(CONNECTIONS_PATH, JSON.stringify(connections, null, 2), 'utf-8');
}

function loadActive(): ActiveProvider | null {
  try {
    if (existsSync(ACTIVE_PATH)) {
      return JSON.parse(readFileSync(ACTIVE_PATH, 'utf-8'));
    }
  } catch { /* ignore */ }
  return null;
}

function saveActive(): void {
  writeFileSync(ACTIVE_PATH, JSON.stringify(activeProvider, null, 2), 'utf-8');
}

// ─── Initialization ────────────────────────────────────────────
async function initialize(): Promise<void> {
  ensureDirs();

  pathResolver = new PathResolver(DATA_DIR);
  pathResolver.ensureDirectories();

  // Database
  const db = getDatabase(pathResolver.getDbPath());
  sessionRepo = new SessionRepository();
  messageRepo = new MessageRepository();
  providerRepo = new ProviderRepository();
  credentialRepo = new CredentialRepository();
  usageRepo = new UsageRepository();

  // Vault
  const fileStore = new FileStore();
  vault = new Vault(fileStore);

  // Harness Core
  const providerFactory = new ProviderFactory();
  const contextAssembler = new ContextAssembler();
  router = new Router();
  usageTracker = new UsageTracker();

  // Tools
  const toolRegistry = new ToolRegistry();
  const toolPermManager = new ToolPermissionManager();
  toolRegistry.register(fileReadTool);
  toolRegistry.register(webFetchTool);
  toolRegistry.register(knowledgeSearchTool);
  const toolExecutor = new ToolExecutor(toolRegistry, toolPermManager);

  engine = new HarnessEngine(
    providerFactory,
    contextAssembler,
    router,
    usageTracker,
    toolExecutor,
  );

  // Agent
  agentManager = new AgentManager();

  // Intelligence
  const documentImporter = new DocumentImporter();
  const chunker = new Chunker();
  const vectorStore = new VectorStore();
  const embedder = new Embedder({ apiKey: '', model: 'text-embedding-3-small' });
  const retriever = new Retriever();
  knowledgeEngine = new KnowledgeEngine(documentImporter, chunker, embedder, vectorStore, retriever);

  memoryEngine = new MemoryEngine();
  skillEngine = new SkillEngine();

  // Load persisted connections
  connections = loadConnections();
  credentials = credentialRepo.listAll();

  if (connections.length === 0) {
    for (const known of KNOWN_PROVIDERS) {
      const config = createDefaultProviderConnection(known.type);
      config.enabled = false;
      connections.push(config);
      providerRepo.create(config);
    }
    saveConnections();
  } else {
    for (const c of connections) {
      if (!providerRepo.getById(c.id)) {
        providerRepo.create(c);
      }
    }
  }

  // Sync credentials
  for (const cred of credentials) {
    if (!credentialRepo.getById(cred.id)) credentialRepo.create(cred);
  }

  // Load active provider
  activeProvider = loadActive();

  console.log(c.green('Nexus AI CLI initialized'));
  console.log(c.dim(`  Data: ${DATA_DIR}`));
  console.log(c.dim(`  Connections: ${connections.length} (${connections.filter(p => p.enabled).length} enabled)`));
  console.log(c.dim(`  Credentials: ${credentials.length}`));
  console.log(c.dim(`  Sessions: ${sessionRepo.list().length}`));
  console.log();
}

// ─── Chat ──────────────────────────────────────────────────────
async function chat(message: string): Promise<void> {
  if (!activeSessionId) {
    const now = new Date().toISOString();
    const session: ChatSession = {
      id: crypto.randomUUID(),
      title: message.slice(0, 50) + (message.length > 50 ? '...' : ''),
      providerId: activeProvider?.connectionId ?? 'none',
      modelId: activeProvider?.modelId ?? 'unknown',
      messageCount: 0,
      createdAt: now,
      updatedAt: now,
    };
    sessionRepo.create(session);
    activeSessionId = session.id;
    console.log(c.dim(`  Auto-created session: ${session.title}`));
  }

  if (!activeProvider || !activeProvider.modelId) {
    console.log(c.red('No connection/model selected. Use /provider list and /model <id>'));
    return;
  }

  if (!activeProvider.credentialId) {
    console.log(c.red('No credential selected. Use /provider use <connectionId> <credentialId>'));
    return;
  }

  const apiKey = vault.isLocked() ? '' : (vault.getKey(activeProvider.credentialId) ?? '');

  if (!apiKey) {
    console.log(c.red(`No API key for credential '${activeProvider.credentialId}'. Use /vault set-key ${activeProvider.credentialId} <key>`));
    return;
  }

  // Get existing messages for context
  const existingMessages = messageRepo.getBySession(activeSessionId);
  const userMsg: UnifiedMessage = {
    id: crypto.randomUUID(),
    sessionId: activeSessionId,
    role: 'user',
    content: message,
    createdAt: new Date().toISOString(),
  };
  messageRepo.add(userMsg);

  const request: ChatRequest = {
    sessionId: activeSessionId,
    messages: [...existingMessages, userMsg],
    providerId: activeProvider.connectionId,
    modelId: activeProvider.modelId,
    credentialId: activeProvider.credentialId,
  };

  // Build assembly options
  let systemPrompt: string | undefined;
  if (activeSkillId) {
    const rendered = skillEngine.renderPrompt(activeSkillId, {});
    if (rendered) systemPrompt = rendered.template;
  }
  if (systemPrompt) request.systemPrompt = systemPrompt;

  process.stdout.write(c.cyan('\nAssistant: '));

  let fullContent = '';
  try {
    for await (const event of engine.processStream(request, connections, (credId) => vault.getKey(credId) ?? '')) {
      switch (event.type) {
        case 'text-delta':
          process.stdout.write(event.content);
          fullContent += event.content;
          break;
        case 'tool-call-start':
          process.stdout.write(`\n${c.yellow('[tool]')} ${event.toolCall.name}...`);
          break;
        case 'tool-result':
          if (event.result.error) {
            process.stdout.write(` ${c.red('✗')} ${event.result.error}`);
          } else {
            process.stdout.write(` ${c.green('✓')}`);
          }
          break;
        case 'knowledge-citations':
          process.stdout.write(`\n${c.dim('[sources]')} ${event.sources.map(s => s.documentTitle).join(', ')}`);
          break;
        case 'error':
          process.stdout.write(`\n${c.red('[error]')} ${event.error.message}\n`);
          break;
        case 'done':
          process.stdout.write(`\n${c.dim(`[${event.usage.totalTokens} tokens · $${event.cost.toFixed(4)}]`)}\n`);
          break;
      }
    }
  } catch (err) {
    process.stdout.write(`\n${c.red('[error]')} ${err instanceof Error ? err.message : String(err)}\n`);
  }

  if (fullContent) {
    const assistantMsg: UnifiedMessage = {
      id: crypto.randomUUID(),
      sessionId: activeSessionId,
      role: 'assistant',
      content: fullContent,
      createdAt: new Date().toISOString(),
    };
    messageRepo.add(assistantMsg);
  }
  process.stdout.write('\n');
}

// ─── Command Handlers ──────────────────────────────────────────
const commands: Record<string, (args: string) => Promise<void>> = {
  async help() {
    console.log(c.bold('\nNexus AI CLI — Commands\n'));
    const cmds = [
      ['/chat <message>', 'Send a message to the AI (or just type text)'],
      ['', ''],
      ['Session:', ''],
      ['/session new [title]', 'Create a new session'],
      ['/session list', 'List all sessions'],
      ['/session switch <id>', 'Switch to a session'],
      ['/session delete <id>', 'Delete a session'],
      ['/session export <id> [md|json]', 'Export a session'],
      ['', ''],
      ['Connections:', ''],
      ['/provider list', 'List connections + credentials'],
      ['/provider add <type>', 'Add connection (openai/anthropic/gemini/deepseek/ollama)'],
      ['/provider key <connId> <apiKey> [label]', 'Add API key credential'],
      ['/provider use <connId> <credId> [modelId]', 'Set active connection + credential'],
      ['/provider enable <id>', 'Enable a connection'],
      ['/provider disable <id>', 'Disable a connection'],
      ['/provider remove <id>', 'Remove a connection'],
      ['', ''],
      ['Model:', ''],
      ['/model list [connectionId]', 'List models for a connection'],
      ['/model <modelId>', 'Select a model (auto-detects connection)'],
      ['', ''],
      ['Vault:', ''],
      ['/vault unlock <password>', 'Unlock the vault'],
      ['/vault lock', 'Lock the vault'],
      ['/vault status', 'Show vault status'],
      ['/vault set-key <credentialId> <key>', 'Store an API key'],
      ['', ''],
      ['Agents:', ''],
      ['/agent <type> <prompt>', 'Spawn sub-agent (explore/executor/code-reviewer/plan/debugger)'],
      ['/agent list / cancel <id>', 'Manage agents'],
      ['', ''],
      ['Knowledge:', ''],
      ['/knowledge import <path>', 'Import a document (txt/md/pdf/docx)'],
      ['/knowledge list', 'List imported documents'],
      ['/knowledge search <query>', 'Search the knowledge base'],
      ['/knowledge delete <id>', 'Delete a document'],
      ['', ''],
      ['Skills:', ''],
      ['/skill list', 'List available skills'],
      ['/skill use <id>', 'Use a skill for the next message'],
      ['/skill off', 'Stop using current skill'],
      ['', ''],
      ['Other:', ''],
      ['/stats', 'Show usage statistics'],
      ['/help', 'Show this help'],
      ['/exit, /quit', 'Exit the CLI'],
    ];
    for (const [cmd, desc] of cmds) {
      if (!cmd) { console.log(desc); continue; }
      console.log(`  ${c.cyan(cmd.padEnd(42))} ${c.dim(desc)}`);
    }
    console.log();
  },

  async session(args: string) {
    const [sub, ...rest] = args.split(/\s+/);
    const val = rest.join(' ');

    switch (sub) {
      case 'new': {
        const now = new Date().toISOString();
        const session: ChatSession = {
          id: crypto.randomUUID(),
          title: val || 'New Session',
          providerId: activeProvider?.connectionId ?? 'none',
          modelId: activeProvider?.modelId ?? 'unknown',
          messageCount: 0,
          createdAt: now,
          updatedAt: now,
        };
        sessionRepo.create(session);
        activeSessionId = session.id;
        console.log(c.green(`Created session: ${session.title} (${session.id.slice(0, 8)})`));
        break;
      }
      case 'list': {
        const sessions = sessionRepo.list();
        if (sessions.length === 0) {
          console.log(c.dim('No sessions. Use /session new to create one.'));
        } else {
          for (const s of sessions) {
            const marker = s.id === activeSessionId ? c.green('▶') : ' ';
            console.log(` ${marker} ${c.bold(s.title.slice(0, 40))}  ${c.dim(`${s.messageCount} msgs · ${s.id.slice(0, 8)} · ${new Date(s.updatedAt).toLocaleDateString()}`)}`);
          }
        }
        break;
      }
      case 'switch': {
        const s = sessionRepo.getById(val);
        if (!s) { console.log(c.red('Session not found')); return; }
        activeSessionId = s.id;
        const msgs = messageRepo.getBySession(s.id);
        console.log(c.green(`Switched to: ${s.title} (${msgs.length} messages)`));
        break;
      }
      case 'delete': {
        messageRepo.deleteBySession(val);
        sessionRepo.delete(val);
        if (activeSessionId === val) activeSessionId = null;
        console.log(c.green('Session deleted'));
        break;
      }
      case 'export': {
        const [sessId, format = 'md'] = val.split(/\s+/);
        const s = sessionRepo.getById(sessId);
        if (!s) { console.log(c.red('Session not found')); return; }
        const msgs = messageRepo.getBySession(sessId);
        const outPath = resolvePath(process.cwd(), `session-${s.title.replace(/[^a-zA-Z0-9]/g, '_')}.${format}`);
        if (format === 'json') {
          writeFileSync(outPath, JSON.stringify({ session: s, messages: msgs }, null, 2), 'utf-8');
        } else {
          let md = `# ${s.title}\n\nModel: ${s.modelId} | Messages: ${s.messageCount} | Exported: ${new Date().toISOString()}\n\n---\n\n`;
          for (const m of msgs) {
            md += `### ${m.role.toUpperCase()}\n\n${m.content}\n\n`;
          }
          writeFileSync(outPath, md, 'utf-8');
        }
        console.log(c.green(`Exported to: ${outPath}`));
        break;
      }
      default:
        console.log(c.red('Usage: /session new|list|switch|delete|export <args>'));
    }
  },

  async provider(args: string) {
    const [sub, typeOrId, ...rest] = args.split(/\s+/);

    switch (sub) {
      case 'list': {
        if (connections.length === 0) {
          console.log(c.dim('No connections. Use /provider add <type>'));
        }
        for (const conn of connections) {
          const connCreds = credentials.filter(cr => cr.connectionId === conn.id);
          const status = conn.enabled ? c.green('ENABLED') : c.dim('disabled');
          const keyStatus = vault.isLocked() ? c.dim('?') : (connCreds.some(cr => vault.getKey(cr.id)) ? c.green(`${connCreds.length} key(s)`) : c.yellow('no key'));
          const isActive = conn.id === activeProvider?.connectionId ? c.cyan(' ← active') : '';
          console.log(`  ${conn.name.padEnd(20)} ${status} | ${keyStatus} | ${conn.models.length} models | ${conn.id.slice(0, 8)}${isActive}`);
          for (const cred of connCreds) {
            const credActive = cred.id === activeProvider?.credentialId ? c.cyan('  ▶ ') : '    ';
            console.log(`  ${credActive}${cred.label} (${cred.id.slice(0, 8)}...)`);
          }
        }
        break;
      }
      case 'add': {
        if (!typeOrId) { console.log(c.red('Usage: /provider add <openai|anthropic|gemini|deepseek|ollama>')); return; }
        const config = createDefaultProviderConnection(typeOrId as ProviderConnection['type']);
        config.enabled = true;
        connections.push(config);
        providerRepo.create(config);
        saveConnections();
        console.log(c.green(`Added connection: ${config.name} (${config.id.slice(0, 8)})`));
        if (!activeProvider) {
          activeProvider = {
            connectionId: config.id,
            credentialId: '',
            modelId: config.models[0]?.id ?? '',
          };
          saveActive();
          console.log(c.dim(`  Auto-selected model: ${activeProvider.modelId}`));
        }
        break;
      }
      case 'key': {
        const [connId, ...keyParts] = rest;
        const apiKey = keyParts.join(' ');
        if (!connId || !apiKey) { console.log(c.red('Usage: /provider key <connectionId> <apiKey> [label]')); return; }
        if (vault.isLocked()) { console.log(c.red('Vault is locked. Unlock first.')); return; }
        const conn = connections.find(cc => cc.id === connId);
        if (!conn) { console.log(c.red('Connection not found')); return; }
        const credential: ApiKeyCredential = {
          id: crypto.randomUUID(),
          connectionId: connId,
          label: `${conn.name} Key`,
          createdAt: new Date().toISOString(),
        };
        credentialRepo.create(credential);
        await vault.storeKey(credential.id, apiKey);
        credentials = credentialRepo.listAll();
        if (!activeProvider || activeProvider.connectionId === connId && !activeProvider.credentialId) {
          activeProvider = { connectionId: connId, credentialId: credential.id, modelId: conn.models[0]?.id ?? '' };
          saveActive();
        }
        console.log(c.green(`Credential added: ${credential.label} (${credential.id.slice(0, 8)})`));
        break;
      }
      case 'use': {
        const [connId, credId, modelId] = [typeOrId, rest[0], rest[1]];
        if (!connId || !credId) { console.log(c.red('Usage: /provider use <connectionId> <credentialId> [modelId]')); return; }
        const conn = connections.find(cc => cc.id === connId);
        if (!conn) { console.log(c.red('Connection not found')); return; }
        activeProvider = {
          connectionId: connId,
          credentialId: credId,
          modelId: modelId ?? conn.models[0]?.id ?? '',
        };
        saveActive();
        const credLabel = credentials.find(cr => cr.id === credId)?.label ?? credId;
        console.log(c.green(`Active: ${conn.name} / ${credLabel} / ${activeProvider.modelId}`));
        break;
      }
      case 'enable': {
        const p = connections.find(pp => pp.id === typeOrId);
        if (!p) { console.log(c.red('Connection not found')); return; }
        p.enabled = true;
        p.updatedAt = new Date().toISOString();
        providerRepo.update(p);
        saveConnections();
        console.log(c.green(`Enabled: ${p.name}`));
        break;
      }
      case 'disable': {
        const p = connections.find(pp => pp.id === typeOrId);
        if (!p) { console.log(c.red('Connection not found')); return; }
        p.enabled = false;
        p.updatedAt = new Date().toISOString();
        providerRepo.update(p);
        saveConnections();
        if (activeProvider?.connectionId === typeOrId) { activeProvider = null; }
        console.log(c.green(`Disabled: ${p.name}`));
        break;
      }
      case 'remove': {
        const idx = connections.findIndex(pp => pp.id === typeOrId);
        if (idx === -1) { console.log(c.red('Connection not found')); return; }
        const name = connections[idx].name;
        providerRepo.delete(typeOrId);
        connections.splice(idx, 1);
        saveConnections();
        if (activeProvider?.connectionId === typeOrId) { activeProvider = null; saveActive(); }
        console.log(c.green(`Removed: ${name}`));
        break;
      }
      default:
        console.log(c.red('Usage: /provider list|add|key|use|enable|disable|remove <args>'));
    }
  },

  async model(args: string) {
    if (!args) { console.log(c.red('Usage: /model <modelId> or /model list [connectionId]')); return; }

    if (args === 'list' || args.startsWith('list ')) {
      const pid = args.split(/\s+/)[1];
      const targetConns = pid ? connections.filter(p => p.id === pid) : connections;
      for (const p of targetConns) {
        console.log(c.bold(`\n${p.name} (${p.id.slice(0, 8)}):`));
        for (const m of p.models) {
          const isActive = m.id === activeProvider?.modelId ? c.cyan(' ← selected') : '';
          const price = `$${((m.pricing.inputPer1k + m.pricing.outputPer1k) / 1000).toFixed(4)}/1k`;
          console.log(`  ${m.name.padEnd(24)} ${m.tier.padEnd(10)} ${c.dim(price)} ${c.dim(`${m.contextWindow.toLocaleString()} ctx`)}${isActive}`);
        }
      }
      return;
    }

    // Select model by id
    for (const p of connections) {
      const model = p.models.find(m => m.id === args);
      if (model) {
        if (activeProvider) {
          activeProvider = { ...activeProvider, connectionId: p.id, modelId: model.id };
        } else {
          activeProvider = { connectionId: p.id, credentialId: '', modelId: model.id };
        }
        saveActive();
        console.log(c.green(`Selected: ${model.name} on ${p.name}`));
        console.log(c.dim(`  Tier: ${model.tier} · Context: ${model.contextWindow.toLocaleString()} · Price: $${(model.pricing.inputPer1k).toFixed(4)}/${(model.pricing.outputPer1k).toFixed(4)} per 1k`));
        return;
      }
    }
    console.log(c.red(`Model '${args}' not found in any connection`));
  },

  async vault(args: string) {
    const [sub, ...rest] = args.split(/\s+/);
    switch (sub) {
      case 'unlock': {
        const password = rest.join(' ');
        if (!password) { console.log(c.red('Usage: /vault unlock <password>')); return; }
        try {
          await vault.unlock(password);
          console.log(c.green('Vault unlocked'));
        } catch (err) {
          console.log(c.red(`${err instanceof Error ? err.message : String(err)}`));
        }
        break;
      }
      case 'lock':
        vault.lock();
        console.log(c.green('Vault locked'));
        break;
      case 'status':
        console.log(`Vault: ${vault.isLocked() ? c.yellow('LOCKED') : c.green('UNLOCKED')}`);
        if (!vault.isLocked()) {
          const keys = vault.getAllKeys();
          if (keys.length === 0) {
            console.log(c.dim('  No keys stored'));
          } else {
            for (const k of keys) {
              console.log(`  ${k.credentialId}: ${k.label}`);
            }
          }
        }
        break;
      case 'set-key': {
        const [credId, ...keyParts] = rest;
        const key = keyParts.join(' ');
        if (!credId || !key) { console.log(c.red('Usage: /vault set-key <credentialId> <api-key>')); return; }
        if (vault.isLocked()) { console.log(c.red('Vault is locked. Unlock first.')); return; }
        await vault.storeKey(credId, key);
        console.log(c.green(`Key stored for credential ${credId}`));
        break;
      }
      default:
        console.log(c.red('Usage: /vault unlock|lock|status|set-key <args>'));
    }
  },

  async agent(args: string) {
    const [sub, ...rest] = args.split(/\s+/);
    if (!sub) { console.log(c.red('Usage: /agent <type> <prompt> or /agent list')); return; }

    if (sub === 'list') {
      const agents = agentManager.listAgents();
      if (agents.length === 0) console.log(c.dim('No agents. Use /agent <type> <prompt> to spawn one.'));
      for (const a of agents) {
        const statusIcon = a.status === 'running' ? c.yellow('●') : a.status === 'done' ? c.green('✓') : c.red('✗');
        console.log(`  ${statusIcon} ${a.type.padEnd(16)} ${a.status.padEnd(8)} ${a.agentId.slice(0, 8)}...`);
      }
      return;
    }

    if (sub === 'cancel') {
      const cancelled = agentManager.cancelAgent(rest[0]);
      console.log(cancelled ? c.green('Agent cancelled') : c.red('Agent not found or already done'));
      return;
    }

    // Spawn agent
    const type = sub;
    const prompt = rest.join(' ');
    if (!prompt) { console.log(c.red('Usage: /agent <type> <prompt>')); return; }

    if (!activeProvider) { console.log(c.red('No active connection. Use /provider use first.')); return; }

    const config = {
      type: type as 'explore' | 'executor' | 'code-reviewer' | 'plan' | 'debugger' | 'general-purpose',
      prompt,
      runInBackground: true,
    };

    console.log(c.yellow(`Spawning ${type} agent...`));
    (async () => {
      let output = '';
      for await (const ev of agentManager.spawn(config, connections, (credId) => vault.getKey(credId) ?? '', activeProvider!, engine)) {
        if (ev.type === 'agent-delta') {
          process.stdout.write(ev.content);
          output += ev.content;
        } else if (ev.type === 'agent-done') {
          console.log(c.dim(`\n[Agent ${ev.result.type} done: ${ev.result.toolCalls} tools, ${ev.result.tokensUsed}t, ${ev.result.duration}ms]\n`));
        } else if (ev.type === 'agent-error') {
          console.log(c.red(`\n[Agent error: ${ev.error}]\n`));
        }
      }
    })();
  },

  async knowledge(args: string) {
    const [sub, ...rest] = args.split(/\s+/);
    switch (sub) {
      case 'import': {
        const path = rest.join(' ');
        if (!path) { console.log(c.red('Usage: /knowledge import <path>')); return; }
        try {
          const doc = await knowledgeEngine.importDocument(path);
          console.log(c.green(`Imported: ${doc.title} (${doc.chunkCount} chunks)`));
        } catch (err) {
          console.log(c.red(`${err instanceof Error ? err.message : String(err)}`));
        }
        break;
      }
      case 'list': {
        const docs = await knowledgeEngine.listDocuments();
        if (docs.length === 0) {
          console.log(c.dim('No documents. Use /knowledge import <path>'));
        } else {
          for (const d of docs) {
            console.log(`  ${c.bold(d.title.padEnd(30))} ${d.fileType.padEnd(5)} ${c.dim(`${d.chunkCount} chunks · ${new Date(d.importedAt).toLocaleDateString()}`)}`);
          }
        }
        break;
      }
      case 'search': {
        const query = rest.join(' ');
        if (!query) { console.log(c.red('Usage: /knowledge search <query>')); return; }
        const results = await knowledgeEngine.search(query, 5);
        if (results.length === 0) {
          console.log(c.dim('No results found.'));
        } else {
          for (const r of results) {
            console.log(`\n  ${c.bold(r.documentTitle)} ${c.dim(`(${(r.relevanceScore * 100).toFixed(1)}%)`)}`);
            console.log(`  ${c.dim(r.content.slice(0, 200))}${r.content.length > 200 ? '...' : ''}`);
          }
          console.log();
        }
        break;
      }
      case 'delete': {
        const id = rest[0];
        if (!id) { console.log(c.red('Usage: /knowledge delete <id>')); return; }
        await knowledgeEngine.deleteDocument(id);
        console.log(c.green('Document deleted'));
        break;
      }
      default:
        console.log(c.red('Usage: /knowledge import|list|search|delete <args>'));
    }
  },

  async skill(args: string) {
    const [sub, id] = args.split(/\s+/);
    switch (sub) {
      case 'list': {
        const skills = skillEngine.listSkills();
        for (const s of skills) {
          const active = s.id === activeSkillId ? c.cyan(' ← active') : '';
          console.log(`  ${c.bold(s.name.padEnd(24))} ${c.dim(s.category)} ${s.tags.map(t => '#' + t).join(' ')}${active}`);
          console.log(`  ${c.dim(s.description)}`);
          console.log();
        }
        break;
      }
      case 'use': {
        if (!id) { console.log(c.red('Usage: /skill use <id>')); return; }
        const skill = skillEngine.getSkill(id);
        if (!skill) { console.log(c.red('Skill not found. Use /skill list')); return; }
        activeSkillId = skill.id;
        console.log(c.green(`Active skill: ${skill.name}`));
        console.log(c.dim(`  ${skill.promptTemplate.slice(0, 150)}...`));
        break;
      }
      case 'off':
        activeSkillId = null;
        console.log(c.green('Skill deactivated'));
        break;
      default:
        console.log(c.red('Usage: /skill list|use|off'));
    }
  },

  async stats() {
    const totalUsage = usageRepo.getTotalUsage();
    const byModel = usageRepo.getUsageByModel();
    const daily = usageRepo.getDailyUsage(7);
    const sessions = sessionRepo.list();

    console.log(c.bold('\nUsage Statistics\n'));
    console.log(`  Total Tokens:  ${totalUsage.totalTokens.toLocaleString()}`);
    console.log(`  Total Cost:    $${totalUsage.totalCost.toFixed(4)}`);
    console.log(`  Requests:      ${usageRepo.getRequestCount()}`);
    console.log(`  Active Sessions: ${usageRepo.getActiveSessions()}`);

    if (byModel.length > 0) {
      console.log(c.bold('\n  By Model:'));
      for (const m of byModel) {
        const bar = '█'.repeat(Math.min(30, Math.round((m.tokens / byModel[0].tokens) * 30)));
        console.log(`  ${m.modelId.padEnd(30)} ${c.cyan(bar)} ${m.tokens.toLocaleString()} tokens · $${m.cost.toFixed(4)}`);
      }
    }

    if (daily.length > 0) {
      console.log(c.bold('\n  Daily (last 7 days):'));
      const maxT = Math.max(...daily.map(d => d.tokens));
      for (const d of daily) {
        const bar = '█'.repeat(maxT > 0 ? Math.round((d.tokens / maxT) * 30) : 0);
        console.log(`  ${d.date}  ${c.cyan(bar)} ${d.tokens.toLocaleString()}`);
      }
    }
    console.log();
  },

  async exit() {
    console.log(c.dim('\nGoodbye.\n'));
    vault?.lock();
    if (activeSessionId && messageRepo) {
      const msgs = messageRepo.getBySession(activeSessionId);
      if (msgs.length > 0) {
        sessionRepo.update(activeSessionId, {
          messageCount: msgs.length,
          updatedAt: new Date().toISOString(),
        } as Partial<ChatSession>);
      }
    }
    closeDatabase();
    process.exit(0);
  },
};

// ─── REPL ──────────────────────────────────────────────────────
async function main(): Promise<void> {
  await initialize();

  // Auto-load first session
  const sessions = sessionRepo.list();
  if (sessions.length > 0) {
    activeSessionId = sessions[0].id;
    console.log(c.dim(`Resumed session: ${sessions[0].title}`));
  }

  // Auto-select first enabled connection if no active
  if (!activeProvider) {
    const enabled = connections.filter(p => p.enabled);
    if (enabled.length > 0) {
      const conn = enabled[0];
      const connCreds = credentials.filter(cr => cr.connectionId === conn.id);
      activeProvider = {
        connectionId: conn.id,
        credentialId: connCreds[0]?.id ?? '',
        modelId: conn.models[0]?.id ?? '',
      };
      saveActive();
      console.log(c.dim(`Active: ${conn.name} / ${activeProvider.modelId}`));
    }
  } else {
    const conn = connections.find(cc => cc.id === activeProvider!.connectionId);
    if (conn) {
      console.log(c.dim(`Active: ${conn.name} / ${activeProvider.modelId}`));
    }
  }

  console.log(c.dim('Type /help for commands, or just type a message to chat.\n'));

  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    prompt: c.cyan('> '),
  });

  rl.prompt();

  rl.on('line', async (line: string) => {
    const trimmed = line.trim();
    if (!trimmed) {
      rl.prompt();
      return;
    }

    try {
      if (trimmed.startsWith('/')) {
        const spaceIdx = trimmed.indexOf(' ');
        const cmd = spaceIdx === -1 ? trimmed.slice(1) : trimmed.slice(1, spaceIdx);
        const args = spaceIdx === -1 ? '' : trimmed.slice(spaceIdx + 1);

        const handler = commands[cmd];
        if (handler) {
          await handler(args);
        } else if (cmd === 'quit') {
          await commands.exit('');
          return;
        } else {
          console.log(c.red(`Unknown command: /${cmd}. Type /help`));
        }
      } else {
        await chat(trimmed);
      }
    } catch (err) {
      console.log(c.red(`Error: ${err instanceof Error ? err.message : String(err)}`));
    }

    rl.prompt();
  });

  rl.on('close', async () => {
    await commands.exit('');
  });
}

main().catch((err) => {
  console.error(c.red(`Fatal: ${err instanceof Error ? err.message : String(err)}`));
  process.exit(1);
});
