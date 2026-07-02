import { registerChatIpc, setEngine, setProviders, setApiKeyGetter } from '../ipc/chat.ipc.js';
import { registerProviderIpc, setProviderRepository } from '../ipc/provider.ipc.js';
import { registerVaultIpc, setVault, getVault } from '../ipc/vault.ipc.js';
import { registerSessionIpc, setRepositories } from '../ipc/session.ipc.js';
import { registerKnowledgeIpc, setKnowledgeEngine } from '../ipc/knowledge.ipc.js';
import { registerExportIpc, setExportRepositories } from '../ipc/export.ipc.js';
import { registerDashboardIpc, setDashboardRepositories } from '../ipc/dashboard.ipc.js';
import { registerSettingsIpc, setEngineForSettings } from '../ipc/settings.ipc.js';
import { getDatabase, SessionRepository, MessageRepository, ProviderRepository, UsageRepository, Vault, FileStore, PathResolver } from '@nexus-ai/storage';
import { HarnessEngine, Router, ContextAssembler, UsageTracker, ProviderFactory, setKnowledgeEngineGetter } from '@nexus-ai/core';
import { KnowledgeEngine, DocumentImporter, Chunker, Embedder, VectorStore, Retriever } from '@nexus-ai/memory';

export class AppService {
  private initialized = false;
  private engine!: HarnessEngine;
  private sessionRepo!: SessionRepository;
  private messageRepo!: MessageRepository;
  private providerRepo!: ProviderRepository;
  private vault!: Vault;
  private pathResolver!: PathResolver;
  private router!: Router;
  private usageTracker!: UsageTracker;
  private usageRepo!: UsageRepository;
  private knowledgeEngine!: KnowledgeEngine;

  async initialize(): Promise<void> {
    if (this.initialized) return;

    // Initialize storage
    this.pathResolver = new PathResolver();
    this.pathResolver.ensureDirectories();

    const db = getDatabase(this.pathResolver.getDbPath());

    this.sessionRepo = new SessionRepository();
    this.messageRepo = new MessageRepository();
    this.providerRepo = new ProviderRepository();
    this.usageRepo = new UsageRepository();

    // Initialize vault
    const fileStore = new FileStore();
    this.vault = new Vault(fileStore);

    // Initialize harness-core
    const providerFactory = new ProviderFactory();
    const contextAssembler = new ContextAssembler();
    this.router = new Router();
    this.usageTracker = new UsageTracker();

    this.engine = new HarnessEngine(
      providerFactory,
      contextAssembler,
      this.router,
      this.usageTracker,
    );

    // Initialize knowledge engine
    const documentImporter = new DocumentImporter();
    const chunker = new Chunker();
    const vectorStore = new VectorStore();
    const embedder = new Embedder({
      apiKey: '',
      model: 'text-embedding-3-small',
    });
    const retriever = new Retriever();
    this.knowledgeEngine = new KnowledgeEngine(
      documentImporter,
      chunker,
      embedder,
      vectorStore,
      retriever,
    );

    // Wire IPC dependencies
    setEngine(this.engine);
    setProviders(this.providerRepo.list());
    setApiKeyGetter((providerId: string) => this.vault.getKey(providerId) ?? '');
    setProviderRepository(this.providerRepo);
    setVault(this.vault);
    setRepositories(this.sessionRepo, this.messageRepo);
    setKnowledgeEngine(this.knowledgeEngine);
    setKnowledgeEngineGetter(() => this.knowledgeEngine);
    setExportRepositories(this.sessionRepo, this.messageRepo);
    setDashboardRepositories(this.usageRepo, this.sessionRepo, this.messageRepo);
    setEngineForSettings(this.engine);

    // Register IPC handlers
    this.registerIpcHandlers();

    this.initialized = true;
    console.log('[AppService] Initialized successfully');
  }

  private registerIpcHandlers(): void {
    registerChatIpc();
    registerProviderIpc();
    registerVaultIpc();
    registerSessionIpc();
    registerKnowledgeIpc();
    registerExportIpc();
    registerDashboardIpc();
    registerSettingsIpc();
  }

  async shutdown(): Promise<void> {
    console.log('[AppService] Shutdown');
    this.vault?.lock();
    this.initialized = false;
  }
}
