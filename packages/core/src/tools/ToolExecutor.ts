import type { ToolCall, ToolManifest, ToolResult, ToolErrorCode } from '@nexus-ai/shared';
import { HarnessError, HarnessErrorCode } from '@nexus-ai/shared';
import type { ToolRegistry } from './ToolRegistry.js';
import type { ToolPermissionManager } from './ToolPermissionManager.js';
import { SmartApproval } from './SmartApproval.js';
import { getAuditLogger } from '../security/AuditLogger.js';
import { resolve as resolvePath } from 'node:path';
import { homedir } from 'node:os';
import { mkdirSync, writeFileSync } from 'node:fs';
import type { HookManager } from '../hooks/HookManager.js';

const DEFAULT_TIMEOUT_MS = 30_000;
/** Max output chars returned to the model. Full output saved to temp file if exceeded. */
const MAX_RESULT_CHARS = 30_000;
/** Max parallel tool executions. CC default is 10. */
const DEFAULT_MAX_CONCURRENCY = 10;

/** Expand tilde and normalize arguments before handing to tool handler. */
function preprocessArgs(args: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args)) {
    if (typeof value === 'string' && value.startsWith('~')) {
      result[key] = value.replace(/^~/, homedir());
    } else if (typeof value === 'string' && (key === 'file_path' || key === 'filePath' || key === 'path')) {
      // Resolve relative paths to absolute
      if (!value.startsWith('/') && !value.startsWith('~')) {
        result[key] = resolvePath(process.cwd(), value);
      } else {
        result[key] = value.startsWith('~') ? value.replace(/^~/, homedir()) : value;
      }
    } else {
      result[key] = value;
    }
  }
  return result;
}

/** Truncate output and save full content to temp file if oversized. */
function capResultSize(toolCallId: string, output: string, toolName: string): { output: string; truncated?: string } {
  if (output.length <= MAX_RESULT_CHARS) return { output };
  const tempDir = resolvePath(process.cwd(), '.nexus', 'tmp');
  try { mkdirSync(tempDir, { recursive: true }); } catch { /* ok */ }
  const tempFile = resolvePath(tempDir, `tool-output-${toolCallId.slice(0, 8)}-${Date.now()}.txt`);
  try { writeFileSync(tempFile, output, 'utf-8'); } catch { /* ok */ }
  const preview = output.slice(0, MAX_RESULT_CHARS);
  const truncated = `\n\n[Output truncated: ${output.length.toLocaleString()} chars total. Full output saved to ${tempFile}]`;
  return { output: preview + truncated, truncated: tempFile };
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, toolName: string): Promise<T> {
  if (timeoutMs <= 0 || !Number.isFinite(timeoutMs)) {
    return promise;
  }

  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(
        new HarnessError(
          HarnessErrorCode.TOOL_TIMEOUT,
          `Tool execution timed out after ${timeoutMs}ms: ${toolName}`,
          { statusCode: 504, recoverable: true },
        ),
      );
    }, timeoutMs);

    promise
      .then((result) => {
        clearTimeout(timer);
        resolve(result);
      })
      .catch((err) => {
        clearTimeout(timer);
        reject(err);
      });
  });
}

export class ToolExecutor {
  private onEditCallback?: (filePath: string) => void;
  private toolWhitelist?: Set<string>;
  /** Current traceId for audit linkage. Set by HarnessEngine before tool execution. */
  traceId?: string;
  /** HookManager for PreToolUse/PostToolUse security enforcement (CC parity). */
  private hookManager?: HookManager;

  constructor(
    private registry: ToolRegistry,
    private permissionManager: ToolPermissionManager,
    private approval?: SmartApproval,
    opts?: { onEdit?: (filePath: string) => void; toolWhitelist?: string[]; hookManager?: HookManager },
  ) {
    this.onEditCallback = opts?.onEdit;
    this.hookManager = opts?.hookManager;
    if (opts?.toolWhitelist && opts.toolWhitelist.length > 0) {
      this.toolWhitelist = new Set(opts.toolWhitelist);
    }
  }

  getToolRegistry(): ToolRegistry {
    return this.registry;
  }

