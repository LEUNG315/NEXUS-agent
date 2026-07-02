export type PluginHook = 'on-startup' | 'on-message' | 'on-response' | 'on-tool-call';

export type HookEventType =
  | 'PreToolUse' | 'PostToolUse' | 'PostToolUseFailure' | 'PostToolBatch'
  | 'UserPromptSubmit' | 'UserPromptExpansion' | 'PermissionRequest' | 'PermissionDenied'
  | 'SessionStart' | 'SessionEnd' | 'Stop' | 'StopFailure' | 'Setup'
  | 'PreCompact' | 'PostCompact' | 'InstructionsLoaded'
  | 'SubagentStart' | 'SubagentStop'
  | 'TaskCreated' | 'TaskCompleted'
  | 'TeammateIdle'
  | 'PreMessageSend' | 'PostMessageReceive' | 'MessageDisplay'
  | 'FileChanged' | 'ConfigChanged' | 'CwdChanged'
  | 'Notification' | 'Idle'
  | 'Checkpoint' | 'WorktreeCreate' | 'WorktreeRemove'
  | 'Elicitation' | 'ElicitationResult';

export interface PluginToolDef {
  name: string;
  description: string;
  parameters: {
    type: 'object';
    properties: Record<string, { type: string; description?: string; enum?: string[] }>;
    required?: string[];
  };
  handler: string;
  timeout?: number;
  requiresConfirmation?: boolean;
}

export interface PluginCommandDef {
  name: string;
  description: string;
  source?: string;
  handler: string;
  /** Argument hint shown before user types (CC parity: argument-hint) */
  argumentHint?: string;
  /** Limit tools available during command execution */
  allowedTools?: string[];
}

export interface PluginAgentDef {
  name: string;
  description: string;
  source?: string;
  model?: 'haiku' | 'sonnet' | 'opus';
  tools?: string[];
  prompt: string;
}

export interface McpServerConfig {
  name: string;
  command?: string;
  args?: string[];
  url?: string;
  env?: Record<string, string>;
  transport?: 'stdio' | 'sse' | 'http';
}

export interface PluginManifest {
  /** Plugin ID (kebab-case, unique) */
  id: string;
  name: string;
  version: string;
  description: string;
  /** JSON Schema URI for validation */
  $schema?: string;
  author?: string | { name: string; email?: string; url?: string };
  license?: string;
  icon?: string;
  homepage?: string;
  repository?: string;
  keywords?: string[];
  /** Legacy callback hooks */
  hooks: PluginHook[];
  /** CC parity: middleware hooks subscribing to full HookEventType set */
  middlewareEvents?: HookEventType[];
  /** Path to hooks.json (CC parity: separate hooks config) */
  hooksSource?: string;
  /** Entry point (relative JS file) */
  main: string;
  /** Plugin-provided tools */
  tools?: PluginToolDef[];
  /** Plugin-provided slash commands */
  commands?: PluginCommandDef[];
  /** Plugin-provided agent definitions */
  agents?: PluginAgentDef[];
  /** Skill directories bundled with the plugin */
  skills?: string[];
  /** MCP servers provided by the plugin */
  mcpServers?: McpServerConfig[];
  /** Nexus version constraint */
  engine?: string;
  /** Other plugins this one depends on */
  dependencies?: string[];
  /** Default settings applied when enabled */
  settings?: Record<string, unknown>;
}

export interface PluginContext {
  pluginId?: string;
  onMessage?(message: string): Promise<string | null>;
  onResponse?(response: string): Promise<string | null>;
  onToolCall?(toolName: string, args: Record<string, unknown>): Promise<void>;
}
