export type AgentType =
  | 'explore'
  | 'executor'
  | 'code-reviewer'
  | 'plan'
  | 'debugger'
  | 'general-purpose'
  // Phase 6C additions — Claude Code parity
  | 'security-reviewer'
  | 'test-engineer'
  | 'verifier'
  | 'tracer'
  | 'document-specialist'
  | 'analyst'
  | 'architect'
  | 'critic'
  | 'designer'
  | 'writer'
  | 'git-master'
  | 'code-simplifier'
  | 'scientist'
  | 'qa-tester'
  | 'Bash'
  | 'fork'
  | 'coordinator'
  | 'claude-code-guide'
  // Phase 18 — Research sub-agents
  | 'research-planner'
  | 'experiment-operator'
  | 'result-analyst'
  | 'numerical-analyst'
  | 'reproducibility-auditor';

export interface AgentConfig {
  type: AgentType;
  prompt: string;
  modelId?: string;
  maxTokens?: number;
  tools?: string[];
  isolation?: 'none' | 'worktree';
  /** Anti-cheating separation (Claude-turing parity): evaluator agents see results in isolation from researcher expectations. */
  contextIsolation?: 'evaluator' | 'none';
  runInBackground?: boolean;
  schema?: object;
  effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  /** MCP server names to restrict this agent to. If undefined, inherits from AGENT_MCP_SCOPES. */
  mcpServers?: string[];
}

export interface AgentResult {
  agentId: string;
  type: AgentType;
  output: string;
  structuredOutput?: unknown;
  toolCalls: number;
  tokensUsed: number;
  cost: number;
  duration: number;
}

export type AgentEvent =
  | { type: 'agent-start'; agentId: string; agentType: AgentType }
  | { type: 'agent-delta'; agentId: string; content: string }
  | { type: 'agent-tool'; agentId: string; toolName: string }
  | { type: 'agent-done'; agentId: string; result: AgentResult }
  | { type: 'agent-error'; agentId: string; error: string };