  setPermissionMode(mode: import('./ToolPermissionManager.js').PermissionMode): void {
    this.permissionManager.setMode(mode);
  }

  async execute(toolCall: ToolCall, sessionId?: string): Promise<ToolResult> {
    const audit = getAuditLogger();

    // Tool-layer whitelist enforcement (agent isolation — OpenCode style)
    if (this.toolWhitelist && !this.toolWhitelist.has(toolCall.name)) {
      audit.logPermission(toolCall.name, 'deny', sessionId, this.traceId);
      return {
        toolCallId: toolCall.id,
        output: '',
        error: `Tool not available in current mode: ${toolCall.name}`,
        errorCode: 'WHITELIST_BLOCKED' as ToolErrorCode,
      };
    }

    const manifest = this.registry.get(toolCall.name);

    if (!manifest) {
      audit.logError(`Tool not found: ${toolCall.name}`, toolCall.name, sessionId, this.traceId);
      return {
        toolCallId: toolCall.id,
        output: '',
        error: `Tool not found: ${toolCall.name}`,
        errorCode: 'NOT_FOUND' as ToolErrorCode,
      };
    }

    // Consult SmartApproval first (learned decisions + safe/dangerous heuristics)
    const approvalDecision = this.approval?.check(toolCall.name, toolCall.arguments) ?? 'ask-user';
    const permission = this.permissionManager.checkPermission(toolCall.name);

    // Allow if: SmartApproval, ToolPermissionManager, OR manifest default says allow
    // (and no source explicitly says deny)
    const manifestDefault = manifest.permission;
    const anyAllow = approvalDecision === 'allow' || permission === 'allow' || manifestDefault === 'allow';
    const anyDeny = approvalDecision === 'deny' || permission === 'deny';
    const effectivePermission = anyDeny ? 'deny' : anyAllow ? 'allow' : 'ask-user';

    if (effectivePermission === 'deny') {
      audit.logPermission(toolCall.name, 'deny', sessionId, this.traceId);
      // CC parity: fire PermissionDenied event
      this.hookManager?.fireEvent('PermissionDenied', {
        toolName: toolCall.name,
        toolArgs: toolCall.arguments,
        sessionId,
      });
      return {
        toolCallId: toolCall.id,
        output: '',
        error: `Tool execution denied: ${toolCall.name}`,
        errorCode: 'PERMISSION_DENIED' as ToolErrorCode,
      };
    }

    if (effectivePermission === 'ask-user') {
      audit.logPermission(toolCall.name, 'ask-user', sessionId, this.traceId);
      return {
        toolCallId: toolCall.id,
        output: '',
        error: `Tool requires user confirmation: ${toolCall.name}`,
        errorCode: 'CONFIRMATION_REQUIRED' as ToolErrorCode,
        needsConfirmation: true,
      };
    }

    // CC parity: PreToolUse hook check (security enforcement layer)
    if (this.hookManager) {
      const blockResult = await this.hookManager.checkPreToolUse(toolCall.name, toolCall.arguments);
      if (blockResult) {
        audit.logPermission(toolCall.name, 'deny', sessionId, this.traceId);
        audit.logError(`PreToolUse hook blocked: ${blockResult.stderr}`, toolCall.name, sessionId, this.traceId);
        return {
          toolCallId: toolCall.id,
          output: '',
          error: `Blocked by PreToolUse hook: ${blockResult.stderr || blockResult.permissionDecisionReason || 'policy violation'}`,
          errorCode: 'HOOK_BLOCKED' as ToolErrorCode,
        };
      }
    }

    const startMs = Date.now();
    const spanId = this.traceId
      ? audit.startSpan(toolCall.name, 'tool', this.traceId, undefined, {
          toolName: toolCall.name,
        })
      : undefined;
    const result = await this.runHandler(toolCall, manifest);

    const elapsedMs = Date.now() - startMs;
    if (spanId) {
      audit.endSpan(spanId, result.error ? 'error' : 'ok', { latencyMs: elapsedMs });
    }

    // CC parity: PostToolUse or PostToolUseFailure hook
    if (this.hookManager) {
      if (result.error) {
        this.hookManager.fireEvent('PostToolUseFailure', {
          toolName: toolCall.name,
          toolArgs: toolCall.arguments,
          error: result.error,
          sessionId,
        });
      } else {
        this.hookManager.fireEvent('PostToolUse', {
          toolName: toolCall.name,
          toolArgs: toolCall.arguments,
          toolResult: result.output,
          sessionId,
        });
      }
    }

    // Audit: tool call result
    if (result.error) {
      audit.logError(result.error, toolCall.name, sessionId, this.traceId);
    }
    audit.logToolCall(
      toolCall.name,
      toolCall.arguments ?? {},
      result.output ?? '',
      'allow',
      sessionId,
      this.traceId,
      Date.now() - startMs,
    );

    // Track edits for auto-restore after compaction
    if (!result.error && this.onEditCallback) {
      const editTools = ['write', 'edit', 'multi-edit', 'notebook-edit'];
      if (editTools.includes(toolCall.name)) {
        const filePath = toolCall.arguments?.file_path ?? toolCall.arguments?.filePath ?? toolCall.arguments?.path;
        if (typeof filePath === 'string') this.onEditCallback(filePath);
      }
    }

    return result;
  }

