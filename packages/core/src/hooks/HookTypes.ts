// Hook type definitions for the Nexus AI hooks system
// Claude Code parity: 29 events, 5 handler types, 3-level matcher group nesting

export type HookEvent =
  // Tool lifecycle
  | 'PreToolUse'
  | 'PostToolUse'
  | 'PostToolUseFailure'
  | 'PostToolBatch'
  // User interaction
  | 'UserPromptSubmit'
  | 'UserPromptExpansion'
  | 'PermissionRequest'
  | 'PermissionDenied'
  // Session lifecycle
  | 'SessionStart'
  | 'SessionEnd'
  | 'Stop'
  | 'StopFailure'
  | 'Setup'
  // Context management
  | 'PreCompact'
  | 'PostCompact'
  | 'InstructionsLoaded'
  // Subagent lifecycle
  | 'SubagentStart'
  | 'SubagentStop'
  // Task lifecycle
  | 'TaskCreated'
  | 'TaskCompleted'
  // Team events
  | 'TeammateIdle'
  // Messages
  | 'PreMessageSend'
  | 'PostMessageReceive'
  | 'MessageDisplay'
  // File & config watch
  | 'FileChanged'
  | 'ConfigChanged'
  | 'CwdChanged'
  // Notifications & alerts
  | 'Notification'
  | 'Idle'
  // Checkpoints & worktrees
  | 'Checkpoint'
  | 'WorktreeCreate'
  | 'WorktreeRemove'
  // MCP elicitation
  | 'Elicitation'
  | 'ElicitationResult';

export type HookType = 'command' | 'http' | 'prompt' | 'mcp_tool' | 'agent';

// ── Matcher group (CC parity: 3-level nesting) ──────────────

export interface HookMatcherPattern {
  /** Tool name or event-specific matcher (e.g., "Bash", "Edit|Write", "Bash(npm *)") */
  pattern: string;
  /** Whether this is a negated matcher (skip this hook) */
  negate: boolean;
}

/** A group of hooks sharing a common matcher, all fired together when matched. */
export interface HookMatcherGroup {
  /** Matcher expression (e.g., "Bash", "Write|Edit", ".*") */
  matcher?: string;
  /** Hooks in this group */
  hooks: HookDefinition[];
}

// ── Hook definition ──────────────────────────────────────────

export type PermissionDecision = 'allow' | 'deny' | 'ask' | 'defer';

export interface HookDefinition {
  /** Unique hook ID */
  id: string;
  /** Which event triggers this hook */
  event: HookEvent;
  /** Whether the hook is enabled */
  enabled: boolean;
  /** Matcher to filter when the hook fires (inline matcher, can also use matcher groups) */
  matcher?: string;
  /** Hook type */
  type: HookType;
  /** For 'command' type: shell command to execute */
  command?: string;
  /** For 'http' type: URL to POST to */
  url?: string;
  /** For 'prompt' type: prompt to inject for LLM evaluation */
  prompt?: string;
  /** For 'mcp_tool' type: MCP tool name and server */
  mcpTool?: string;
  mcpServer?: string;
  /** For 'agent' type: subagent prompt for multi-turn evaluation */
  agentPrompt?: string;
  /** For 'agent' type: model override (defaults to session model) */
  agentModel?: string;
  /** For 'agent' type: thinking effort override */
  agentEffort?: 'off' | 'quick' | 'deep' | 'research';
  /** Working directory for command execution */
  cwd?: string;
  /** Timeout in milliseconds */
  timeout?: number;
  /** Environment variables to pass */
  env?: Record<string, string>;
}

// ── Hook context ─────────────────────────────────────────────

export interface HookContext {
  /** Event that triggered the hook */
  event: HookEvent;
  /** Tool name (for PreToolUse/PostToolUse) */
  toolName?: string;
  /** Tool arguments */
  toolArgs?: Record<string, unknown>;
  /** Tool result (for PostToolUse) */
  toolResult?: string;
  /** Error (for PostToolUseFailure) */
  error?: string;
  /** Session ID */
  sessionId?: string;
  /** Agent ID (for SubagentStart/SubagentStop) */
  agentId?: string;
  /** Agent type (for SubagentStart) */
  agentType?: string;
  /** User prompt (for UserPromptSubmit) */
  userPrompt?: string;
  /** Task ID (for TaskCreated/TaskCompleted) */
  taskId?: string;
  /** Task subject */
  taskSubject?: string;
  /** Plugin root directory */
  pluginRoot?: string;
  /** Working directory */
  cwd: string;
  /** Environment variables available */
  env: Record<string, string>;
}

// ── Execution result ─────────────────────────────────────────

export interface HookExecutionResult {
  hookId: string;
  /** CC semantics: 0=continue, 1=hide error from LLM (show to user), 2=block (show to both) */
  exitCode: number;
  stdout: string;
  stderr: string;
  duration: number;
  blocked: boolean;       // exitCode >= 2
  hideErrorFromLLM: boolean; // exitCode === 1 — user sees error, model doesn't

  // PreToolUse decision control (CC parity)
  permissionDecision?: PermissionDecision;
  permissionDecisionReason?: string;
  /** Modified input — for PreToolUse, the hook can mutate tool args */
  updatedInput?: Record<string, unknown>;

  // Stop hook completeness decision
  stopDecision?: 'approve' | 'block';
  stopDecisionReason?: string;

  // Injected additional context (for SessionStart, UserPromptSubmit)
  additionalContext?: string;
  /** Whether to retry after PermissionDenied */
  retry?: boolean;
}

// ── Hook config (CC parity: event → matcher groups) ──────────

export interface HookConfig {
  /** CC-style: top-level event key → array of matcher groups */
  hooks?: Record<HookEvent, HookMatcherGroup[]>;
  /** Legacy flat list (also supported) */
  flat?: HookDefinition[];
}
