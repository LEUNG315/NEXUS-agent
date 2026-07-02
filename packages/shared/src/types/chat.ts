// Core chat types — the central type system for all message handling

export type MessageRole = 'user' | 'assistant' | 'system' | 'tool';

export interface UnifiedMessage {
  id: string;
  sessionId: string;
  role: MessageRole;
  content: string;
  toolCalls?: ToolCall[];
  toolResult?: ToolResult;
  citations?: KnowledgeCitation[];
  createdAt: string;
  tokenUsage?: TokenUsage;
}

export type ThinkingEffort = 'off' | 'quick' | 'deep' | 'research';

export interface ChatRequest {
  sessionId: string;
  messages: UnifiedMessage[];
  providerId: string;
  modelId: string;
  credentialId?: string;
  /** L1: CLAUDE.md content — merged from all priority sources. */
  systemPrompt?: string;
  /** L2: Active skill prompt — injected per invocation. */
  skillPrompt?: string;
  /** L3: Session memory context — zero-API-call summaries. */
  memoryContext?: string;
  /** L4: Todo list context — persisted task state across sessions. */
  todoContext?: string;
  tools?: ToolDefinition[];
  /** L5: High-frequency tool defs placed in cacheable system prompt prefix. */
  highFreqTools?: ToolDefinition[];
  /** L5: Low-frequency tool defs with full definitions after cache breakpoint. */
  lowFreqTools?: ToolDefinition[];
  maxTokens?: number;
  temperature?: number;
  effort?: ThinkingEffort;
  thinkingBudget?: number;
  /** Prefix-preserving cache breakpoint (char offset into systemPrompt). Set by ContextAssembler. */
  cacheBreakpoint?: number;
  /** SHA-256 hash of the cached prefix for drift detection. */
  prefixHash?: string;
  /** Which cache strategy was used for this assembly. */
  cacheStrategy?: string;
  /** Plan mode: when true, model is told it can only explore and plan. */
  planMode?: boolean;
  /** AbortSignal for cancellation during long-running streams. */
  signal?: AbortSignal;
  /** Reproducible mode: lock seed/model/temperature/toolVersions for deterministic replay. */
  reproducible?: boolean;
  /** Per-request cost cap in USD. Exceeding this stops further tool rounds. */
  costCap?: number;
  /** Experiment budget identifier for tracking spend against a research project. */
  experimentBudget?: string;
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  cacheReadTokens?: number;
  cacheCreationTokens?: number;
}

export type HarnessStreamEvent =
  | { type: 'thinking-delta'; content: string }
  | { type: 'text-delta'; content: string }
  | { type: 'tool-call-start'; toolCall: ToolCall }
  | { type: 'tool-result'; result: ToolResult }
  | { type: 'knowledge-citations'; sources: KnowledgeCitation[] }
  | { type: 'needs-confirmation'; toolCall: ToolCall }
  | { type: 'error'; error: HarnessError }
  | { type: 'done'; usage: TokenUsage; cost: number }
  | { type: 'context-compacted'; result: { level: string; preTokens: number; postTokens: number; compactCount: number } }
  | { type: 'execution-degraded'; errorCount: number; totalCount: number; message: string };

export interface ChatSession {
  id: string;
  title: string;
  providerId: string;
  modelId: string;
  messageCount: number;
  createdAt: string;
  updatedAt: string;
}

import type { ToolCall, ToolDefinition, ToolResult } from './tool.js';
import type { KnowledgeCitation } from './knowledge.js';
import type { HarnessError } from '../constants/errors.js';
