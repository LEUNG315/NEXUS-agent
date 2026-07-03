// @nexus-ai/core — AI provider harness with streaming, routing, and policy

export const VERSION = '0.1.0';

// Providers
export { BaseProvider } from './providers/BaseProvider.js';
export type { RetryOptions } from './providers/BaseProvider.js';
export { OpenAIProvider } from './providers/OpenAIProvider.js';
export { AnthropicProvider } from './providers/AnthropicProvider.js';
export { GeminiProvider } from './providers/GeminiProvider.js';
export { DeepSeekProvider } from './providers/DeepSeekProvider.js';
export { OpenRouterProvider } from './providers/OpenRouterProvider.js';
export { OllamaProvider } from './providers/OllamaProvider.js';
export { ProviderFactory } from './providers/ProviderFactory.js';

// Engine
export { HarnessEngine } from './engine/HarnessEngine.js';
export { Router } from './engine/Router.js';
export type { IntentLabel, IntentClassification } from './engine/Router.js';
export { ContextAssembler } from './engine/ContextAssembler.js';
export { ContextCompressor } from './engine/ContextCompressor.js';
export type { CompressionStats } from './engine/ContextCompressor.js';
export { buildSystemPrompt, BASE_IDENTITY, OUTPUT_STYLES, AGENT_PROTOCOL } from './engine/SystemPrompt.js';
export type { SystemPromptOptions, SystemPromptResult } from './engine/SystemPrompt.js';
export { ResponseNormalizer } from './engine/ResponseNormalizer.js';
export { OutputStyleFilter, getOutputStyleFilter } from './engine/ResponseNormalizer.js';
export { CostCascade, estimateComplexity } from './engine/CostCascade.js';
export type { ModelLadderEntry, RouteDecision, TaskOutcome } from './engine/CostCascade.js';
export { MemoryExtractor } from './engine/MemoryExtractor.js';
export type { ExtractionResult } from './engine/MemoryExtractor.js';
export { CachePrefixHasher, getCachePrefixHasher, resetCachePrefixHasher } from './engine/CachePrefixHasher.js';
export type { PrefixSnapshot, PrefixDiagnostics } from './engine/CachePrefixHasher.js';
export { CacheBreakDetector, getCacheBreakDetector, resetCacheBreakDetector } from './engine/CacheBreakDetector.js';
export type { CacheStateSnapshot, CacheBreakResult } from './engine/CacheBreakDetector.js';

// ── Re-export ToolExecutor from engine ──
export { ToolExecutor } from './engine/ToolExecutor.js';

// Tools
export { ToolRegistry } from './tools/ToolRegistry.js';
export { ToolPermissionManager, isSafeBash, isDangerousBash, getBashDangerLevel, parseBashCommand, checkBashPermission } from './tools/ToolPermissionManager.js';
export type { PermissionMode, BashNode } from './tools/ToolPermissionManager.js';
export { SmartApproval } from './tools/SmartApproval.js';
export { PersistentShell } from './tools/shell/PersistentShell.js';
export { BackgroundTaskTracker, getBackgroundTaskTracker, setBackgroundTaskTracker } from './tools/BackgroundTaskTracker.js';

// Built-in tools
export { fileReadTool } from './tools/builtin/file-read.js';
export { webFetchTool } from './tools/builtin/web-fetch.js';
export { browserNavigateTool, browserClickTool, browserScreenshotTool, browserTypeTool, browserSnapshotTool } from './tools/builtin/browser.js';
export { knowledgeSearchTool, setKnowledgeEngineGetter } from './tools/builtin/knowledge-search.js';
export { grepTool } from './tools/builtin/grep.js';
export { globTool } from './tools/builtin/glob.js';
export { webSearchTool, setWebSearchConfigGetter } from './tools/builtin/web-search.js';
export { bashTool } from './tools/builtin/bash.js';
export { writeTool } from './tools/builtin/write.js';
export { editTool } from './tools/builtin/edit.js';
export { taskCreateTool, taskUpdateTool, taskGetTool, taskListTool, todoWriteTool, taskDeleteTool } from './tools/builtin/task.js';
export { askUserQuestionTool } from './tools/builtin/ask-user-question.js';
export { enterPlanModeTool, exitPlanModeTool } from './tools/builtin/plan.js';

