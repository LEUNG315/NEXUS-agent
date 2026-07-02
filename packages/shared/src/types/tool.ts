export interface ToolDefinition {
  name: string;
  description: string;
  parameters: ToolParameterSchema;
  requiresConfirmation: boolean;
  timeout?: number;
}

export interface ToolParameterSchema {
  type: 'object';
  properties: Record<string, ToolParameter>;
  required: string[];
}

export interface ToolParameter {
  type: 'string' | 'number' | 'boolean' | 'array' | 'object';
  description: string;
  enum?: string[];
  items?: { type: 'string' | 'number' | 'boolean' };
}

export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export type ToolErrorCode =
  | 'NOT_FOUND'
  | 'WHITELIST_BLOCKED'
  | 'PERMISSION_DENIED'
  | 'CONFIRMATION_REQUIRED'
  | 'TIMEOUT'
  | 'EXECUTION_FAILED'
  | 'INSECURE_INPUT'
  | 'INVALID_ARGS'
  | 'HOOK_BLOCKED';

export interface ToolResult {
  toolCallId: string;
  output: string;
  error?: string;
  /** Machine-readable error code. Enables the HarnessEngine to decide fallback/retry strategy. */
  errorCode?: ToolErrorCode;
  needsConfirmation?: boolean;
}

export type ToolPermission = 'allow' | 'deny' | 'ask-user';

export type PermissionMode = 'default' | 'auto' | 'plan' | 'acceptEdits' | 'bypass' | 'strict';

export interface ToolManifest {
  definition: ToolDefinition;
  permission: ToolPermission;
  handler: (args: Record<string, unknown>) => Promise<ToolResult>;
}
