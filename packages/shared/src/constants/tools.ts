// Unified read-only tool names — single source of truth
// Referenced by both HarnessEngine (partition/speculative execution) and
// ToolPermissionManager (permission auto-allow). Previously two divergent sets existed.
//
// Format: both kebab-case (new API) and PascalCase (compatibility) are included.

export const READ_ONLY_TOOL_NAMES: ReadonlySet<string> = new Set([
  // File tools
  'file-read', 'Read',
  // Search tools
  'grep', 'Grep', 'glob', 'Glob', 'ls', 'LS',
  // Web tools
  'web-fetch', 'WebFetch', 'web-search', 'WebSearch',
  // Knowledge tools
  'knowledge-search', 'KnowledgeSearch',
  // Task tools (read-only)
  'task-list', 'task-get', 'TaskList', 'TaskGet', 'TaskOutput',
  // Tool introspection
  'ToolSearch',
  // MCP resources (read-only)
  'ListMcpResources', 'ReadMcpResource',
  // LSP
  'lsp', 'LSP',
  // Health/monitor (read-only)
  'monitor', 'Monitor',
]);