// Policy
export { RateLimiter } from './policy/RateLimiter.js';
export { FallbackManager } from './policy/FallbackManager.js';
export { classifyError } from './policy/ProviderErrorClassifier.js';
export type { ErrorCategory, ClassifiedError } from './policy/ProviderErrorClassifier.js';
export { UsageTracker } from './policy/UsageTracker.js';
export { MetricsCollector, getMetricsCollector } from './policy/MetricsCollector.js';
export { PrometheusMetricsServer } from './policy/MetricsServer.js';
export type { MetricsServerConfig } from './policy/MetricsServer.js';
export { DriftDetector } from './policy/DriftDetector.js';
export type { DriftConfig, DriftCheck } from './policy/DriftDetector.js';

// Security
export { PIIRedactor } from './security/PIIRedactor.js';
export { AuditLogger, getAuditLogger, parseTraceParent } from './security/AuditLogger.js';
export type { AuditEntry, AuditSpan } from './security/AuditLogger.js';
export { checkInjection } from './security/InjectionCheck.js';
export { validatePath } from './security/PathCheck.js';
export { checkSSRF } from './security/SSRFCheck.js';
export { ProcessSandbox, sanitizeEnv } from './security/ProcessSandbox.js';

// Workflow
export { WorkflowEngine, pipeline, parallel, runWorkflow, loopUntilDry } from './workflow/WorkflowEngine.js';
export type { TokenBudget, AgentOpts, AgentFn, WorkflowRunResult } from './workflow/WorkflowEngine.js';
export { ANALYZE_PROJECT, RESEARCH_TOPIC, BUILTIN_WORKFLOWS } from './workflow/builtin-workflows.js';

// Sweep (parameter batch execution)
export { SweepEngine } from './engine/SweepEngine.js';
export type { SweepParam, SweepConfig, SweepRun, SweepResult } from './engine/SweepEngine.js';

// Plugin
export { PluginManager } from './plugin/PluginManager.js';

// Agent
export { AgentManager } from './agent/AgentManager.js';
export type { AgentStatus } from './agent/AgentManager.js';
export { agentTool } from './tools/builtin/agent.js';

// Hooks system
export { HookManager } from './hooks/HookManager.js';
export { HookMatcher } from './hooks/HookMatcher.js';
export type { HookEvent, HookType, HookDefinition, HookContext, HookExecutionResult, HookConfig } from './hooks/HookTypes.js';

// Cron scheduling
export { CronScheduler } from './scheduling/CronScheduler.js';
export { cronCreateTool, cronListTool, cronDeleteTool } from './tools/builtin/cron.js';

// Scheduling + messaging
export { scheduleWakeupTool, setSchedulerForWakeup } from './tools/builtin/schedule-wakeup.js';
export { sendMessageTool, setAgentManagerForSendMessage } from './tools/builtin/send-message.js';

// Task management
export { taskOutputTool } from './tools/builtin/task-output.js';
export { taskStopTool } from './tools/builtin/task-stop.js';

// Notebook editing
export { notebookEditTool } from './tools/builtin/notebook-edit.js';

// Worktree tools
export { enterWorktreeTool } from './tools/builtin/enter-worktree.js';
export { exitWorktreeTool } from './tools/builtin/exit-worktree.js';

// CC-parity tools (Phase 19)
export { projectsTool, artifactTool, pushNotificationTool } from './tools/builtin/cc-parity-tools.js';

// Monitor
export { monitorTool } from './tools/builtin/monitor.js';

// LSP
export { lspTool } from './tools/builtin/lsp.js';

