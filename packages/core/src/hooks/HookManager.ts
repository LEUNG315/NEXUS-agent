// HookManager — lifecycle hook registration, matching, and execution
// Claude Code parity: 29 events, 5 handler types, 3-level matcher group nesting,
// PreToolUse decision control (allow|deny|ask|defer), CLAUDE_PLUGIN_ROOT support

import { execSync, spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { HookDefinition, HookEvent, HookContext, HookExecutionResult, HookMatcherGroup, HookConfig, PermissionDecision } from './HookTypes.js';
import { HookMatcher } from './HookMatcher.js';

export class HookManager {
  private hooks: HookDefinition[] = [];
  private matcher: HookMatcher = new HookMatcher();
  private defaultTimeout = 30_000;
  private pluginRoots: Map<string, string> = new Map(); // plugin ID → root path
  /** External MCP call function — injected by the CLI/app layer. */
  private _mcpCallFn?: (serverName: string, toolName: string, input: Record<string, unknown>) => Promise<string>;
  /** External AgentManager invoke function — injected by the CLI/app layer. */
  private _agentInvokeFn?: (agentConfig: { prompt: string; model?: string; effort?: string }) => Promise<string>;

  // ── Plugin root management (CC CLUA_PLUGIN_ROOT parity) ────

  setPluginRoot(pluginId: string, rootPath: string): void {
    this.pluginRoots.set(pluginId, rootPath);
  }

  removePluginRoot(pluginId: string): void {
    this.pluginRoots.delete(pluginId);
  }

  /** Inject MCP and Agent execution backends for hook types that need them. */
  setExecutionBackends(
    mcpCallFn: (serverName: string, toolName: string, input: Record<string, unknown>) => Promise<string>,
    agentInvokeFn: (agentConfig: { prompt: string; model?: string; effort?: string }) => Promise<string>,
  ): void {
    this._mcpCallFn = mcpCallFn;
    this._agentInvokeFn = agentInvokeFn;
  }

  /** Resolve ${CLAUDE_PLUGIN_ROOT} and ${NEXUS_PLUGIN_ROOT} references in a string. */
  resolvePluginRoot(value: string, context?: HookContext): string {
    let result = value;
    // CC parity: ${CLAUDE_PLUGIN_ROOT}
    if (result.includes('${CLAUDE_PLUGIN_ROOT}') || result.includes('${NEXUS_PLUGIN_ROOT}')) {
      const root = context?.pluginRoot ?? '';
      // Also check per-plugin roots
      for (const [pluginId, rootPath] of this.pluginRoots) {
        result = result.replace(new RegExp(`\\$\\{CLAUDE_PLUGIN_ROOT\}`, 'g'), rootPath);
        result = result.replace(new RegExp(`\\$\\{NEXUS_PLUGIN_ROOT\}`, 'g'), rootPath);
      }
      if (root) {
        result = result.replace(/\$\{CLAUDE_PLUGIN_ROOT\}/g, root);
        result = result.replace(/\$\{NEXUS_PLUGIN_ROOT\}/g, root);
      }
    }
    return result;
  }

  // ── Config loading (CC parity: event → matcher groups) ────

  /** Load hooks from a JSON config file. Supports both CC-style (Event→MatcherGroup)
   *  and legacy flat formats. */
  loadConfig(configPath: string): void {
    try {
      if (!existsSync(configPath)) return;
      const raw = readFileSync(configPath, 'utf-8');
      const config = JSON.parse(raw) as HookConfig;

      // CC-style: { "hooks": { "PreToolUse": [{ "matcher": "Bash", "hooks": [...] }] } }
      // Legacy flat: { "hooks": [{ "id": "...", "event": "...", ... }] }
      if (config.hooks) {
        if (Array.isArray(config.hooks)) {
          // Legacy flat format
          for (const h of config.hooks) {
            this.register(h as HookDefinition);
          }
        } else if (typeof config.hooks === 'object') {
          for (const [event, groups] of Object.entries(config.hooks)) {
            if (!Array.isArray(groups)) continue;
            for (const group of groups as HookMatcherGroup[]) {
              if (Array.isArray(group.hooks)) {
                for (const hook of group.hooks) {
                  this.register({
                    ...hook,
                    event: event as HookEvent,
                    matcher: hook.matcher ?? group.matcher,
                  });
                }
              }
            }
          }
        }
      }

      if (config.flat && Array.isArray(config.flat)) {
        for (const h of config.flat) {
          this.register(h as HookDefinition);
        }
      }
    } catch { /* config file missing or invalid */ }
  }

  // ── Registration ──────────────────────────────────────────

  register(hook: HookDefinition): void {
    if (!hook.id) {
      hook.id = `hook-${crypto.randomUUID().slice(0, 8)}`;
    }
    if (!hook.timeout) hook.timeout = this.defaultTimeout;
    this.hooks.push(hook);
  }

  unregister(hookId: string): boolean {
    const idx = this.hooks.findIndex((h) => h.id === hookId);
    if (idx === -1) return false;
    this.hooks.splice(idx, 1);
    return true;
  }

  listHooks(): HookDefinition[] {
    return [...this.hooks];
  }

  getHooksForEvent(event: HookEvent): HookDefinition[] {
    return this.hooks.filter((h) => h.enabled !== false && h.event === event);
  }

  // ── Event firing ──────────────────────────────────────────

  async fireEvent(event: HookEvent, context: Partial<HookContext> = {}): Promise<HookExecutionResult[]> {
    const matching = this.getHooksForEvent(event);
    const results: HookExecutionResult[] = [];

    const fullContext: HookContext = {
      event,
      cwd: context.cwd ?? process.cwd(),
      env: context.env ?? {},
      ...context,
    };

    for (const hook of matching) {
      if (!this.matcher.hookApplies(hook.matcher, {
        toolName: fullContext.toolName,
        toolArgs: fullContext.toolArgs,
      })) {
        continue;
      }

      const result = await this.executeHook(hook, fullContext);
      results.push(result);

      // Blocking hook: exit code >= 2 stops further processing
      if (result.blocked && event === 'PreToolUse') {
        break;
      }
    }

    return results;
  }

  // ── Hook execution dispatch ────────────────────────────────

  private async executeHook(hook: HookDefinition, context: HookContext): Promise<HookExecutionResult> {
    const startTime = Date.now();
    // Resolve plugin root paths in hook config
    const resolvedHook = {
      ...hook,
      command: hook.command ? this.resolvePluginRoot(hook.command, context) : undefined,
      url: hook.url ? this.resolvePluginRoot(hook.url, context) : undefined,
    };

    switch (resolvedHook.type) {
      case 'command':
        return this.executeCommandHook(resolvedHook, context, startTime);
      case 'http':
        return this.executeHttpHook(resolvedHook, context, startTime);
      case 'prompt':
        return this.executePromptHook(resolvedHook, context, startTime);
      case 'mcp_tool':
        return this.executeMcpToolHook(resolvedHook, context, startTime);
      case 'agent':
        return this.executeAgentHook(resolvedHook, context, startTime);
      default:
        return {
          hookId: hook.id,
          exitCode: -1,
          stdout: '',
          stderr: `Unknown hook type: ${(hook as { type: string }).type}`,
          duration: Date.now() - startTime,
          blocked: false,
          hideErrorFromLLM: false,
        };
    }
  }

  // ── Command hook ───────────────────────────────────────────

  private async executeCommandHook(
    hook: HookDefinition,
    context: HookContext,
    startTime: number,
  ): Promise<HookExecutionResult> {
    return new Promise((resolveResult) => {
      try {
        const env: Record<string, string> = {
          ...process.env as Record<string, string>,
          ...hook.env,
          NEXUS_EVENT: context.event,
          NEXUS_TOOL_NAME: context.toolName ?? '',
          NEXUS_SESSION_ID: context.sessionId ?? '',
          NEXUS_CWD: context.cwd,
          NEXUS_PLUGIN_ROOT: context.pluginRoot ?? '',
          CLAUDE_PLUGIN_ROOT: context.pluginRoot ?? '',
        };

        if (context.toolArgs) {
          for (const [key, value] of Object.entries(context.toolArgs)) {
            env[`NEXUS_ARG_${key.toUpperCase()}`] = String(value);
          }
        }

        let stdout = '';
        let stderr = '';

        const child = spawn(hook.command!, [], {
          shell: true,
          cwd: hook.cwd ?? context.cwd,
          env,
          timeout: hook.timeout ?? this.defaultTimeout,
          stdio: ['pipe', 'pipe', 'pipe'],
        });

        child.stdout?.on('data', (data: Buffer) => { stdout += data.toString(); });
        child.stderr?.on('data', (data: Buffer) => { stderr += data.toString(); });

        child.on('close', (exitCode: number | null) => {
          const code = exitCode ?? -1;
          const result = this.buildExecutionResult(hook.id, code, stdout.trim(), stderr.trim(), startTime);

          // Parse JSON from stdout for PreToolUse decision control
          if (result.exitCode === 0 && stdout.trim().startsWith('{')) {
            this.parseDecisionOutput(result, stdout.trim());
          }

          resolveResult(result);
        });

        child.on('error', (err: Error) => {
          resolveResult({
            hookId: hook.id, exitCode: -1, stdout: '', stderr: err.message,
            duration: Date.now() - startTime, blocked: false, hideErrorFromLLM: false,
          });
        });
      } catch (err) {
        resolveResult({
          hookId: hook.id, exitCode: -1, stdout: '',
          stderr: err instanceof Error ? err.message : String(err),
          duration: Date.now() - startTime, blocked: false, hideErrorFromLLM: false,
        });
      }
    });
  }

  // ── HTTP hook ──────────────────────────────────────────────

  private async executeHttpHook(
    hook: HookDefinition,
    context: HookContext,
    startTime: number,
  ): Promise<HookExecutionResult> {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), hook.timeout ?? this.defaultTimeout);

      const response = await fetch(hook.url!, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          event: context.event,
          toolName: context.toolName,
          toolArgs: context.toolArgs,
          toolResult: context.toolResult,
          error: context.error,
          sessionId: context.sessionId,
          agentId: context.agentId,
          agentType: context.agentType,
          userPrompt: context.userPrompt,
          timestamp: new Date().toISOString(),
        }),
        signal: controller.signal,
      });

      clearTimeout(timeout);
      const body = await response.text().catch(() => '');

      return {
        hookId: hook.id,
        exitCode: response.ok ? 0 : response.status === 406 ? 2 : 1,
        stdout: body,
        stderr: response.ok ? '' : `HTTP ${response.status}`,
        duration: Date.now() - startTime,
        blocked: response.status === 403 || response.status === 406,
        hideErrorFromLLM: response.status === 406 ? false : !response.ok,
      };
    } catch (err) {
      return {
        hookId: hook.id, exitCode: -1, stdout: '',
        stderr: err instanceof Error ? err.message : String(err),
        duration: Date.now() - startTime, blocked: false, hideErrorFromLLM: false,
      };
    }
  }

  // ── Prompt hook ────────────────────────────────────────────

  private async executePromptHook(
    hook: HookDefinition,
    _context: HookContext,
    startTime: number,
  ): Promise<HookExecutionResult> {
    return {
      hookId: hook.id, exitCode: 0, stdout: hook.prompt ?? '', stderr: '',
      duration: Date.now() - startTime, blocked: false, hideErrorFromLLM: false,
    };
  }

  // ── MCP tool hook ──────────────────────────────────────────

  private async executeMcpToolHook(
    hook: HookDefinition,
    context: HookContext,
    startTime: number,
  ): Promise<HookExecutionResult> {
    if (!this._mcpCallFn || !hook.mcpServer || !hook.mcpTool) {
      return {
        hookId: hook.id, exitCode: 0,
        stdout: `MCP hook skipped: no MCP backend, server, or tool configured for "${hook.id}"`,
        stderr: '', duration: Date.now() - startTime,
        blocked: false, hideErrorFromLLM: false,
      };
    }
    try {
      const input = {
        event: context.event,
        toolName: context.toolName,
        toolArgs: context.toolArgs,
        toolResult: context.toolResult,
        error: context.error,
        sessionId: context.sessionId,
        agentId: context.agentId,
      };
      const result = await this._mcpCallFn(hook.mcpServer, hook.mcpTool, input);
      // Parse result for decision control (CC parity: MCP tool returns JSON)
      try {
        const parsed = JSON.parse(result);
        if (parsed?.decision === 'block') {
          return {
            hookId: hook.id, exitCode: 2,
            stdout: result, stderr: parsed.reason ?? 'Blocked by MCP hook',
            duration: Date.now() - startTime, blocked: true, hideErrorFromLLM: false,
          };
        }
        return {
          hookId: hook.id, exitCode: 0,
          stdout: result, stderr: '',
          duration: Date.now() - startTime, blocked: false, hideErrorFromLLM: false,
        };
      } catch {
        return {
          hookId: hook.id, exitCode: 0,
          stdout: result, stderr: '',
          duration: Date.now() - startTime, blocked: false, hideErrorFromLLM: false,
        };
      }
    } catch (err) {
      return {
        hookId: hook.id, exitCode: -1, stdout: '',
        stderr: err instanceof Error ? err.message : String(err),
        duration: Date.now() - startTime, blocked: false, hideErrorFromLLM: false,
      };
    }
  }

  // ── Agent hook ─────────────────────────────────────────────

  private async executeAgentHook(
    hook: HookDefinition,
    context: HookContext,
    startTime: number,
  ): Promise<HookExecutionResult> {
    if (!this._agentInvokeFn || !hook.agentPrompt) {
      return {
        hookId: hook.id, exitCode: 0,
        stdout: `Agent hook skipped: no AgentManager backend or prompt configured for "${hook.id}"`,
        stderr: '', duration: Date.now() - startTime,
        blocked: false, hideErrorFromLLM: false,
      };
    }
    try {
      // Build a full prompt incorporating hook context
      const contextSummary = [
        `Event: ${context.event}`,
        context.toolName ? `Tool: ${context.toolName}` : '',
        context.toolArgs ? `Args: ${JSON.stringify(context.toolArgs).slice(0, 200)}` : '',
        context.toolResult ? `Result: ${String(context.toolResult).slice(0, 200)}` : '',
        context.error ? `Error: ${context.error}` : '',
        context.sessionId ? `Session: ${context.sessionId}` : '',
      ].filter(Boolean).join('\n');

      const fullPrompt = `${hook.agentPrompt}\n\n## Context\n${contextSummary}`;
      const timeoutMs = hook.timeout ?? this.defaultTimeout;

      // Agent hook with timeout protection
      const agentPromise = this._agentInvokeFn({
        prompt: fullPrompt,
        model: hook.agentModel,
        effort: hook.agentEffort ?? 'quick',
      });
      const result = await Promise.race([
        agentPromise,
        new Promise<string>((_, reject) =>
          setTimeout(() => reject(new Error(`Agent hook timed out after ${timeoutMs}ms`)), timeoutMs)
        ),
      ]);

      // Parse agent response for stop/permission decisions
      try {
        const jsonMatch = result.match(/\{[\s\S]*\}/);
        if (jsonMatch) {
          const parsed = JSON.parse(jsonMatch[0]);
          if (parsed?.decision === 'block') {
            return {
              hookId: hook.id, exitCode: 2,
              stdout: result, stderr: parsed.reason ?? 'Blocked by Agent hook',
              duration: Date.now() - startTime, blocked: true, hideErrorFromLLM: false,
              permissionDecision: 'deny', permissionDecisionReason: parsed.reason,
            };
          }
          if (parsed?.decision === 'allow') {
            return {
              hookId: hook.id, exitCode: 0,
              stdout: result, stderr: '',
              duration: Date.now() - startTime, blocked: false, hideErrorFromLLM: false,
              permissionDecision: 'allow', permissionDecisionReason: parsed.reason,
            };
          }
        }
      } catch { /* agent response not JSON — treat as advisory */ }

      return {
        hookId: hook.id, exitCode: 0,
        stdout: result, stderr: '',
        duration: Date.now() - startTime, blocked: false, hideErrorFromLLM: false,
      };
    } catch (err) {
      return {
        hookId: hook.id, exitCode: -1, stdout: '',
        stderr: err instanceof Error ? err.message : String(err),
        duration: Date.now() - startTime, blocked: false, hideErrorFromLLM: false,
      };
    }
  }

  // ── Decision parsing ───────────────────────────────────────

  private buildExecutionResult(hookId: string, exitCode: number, stdout: string, stderr: string, startTime: number): HookExecutionResult {
    return {
      hookId, exitCode, stdout, stderr,
      duration: Date.now() - startTime,
      blocked: exitCode === 2 || exitCode > 128,
      hideErrorFromLLM: exitCode === 1,
    };
  }

  /** Parse hook stdout for CC-style decision control JSON. */
  private parseDecisionOutput(result: HookExecutionResult, stdout: string): void {
    try {
      const parsed = JSON.parse(stdout);
      if (parsed.hookSpecificOutput) {
        const hso = parsed.hookSpecificOutput;
        if (hso.permissionDecision && ['allow', 'deny', 'ask', 'defer'].includes(hso.permissionDecision)) {
          result.permissionDecision = hso.permissionDecision as PermissionDecision;
          result.permissionDecisionReason = hso.permissionDecisionReason as string;
        }
        if (hso.updatedInput && typeof hso.updatedInput === 'object') {
          result.updatedInput = hso.updatedInput as Record<string, unknown>;
        }
        if (hso.stopDecision && ['approve', 'block'].includes(hso.stopDecision)) {
          result.stopDecision = hso.stopDecision;
          result.stopDecisionReason = hso.stopDecisionReason as string;
        }
      }
      if (typeof parsed.additionalContext === 'string') {
        result.additionalContext = parsed.additionalContext;
      }
      if (typeof parsed.retry === 'boolean') {
        result.retry = parsed.retry;
      }
    } catch { /* not JSON, ignore */ }
  }

  // ── High-level query methods ───────────────────────────────

  getPromptInjections(event: HookEvent): string[] {
    const matching = this.getHooksForEvent(event).filter((h) => h.type === 'prompt');
    return matching.map((h) => h.prompt ?? '').filter(Boolean);
  }

  async checkPreToolUse(toolName: string, toolArgs: Record<string, unknown>): Promise<HookExecutionResult | null> {
    const results = await this.fireEvent('PreToolUse', { toolName, toolArgs });
    for (const r of results) {
      if (r.blocked) return r;
    }
    return null;
  }

  static exitCodeMeaning(code: number): string {
    switch (code) {
      case 0: return 'success';
      case 1: return 'error (non-blocking)';
      case 2: return 'blocked';
      default: return `unknown (${code})`;
    }
  }

  // ── Middleware chain ──────────────────────────────────────

  private middleware = new Map<HookEvent, Array<(ctx: HookContext) => Promise<HookContext | null>>>();

  registerMiddleware(event: HookEvent, fn: (ctx: HookContext) => Promise<HookContext | null>): void {
    if (!this.middleware.has(event)) this.middleware.set(event, []);
    this.middleware.get(event)!.push(fn);
  }

  clearMiddleware(event: HookEvent): void {
    this.middleware.delete(event);
  }

  async runMiddlewareChain(event: HookEvent, ctx: HookContext): Promise<HookContext | null> {
    const fns = this.middleware.get(event);
    if (!fns || fns.length === 0) return ctx;
    let current = ctx;
    for (const fn of fns) {
      try {
        const result = await fn({ ...current });
        if (result === null) return null;
        current = result;
      } catch (err) {
        console.error(`Middleware error for ${event}:`, err instanceof Error ? err.message : String(err));
      }
    }
    return current;
  }

  // ── Convenience methods ────────────────────────────────────

  async preToolUse(toolName: string, toolArgs: Record<string, unknown>, sessionId?: string): Promise<HookContext | null> {
    const ctx: HookContext = { event: 'PreToolUse', toolName, toolArgs, cwd: process.cwd(), env: {}, sessionId };
    return this.runMiddlewareChain('PreToolUse', ctx);
  }

  async postToolUse(toolName: string, toolArgs: Record<string, unknown>, toolResult: string, error?: string): Promise<void> {
    const ctx: HookContext = { event: 'PostToolUse', toolName, toolArgs, toolResult, error, cwd: process.cwd(), env: {} };
    await this.runMiddlewareChain('PostToolUse', ctx);
  }

  async postToolBatch(results: Array<{ toolName: string; toolArgs: Record<string, unknown> }>): Promise<void> {
    const ctx: HookContext = { event: 'PostToolBatch' as HookEvent, cwd: process.cwd(), env: {} };
    await this.runMiddlewareChain('PostToolBatch' as HookEvent, ctx);
  }

  async preModelCall(messages: unknown[], sessionId?: string): Promise<HookContext | null> {
    const ctx: HookContext = { event: 'PreModelCall' as HookEvent, cwd: process.cwd(), env: {}, sessionId };
    return this.runMiddlewareChain('PreModelCall' as HookEvent, ctx);
  }

  async postModelCall(response: string, sessionId?: string): Promise<void> {
    const ctx: HookContext = { event: 'PostModelCall' as HookEvent, cwd: process.cwd(), env: {}, sessionId };
    await this.runMiddlewareChain('PostModelCall' as HookEvent, ctx);
  }

  async onError(error: Error, toolName?: string, sessionId?: string): Promise<void> {
    const ctx: HookContext = { event: 'OnError' as HookEvent, error: error.message, toolName, cwd: process.cwd(), env: {}, sessionId };
    await this.runMiddlewareChain('OnError' as HookEvent, ctx);
  }

  /** SessionStart: fire hooks and collect additionalContext for system prompt injection. */
  async sessionStart(sessionId?: string): Promise<string[]> {
    const results = await this.fireEvent('SessionStart', { sessionId });
    return results.filter(r => r.additionalContext).map(r => r.additionalContext!).filter(Boolean);
  }

  /** UserPromptSubmit: fire hooks, return additional context from hooks. */
  async userPromptSubmit(userPrompt: string, sessionId?: string): Promise<{ additionalContext: string[]; blocked: boolean }> {
    const results = await this.fireEvent('UserPromptSubmit', { userPrompt, sessionId });
    const ctx = results.filter(r => r.additionalContext).map(r => r.additionalContext!).filter(Boolean);
    const blocked = results.some(r => r.blocked);
    return { additionalContext: ctx, blocked };
  }

  /** Stop hook: fire for completeness validation (CC parity). */
  async stopHook(sessionId?: string): Promise<{ approved: boolean; reason?: string }> {
    const results = await this.fireEvent('Stop', { sessionId });
    for (const r of results) {
      if (r.stopDecision === 'block') return { approved: false, reason: r.stopDecisionReason };
      if (r.stopDecision === 'approve') return { approved: true, reason: r.stopDecisionReason };
    }
    return { approved: true }; // no Stop hooks = auto-approve
  }
}