  /** Record a user's approval decision for future similar invocations. */
  learnDecision(toolName: string, toolArgs: Record<string, unknown>, decision: 'allow' | 'deny'): void {
    this.approval?.learn(toolName, toolArgs, decision);
    if (decision === 'allow') {
      this.permissionManager.setPermission(toolName, 'allow');
    } else {
      this.permissionManager.setPermission(toolName, 'deny');
    }
  }

  async executeBatch(toolCalls: ToolCall[], opts?: { abortSignal?: AbortSignal; maxConcurrency?: number }): Promise<ToolResult[]> {
    const maxCon = opts?.maxConcurrency ?? DEFAULT_MAX_CONCURRENCY;
    const signal = opts?.abortSignal;
    const results: ToolResult[] = [];

    // Execute in batches of maxConcurrency to avoid I/O thrashing.
    // CC caps parallel tools at 10 (configurable).
    for (let i = 0; i < toolCalls.length; i += maxCon) {
      if (signal?.aborted) break;
      const batch = toolCalls.slice(i, i + maxCon);
      const batchResults = await Promise.all(
        batch.map(call => {
          if (signal?.aborted) return Promise.resolve({ toolCallId: call.id, output: '', error: 'Aborted', errorCode: 'EXECUTION_FAILED' as ToolErrorCode });
          return this.execute(call);
        }),
      );
      results.push(...batchResults);
    }

    // Fill remaining slots with aborted results
    while (results.length < toolCalls.length) {
      const tc = toolCalls[results.length];
      results.push({ toolCallId: tc.id, output: '', error: 'Skipped (aborted)', errorCode: 'EXECUTION_FAILED' as ToolErrorCode });
    }
    return results;
  }

  private async runHandler(toolCall: ToolCall, manifest: ToolManifest): Promise<ToolResult> {
    const timeoutMs = manifest.definition.timeout ?? DEFAULT_TIMEOUT_MS;

    // Preprocess args: tilde expansion, relative→absolute path resolution
    const processedArgs = preprocessArgs(toolCall.arguments);

    try {
      const result = await withTimeout(
        manifest.handler(processedArgs),
        timeoutMs,
        toolCall.name,
      );

      // Cap oversized output, save full content to temp file
      const capped = capResultSize(toolCall.id, result.output ?? '', toolCall.name);

      return {
        toolCallId: result.toolCallId || toolCall.id,
        output: capped.output,
        error: result.error,
        errorCode: result.errorCode, // propagated from tool handler
      };
    } catch (err) {
      if (err instanceof HarnessError) {
        const errorCode: ToolErrorCode = err.code === 'TOOL_TIMEOUT' ? 'TIMEOUT' : 'EXECUTION_FAILED';
        return {
          toolCallId: toolCall.id,
          output: '',
          error: err.message,
          errorCode,
        };
      }

      return {
        toolCallId: toolCall.id,
        output: '',
        error: `Tool execution failed for ${toolCall.name}: ${err instanceof Error ? err.message : String(err)}`,
        errorCode: 'EXECUTION_FAILED' as ToolErrorCode,
      };
    }
  }
}