// PowerShell
export { powerShellTool } from './tools/builtin/powershell.js';

// Tool search + MCP resources
export { toolSearchTool, setToolSearchRegistry, listMcpResourcesTool, readMcpResourceTool } from './tools/builtin/tool-search.js';
export { waitForMcpServersTool } from './tools/builtin/wait-for-mcp-servers.js';

// MCP client
export { MCPClient } from './mcp/MCPClient.js';
export { mcpAddServerTool, mcpListServersTool, mcpListToolsTool, mcpCallTool, mcpAddHttpServerTool } from './tools/builtin/mcp.js';
export { mcpOAuthAuthorizeTool, mcpOAuthExchangeTool, generatePKCEChallenge, getStoredToken, storeToken, refreshTokenIfNeeded, discoverOAuthMetadata } from './tools/builtin/mcp-oauth.js';

// Checkpoints
export { CheckpointManager, getCheckpointManager } from './tools/CheckpointManager.js';

// Config
export { SettingsChain } from './config/SettingsChain.js';

// New tools (Phase 9)
export { lsTool } from './tools/builtin/ls.js';
export { multiEditTool } from './tools/builtin/multi-edit.js';

// Agent teams
export { AgentTeam } from './agent/AgentTeam.js';
export type { TeamConfig, Team } from './agent/AgentTeam.js';
export { AgentDispatcher } from './agent/AgentDispatcher.js';
export type { TaskNode, TaskResult, DispatchResult } from './agent/AgentDispatcher.js';
export { ParallelAgentCluster } from './agent/ParallelAgentCluster.js';
export type { Subtask, ClusterResult, ClusterRunResult } from './agent/ParallelAgentCluster.js';
export { TheoryAgent } from './agent/TheoryAgent.js';
export type { TheoryValidationRequest, TheoryValidationResult, TheoryIssue } from './agent/TheoryAgent.js';
export { RetrospectiveAgent } from './agent/RetrospectiveAgent.js';
export type { RetrospectiveInput, RetrospectiveLesson } from './agent/RetrospectiveAgent.js';
export { ExpertPanel } from './agent/ExpertPanel.js';
export type { ExpertRole, PanelMember, PanelVote, PanelResult } from './agent/ExpertPanel.js';

// Evolution layer (Phase 11)
export { ExperienceCollector } from './evolution/ExperienceCollector.js';
export type { ExperienceEntry, ExperienceAction, ExperienceStats } from './evolution/ExperienceCollector.js';
export { LessonGenerator } from './evolution/LessonGenerator.js';
export type { Lesson, DistillationResult } from './evolution/LessonGenerator.js';
export { PolicyUpdater } from './evolution/PolicyUpdater.js';
export type { PolicyRule, ActivePolicy, PolicyChange } from './evolution/PolicyUpdater.js';
export { ToolGeneration } from './evolution/ToolGeneration.js';
export type { ToolCallPattern, GeneratedTool } from './evolution/ToolGeneration.js';
export { formatDashboard, dashboardSummary } from './evolution/EvolutionDashboard.js';
export type { DashboardData } from './evolution/EvolutionDashboard.js';

// Closed-loop engines (Phase 12)
export { CodeLoop } from './evolution/CodeLoop.js';
export type { CodeLoopConfig, CodeLoopRun, CodeFixer } from './evolution/CodeLoop.js';
export { ExperimentLoop } from './evolution/ExperimentLoop.js';
export type { ExperimentLoopConfig, ExperimentLoopResult, NumericalConstraints, NumericalViolation } from './evolution/ExperimentLoop.js';
export { KnowledgeLoop } from './evolution/KnowledgeLoop.js';
export type { KnowledgeLoopInput, KnowledgeLoopResult } from './evolution/KnowledgeLoop.js';
export { EvolutionLoop } from './evolution/EvolutionLoop.js';
export type { EvolutionLoopConfig, EvolutionLoopResult } from './evolution/EvolutionLoop.js';

// State store (Phase 11)
export { StateStore, getStateStore } from './engine/StateStore.js';
export type { TodoItem, PlanState, PendingApproval, AgentTask, SessionState } from './engine/StateStore.js';
export { TodoStore, getTodoStore } from './engine/TodoStore.js';
export type { TodoListStatus, PlanTodoView } from './engine/TodoStore.js';
export { ResumeManager, getResumeManager } from './engine/ResumeManager.js';
export type { ResumeResult } from './engine/ResumeManager.js';
export { SessionCheckpointManager, getSessionCheckpointManager } from './engine/SessionCheckpointManager.js';
export type { SessionCheckpoint } from './engine/SessionCheckpointManager.js';

// Research capability layer (Phase 18)
export { ExperimentStore, getExperimentStore } from './engine/ExperimentStore.js';
export type { ExperimentRecord, ExperimentQuery } from './engine/ExperimentStore.js';
export { HypothesisStore, getHypothesisStore } from './engine/HypothesisStore.js';
export type { Hypothesis, EvidenceEntry } from './engine/HypothesisStore.js';
export { RESEARCH_STAGES, getStageConstraints as getResearchStageConstraints, isToolPermittedInStage, nextResearchStage, getStagePipelineProgress, canAutoAdvance, tryAutoAdvance } from './engine/ResearchStageMachine.js';
export type { ResearchStage, StageConstraints as ResearchStageConstraints, StageProgress } from './engine/ResearchStageMachine.js';
export { MODE_CONFIGS, modeToThinkingEffort, getModeConfig, getEffectivePermissionMode, buildModePromptInjection, getModeSummary, getStageConstraints, buildStagePipelineProgress, getNextStageId, getFirstStageId, getModeFilteredToolNames, isToolAllowed, getModePreferredModelTier, getStageSensorConfig, READ_ONLY_TOOLS, READ_WRITE_TOOLS, ALL_TOOLS, MODE_TOOL_ALLOWLISTS } from './engine/ModeSystem.js';
export type { SystemMode, ModeConfig, StageConstraints, StageSensorConfig } from './engine/ModeSystem.js';

// Cross-conversation memory system (Phase 19)
export { OrganizedMemoryStore, getOrganizedMemoryStore, resetOrganizedMemoryStore } from './engine/OrganizedMemoryStore.js';
export type { MemoryType, MemoryCategory, MemoryFrontmatter, MemoryRecord, ConflictDetection } from './engine/OrganizedMemoryStore.js';
export { RulesSystem, getRulesSystem, resetRulesSystem } from './engine/RulesSystem.js';
export type { Rule } from './engine/RulesSystem.js';
export { KnowledgeDistiller, getKnowledgeDistiller, resetKnowledgeDistiller } from './engine/KnowledgeDistiller.js';
export type { KnowledgeCategory, KnowledgeEntry } from './engine/KnowledgeDistiller.js';
export { GlobalMemory, getGlobalMemory, resetGlobalMemory } from './engine/GlobalMemory.js';
export type { GlobalImpression } from './engine/GlobalMemory.js';

// Autonomous tool development (Phase 20 — ToolShed)
export { ToolShed, getToolShed, resetToolShed } from './engine/ToolShed.js';
export type { ToolShedEntry, ToolGapSignal, ToolShedStats } from './engine/ToolShed.js';
export { replTool } from './tools/builtin/repl.js';
export { bashOutputTool } from './tools/builtin/bash-output.js';
export { killBashCommandTool } from './tools/builtin/kill-bash-command.js';
export { slashCommandTool, setSlashCommandHandler } from './tools/builtin/slash-command.js';
export { skillTool, setSkillInvoker } from './tools/builtin/skill.js';
export { createWorkflowTool } from './tools/builtin/workflow-tool.js';
export { webAuthTool } from './tools/builtin/web-auth.js';
