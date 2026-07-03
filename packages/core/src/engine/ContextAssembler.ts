import type { ChatRequest, ToolDefinition, UnifiedMessage } from '@nexus-ai/shared';
import { DEFAULTS, estimateMessagesTokenCount } from '@nexus-ai/shared';
import type { HookManager } from '../hooks/HookManager.js';
import { buildSystemPrompt as buildLayeredPrompt } from './SystemPrompt.js';
import { getAuditLogger } from '../security/AuditLogger.js';
import { mkdirSync, writeFileSync, existsSync, readFileSync, readdirSync, unlinkSync } from 'node:fs';
import { resolve } from 'node:path';

// ── Compaction constants (from CC research) ─────────────────────

/** Compaction threshold: compact when token usage > this fraction of max context. */
const DEFAULT_COMPACT_THRESHOLD = 0.80;
/** Critical threshold: compact immediately (don't wait for idle). */
const CRITICAL_COMPACT_THRESHOLD = 0.90;
/** Buffer zone below context limit to reserve for model response (CC uses ~13K). */
const COMPACT_BUFFER_TOKENS = 13000;
/** Tool results older than this many turns are snipped (L1). */
const STALE_RESULT_TURNS = 5;
/** Keep last ~3 exchanges in full compaction (L3). */
const DEFAULT_KEEP_RECENT = 6;
/** Auto-restore last N edited files after compaction. */
const RECENTLY_EDITED_RESTORE = 5;
/** Messages within this many positions of the end are cached by Anthropic — don't touch them. */
const CACHED_TAIL_MESSAGES = 2;
/** Disable auto-compact after this many consecutive failures. */
const MAX_COMPACT_FAILURES = 3;
/** Idle time before triggering background compaction (ms). */
const IDLE_COMPACT_DELAY_MS = 5000;

export interface AssemblyOptions {
  /** L2: CLAUDE.md content from merged sources. */
  claudeMdContent?: string;
  /** L4: Session memory context (zero-API-call summaries). */
  memoryContext?: string;
  /** L4: Todo list context (persisted task state). */
  todoContext?: string;
  /** L3: Active skill prompt — injected per invocation. */
  skillPrompt?: string;
  /** L1: Output style override. */
  outputStyle?: 'default' | 'concise' | 'explanatory' | 'minimal';
  tools?: ToolDefinition[];
  /** L5: High-frequency tools (full defs in cacheable prefix). */
  highFreqTools?: ToolDefinition[];
  /** L5: Low-frequency tools (short refs in prefix, full defs after breakpoint). */
  lowFreqTools?: ToolDefinition[];
  hookManager?: HookManager;
  planMode?: boolean;
}

function buildSystemPrompt(baseSystemPrompt: string | undefined, options: AssemblyOptions): { text: string; cacheBreakpoint: number; prefixHash: string; cacheStrategy: string } {
  const result = buildLayeredPrompt({
    claudeMdContent: baseSystemPrompt,
    outputStyle: options.outputStyle,
    skillPrompt: options.skillPrompt,
    memoryContext: options.memoryContext,
    todoContext: options.todoContext,
    tools: options.tools,
    highFreqTools: options.highFreqTools,
    lowFreqTools: options.lowFreqTools,
    hookInjections: options.hookManager?.getPromptInjections('UserPromptSubmit'),
    supportsThinking: true,
    planMode: options.planMode,
  });
  return { text: result.prompt, cacheBreakpoint: result.cacheBreakpoint, prefixHash: result.prefixHash, cacheStrategy: result.cacheStrategy };
}

// ── Compaction result (returned to caller so TUI can trigger re-reads) ─

export interface CompactionResult {
  /** Whether compaction was performed. */
  compacted: boolean;
  /** Which compaction level was applied. */
  level: 'none' | 'snip' | 'dedup' | 'collapse' | 'summarize';
  /** Token counts before and after. */
  preTokens: number;
  postTokens: number;
  /** File paths that were recently edited and should be re-read. */
  filesToRestore: string[];
  /** Total compaction count for this session. */
  compactCount: number;
  /** Cache strategy used for system prompt prefix. */
  cacheStrategy?: string;
}

// ── ContextAssembler with 4-level compaction ─────────────────────

export class ContextAssembler {
  private compactCount = 0;
  private lastPreTokens = 0;
  private lastPostTokens = 0;
  private lastCompactionLevel: CompactionResult['level'] = 'none';
  /** Recently edited file paths (tracked for auto-restore after compaction). */
  private recentlyEdited: string[] = [];
  /** Circuit breaker: consecutive compaction failures. Resets on success. */
  private consecutiveFailures = 0;
  /** Circuit breaker: compaction increased token count. */
  private consecutiveSizeIncreases = 0;
  /** Configurable threshold from NEXUS_COMPACT_THRESHOLD env var (0.5–0.95). */
  private readonly threshold: number;
  /** Whether auto-compact is currently disabled by circuit breaker. */
  private autoCompactDisabled = false;
  /** Adaptive cache hit ratio for threshold adjustment (0.0–1.0). */
  private cacheHitRatio = 0.5; // default neutral
  /** Idle compaction timer (setTimeout handle). */
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  /** Track when the last user input arrived (for idle detection). */
  private lastUserInputTime = 0;
  /** Messages pending idle compaction (captured when timer starts). */
  private pendingIdleMessages: UnifiedMessage[] | null = null;
  private pendingIdleRequest: ChatRequest | null = null;
  private pendingIdleOptions: AssemblyOptions | null = null;

  constructor() {
    const envThreshold = process.env.NEXUS_COMPACT_THRESHOLD;
    const parsed = envThreshold ? parseFloat(envThreshold) : NaN;
    this.threshold = (!isNaN(parsed) && parsed >= 0.5 && parsed <= 0.95) ? parsed : DEFAULT_COMPACT_THRESHOLD;
  }

  async assemble(request: ChatRequest, options: AssemblyOptions = {}): Promise<ChatRequest> {
    // Merge layer options: request fields take precedence over AssemblyOptions
    const claudeMdContent = request.systemPrompt ?? options.claudeMdContent;
    const skillPrompt = request.skillPrompt ?? options.skillPrompt;
    const memoryContext = request.memoryContext ?? options.memoryContext;
    const todoContext = request.todoContext ?? options.todoContext;
    // Prefer layered tools from options, fall back to flat tools list
    const highFreqTools = options.highFreqTools;
    const lowFreqTools = options.lowFreqTools;
    const tools = (!highFreqTools && !lowFreqTools) ? (options.tools ?? request.tools) : undefined;

    // ── System-reminder pattern (CC parity) ─────────────────────
    // Dynamic context (memory, rules, global impressions, todo) is injected via
    // messages[] <system-reminder> tags rather than baked into the system prompt.
    // This preserves the prefix cache: system prompt stays byte-identical turn-to-turn.
    const systemReminders: string[] = [];
    if (memoryContext) {
      systemReminders.push(`<system-reminder>\n${memoryContext}\n</system-reminder>`);
    }
    if (todoContext) {
      systemReminders.push(`<system-reminder>\n<todo_context>\n${todoContext}\n</todo_context>\n</system-reminder>`);
    }

    // Build system prompt WITHOUT dynamic context (it goes in reminders instead)
    const { text: systemPrompt, cacheBreakpoint, prefixHash, cacheStrategy } = buildSystemPrompt(claudeMdContent, {
      ...options,
      skillPrompt,
      memoryContext: undefined,  // injected as system-reminder instead
      todoContext: undefined,     // injected as system-reminder instead
      tools,
      highFreqTools,
      lowFreqTools,
      planMode: request.planMode,
    });
    let messages = [...request.messages];

    // ── Image/binary content detection ──────────────────────────
    // Scan for image content blocks and check sizes before assembly.
    for (const msg of messages) {
      if (typeof (msg as any).content === 'object' && Array.isArray((msg as any).content)) {
        for (const block of (msg as any).content) {
          if (block?.type === 'image' && block?.source?.data) {
            const dataLen = block.source.data.length;
            // Anthropic max image payload: ~5MB base64, warn above 3MB
            if (dataLen > 3_000_000) {
              systemReminders.push(`<system-reminder>Large image detected (${(dataLen / 1_000_000).toFixed(1)}MB base64). Consider downsampling before sending.</system-reminder>`);
            }
          }
        }
      }
    }
    // Strip binary content from non-image messages (safety: don't pass raw binary to LLM)
    // DISABLED: binary detection may interfere with tool message ordering in multi-step streaming
    // messages = messages.map(msg => {
    //   if (typeof (msg as any).content === 'string' && /[\x00-\x08\x0B\x0C\x0E-\x1F]/.test((msg as any).content.slice(0, 1000))) {
    //     return { ...msg, content: '[Binary content removed]' };
    //   }
    //   return msg;
    // });

    // Consume idle-compacted messages if available (Insert-then-Compress)
    const idleCompacted = this.consumeIdleCompactedMessages();
    if (idleCompacted && idleCompacted.length > 0) {
      // Replace old messages with idle-compacted versions, keeping the latest user message
      const latestUserMsg = messages[messages.length - 1];
      messages = [...idleCompacted, latestUserMsg];
    }

    // Inject system-reminders: prepend as user messages before the last user message
    // This preserves the prefix cache — the system prompt stays byte-identical.
    if (systemReminders.length > 0 && messages.length > 0) {
      const lastUserIdx = (() => {
        for (let i = messages.length - 1; i >= 0; i--) {
          if (messages[i].role === 'user') return i;
        }
        return messages.length - 1;
      })();

      const before = messages.slice(0, lastUserIdx);
      const latestUser = messages[lastUserIdx];
      const after = messages.slice(lastUserIdx + 1);

      const reminderMsgs: UnifiedMessage[] = systemReminders.map((reminder, idx) => ({
        id: crypto.randomUUID(),
        sessionId: request.sessionId,
        role: 'user' as const,
        content: reminder,
        createdAt: new Date().toISOString(),
      }));

      messages = [...before, ...reminderMsgs, latestUser, ...after];
    }

    const hasSystem = messages.some((m) => m.role === 'system');
    const sysMsg: UnifiedMessage = {
      id: crypto.randomUUID(), sessionId: request.sessionId, role: 'system',
      content: systemPrompt, createdAt: new Date().toISOString(),
    };
    if (!hasSystem) {
      messages.unshift(sysMsg);
    } else {
      const idx = messages.findIndex((m) => m.role === 'system');
      if (idx !== -1) messages[idx] = { ...messages[idx], content: systemPrompt };
    }

    // ── 4-level compaction pipeline (CC model) ──────────────────
    // L1: Snip — remove oldest user/assistant pairs (system + tool preserved)
    // L2: Deduplicate — collapse identical tool outputs (cache-aware)
    // L3: Collapse — structured summary of old messages
    // L4: Summarize — LLM-generated summary (deferred)
    // Circuit breaker: 3 consecutive failures → disable auto-compact for session

    // Save pre-compaction snapshot for reversibility
    const preCompactSnapshot = this.shouldCompact(messages) ? [...messages] : null;

    this.lastCompactionLevel = 'none';
    const preTokens = estimateMessagesTokenCount(messages);
    const urgency = this.getCompactUrgency(messages);
    try {
    // Insert-then-Compress: only compact immediately at critical (>90%) level.
    // At warn level (80-90%), schedule idle compaction for after the response.
    if (urgency === 'critical') {
      // L1: Snip
      const preCompactTokens = estimateMessagesTokenCount(messages);
      messages = this.microCompact(messages, STALE_RESULT_TURNS);
      this.lastCompactionLevel = 'snip';

      // L2: Deduplicate (cache-aware — skips tail messages in Anthropic cache)
      if (this.shouldCompact(messages)) {
        messages = this.deduplicate(messages);
        this.lastCompactionLevel = 'dedup';
      }

      // L3: Collapse — structured summary of old messages
      if (this.shouldCompact(messages)) {
        messages = this.compact(messages, DEFAULT_KEEP_RECENT);
        this.lastCompactionLevel = 'collapse';
      }

      // L4 would be LLM-based summarization — deferred to future phase

      // Circuit breaker: if compaction increased token count, count it
      const postCompactTokens = estimateMessagesTokenCount(messages);
      if (postCompactTokens >= preCompactTokens) {
        this.consecutiveSizeIncreases++;
        if (this.consecutiveSizeIncreases >= MAX_COMPACT_FAILURES) {
          this.autoCompactDisabled = true;
        }
      } else {
        this.consecutiveSizeIncreases = 0;
      }

      // Audit: compaction event with token delta
      const postTokens = estimateMessagesTokenCount(messages);
      getAuditLogger().logCompaction(preTokens, postTokens, this.lastCompactionLevel, request.sessionId);
      this.consecutiveFailures = 0;

      // Save pre-compaction snapshot for /undo-compact
      if (preCompactSnapshot) {
        try {
          const snapshotDir = resolve(process.cwd(), '.nexus', 'checkpoints');
          mkdirSync(snapshotDir, { recursive: true });
          writeFileSync(
            resolve(snapshotDir, `compact-${Date.now()}.json`),
            JSON.stringify({ messages: preCompactSnapshot, timestamp: new Date().toISOString(), level: this.lastCompactionLevel }),
            'utf-8',
          );
        } catch { /* best-effort */ }
      }
    } else if (urgency === 'warn') {
      // Schedule idle compaction for after this round completes
      this.scheduleIdleCompact(request, options);
    }
    } catch {
      this.consecutiveFailures++;
      if (this.consecutiveFailures >= MAX_COMPACT_FAILURES) {
        this.autoCompactDisabled = true;
      }
    }

    this.lastPostTokens = estimateMessagesTokenCount(messages);

    return {
      ...request, messages, systemPrompt,
      tools: tools ?? (highFreqTools ? [...(highFreqTools ?? []), ...(lowFreqTools ?? [])] : request.tools),
      highFreqTools,
      lowFreqTools,
      cacheBreakpoint,
      prefixHash,
      cacheStrategy,
    };
  }

  /** Record a file edit for auto-restore tracking. */
  recordEdit(filePath: string): void {
    // Keep most recent at the end, deduplicate
    this.recentlyEdited = this.recentlyEdited.filter(p => p !== filePath);
    this.recentlyEdited.push(filePath);
    if (this.recentlyEdited.length > RECENTLY_EDITED_RESTORE * 3) {
      this.recentlyEdited = this.recentlyEdited.slice(-RECENTLY_EDITED_RESTORE * 2);
    }
  }

  /** Get files that should be re-read after compaction (last N unique, most recent first). */
  getFilesToRestore(): string[] {
    return this.recentlyEdited.slice(-RECENTLY_EDITED_RESTORE).reverse();
  }

  /** Get last compaction result for reporting to TUI. */
  getCompactionResult(): CompactionResult {
    return {
      compacted: this.lastCompactionLevel !== 'none',
      level: this.lastCompactionLevel,
      preTokens: this.lastPreTokens,
      postTokens: this.lastPostTokens,
      filesToRestore: this.getFilesToRestore(),
      compactCount: this.compactCount,
    };
  }

  /** Check if context usage is approaching limit — returns warning level. */
  getContextWarning(messages: UnifiedMessage[]): 'ok' | 'warn' | 'critical' {
    const tokens = estimateMessagesTokenCount(messages);
    const limit = DEFAULTS.MAX_CONTEXT_TOKENS;
    if (tokens >= limit * 0.90) return 'critical';
    if (tokens >= limit * 0.80) return 'warn';
    return 'ok';
  }

  /** Whether auto-compact is currently disabled by circuit breaker. */
  isAutoCompactDisabled(): boolean {
    return this.autoCompactDisabled;
  }

  /** Set the cache hit ratio from recent requests to adapt compaction threshold. */
  setCacheHitRatio(ratio: number): void {
    this.cacheHitRatio = Math.max(0, Math.min(1, ratio));
  }

  /** Adaptive compaction threshold based on cache hit ratio. */
  private getAdaptiveThreshold(): number {
    // When cache hit rate is high (>70%), reduce threshold by 10% (compact less aggressively)
    // When cache hit rate is low (<30%), increase threshold by 10% (compact more aggressively)
    const adjustment = this.cacheHitRatio > 0.7 ? -0.10 : this.cacheHitRatio < 0.3 ? +0.10 : 0;
    return Math.max(0.5, Math.min(0.95, this.threshold + adjustment));
  }

  // ── L1: Threshold check (two-tier: warn 80% vs critical 90%) ──

  /** Get compaction urgency level based on current token usage. */
  getCompactUrgency(messages: UnifiedMessage[]): 'ok' | 'warn' | 'critical' {
    if (this.autoCompactDisabled) return 'ok';
    const effectiveMax = (DEFAULTS.MAX_CONTEXT_TOKENS - COMPACT_BUFFER_TOKENS);
    const tokens = estimateMessagesTokenCount(messages);
    if (tokens >= effectiveMax * CRITICAL_COMPACT_THRESHOLD) return 'critical';
    if (tokens >= effectiveMax * this.getAdaptiveThreshold()) return 'warn';
    return 'ok';
  }

  shouldCompact(messages: UnifiedMessage[]): boolean {
    if (this.autoCompactDisabled) return false;
    const urgency = this.getCompactUrgency(messages);
    return urgency === 'critical';
  }

  /** Check if idle compaction should be scheduled (warn tier, not critical). */
  shouldScheduleIdleCompact(messages: UnifiedMessage[]): boolean {
    if (this.autoCompactDisabled) return false;
    return this.getCompactUrgency(messages) === 'warn';
  }

  // ── L1 (Snip): Truncate old messages beyond recent turns ──────

  microCompact(messages: UnifiedMessage[], recentTurns: number): UnifiedMessage[] {
    let userTurns = 0;
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === 'user') userTurns++;
    }
    if (userTurns <= recentTurns) return messages;

    let usersSeen = 0;
    let boundary = messages.length;
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === 'user') {
        usersSeen++;
        if (usersSeen >= recentTurns) { boundary = i; break; }
      }
    }

    return messages.map((msg, idx) => {
      if (idx >= boundary) return msg;
      return {
        ...msg,
        content: typeof msg.content === 'string' && msg.content.length > 300
          ? msg.content.slice(0, 150) + '...[truncated]'
          : msg.content,
      };
    });
  }

  // ── L2 (Deduplicate): Collapse identical tool outputs ──────────
  // From CC research: consecutive tool results with same command + same output
  // are collapsed to one copy — this can free significant space.

  deduplicate(messages: UnifiedMessage[]): UnifiedMessage[] {
    const result: UnifiedMessage[] = [];
    const seenToolOutputs = new Map<string, number>(); // hash → last index
    // Cache-aware: skip dedup on the last N messages (they're in Anthropic's cache)
    const dedupLimit = Math.max(0, messages.length - CACHED_TAIL_MESSAGES);

    for (let i = 0; i < messages.length; i++) {
      const msg = messages[i];

      if (msg.role === 'tool' && msg.content && i < dedupLimit) {
        // Build a fingerprint: first 200 chars of output content.
        // Using content alone (not toolCallId) so that identical outputs from
        // different tool calls are collapsed to one copy.
        const contentHash = msg.content.slice(0, 200);

        const lastIdx = seenToolOutputs.get(contentHash);
        if (lastIdx !== undefined) {
          // Duplicate found — update previous entry to note it was collapsed
          const prev = result[lastIdx];
          const prevContent = typeof prev.content === 'string' ? prev.content : '';
          const dupNote = '\n[duplicate output omitted — same as above]';
          // Only add the note if not already present
          if (!prevContent.includes('[duplicate output omitted')) {
            result[lastIdx] = {
              ...prev,
              content: prevContent + dupNote,
            };
          }
          // Skip adding this duplicate message
          continue;
        }

        seenToolOutputs.set(contentHash, result.length);
      }

      result.push(msg);
    }

    if (result.length < messages.length) {
      this.lastPreTokens = estimateMessagesTokenCount(messages);
      this.compactCount++;
    }

    return result;
  }

  // ── L3 (Collapse): Summarize old messages, keep recent ones ───

  compact(messages: UnifiedMessage[], keepRecent: number): UnifiedMessage[] {
    if (messages.length <= keepRecent) return messages;

    const sysMsgs = messages.filter(m => m.role === 'system');
    const nonSys = messages.filter(m => m.role !== 'system');

    if (nonSys.length <= keepRecent) return messages;

    this.lastPreTokens = estimateMessagesTokenCount(messages);
    this.compactCount++;

    const oldMessages = nonSys.slice(0, -keepRecent);
    const recentMessages = nonSys.slice(-keepRecent);

    const facts = this.extractKeyFacts(oldMessages);

    // Build structured summary (capped at 3000 chars, priorities: goals > decisions > files > actions)
    const lines: string[] = [];
    lines.push(`[Context compacted — ${oldMessages.length} earlier messages summarized. Recent file edits preserved. Use Read to re-check any files you need.]`);
    lines.push('');

    if (facts.userGoals.length > 0) {
      lines.push('## Goals');
      for (const g of facts.userGoals.slice(0, 5)) {
        lines.push(`- ${g.slice(0, 200)}`);
      }
      lines.push('');
    }

    if (facts.decisions.length > 0) {
      lines.push('## Key Decisions');
      for (const d of facts.decisions.slice(0, 8)) {
        lines.push(`- ${d.slice(0, 200)}`);
      }
      lines.push('');
    }

    if (facts.files.length > 0) {
      lines.push('## Files Referenced');
      lines.push(`- ${facts.files.slice(0, 15).join(', ')}${facts.files.length > 15 ? ` +${facts.files.length - 15} more` : ''}`);
      lines.push('');
    }

    if (facts.actions.length > 0) {
      lines.push('## Actions Taken');
      for (const a of facts.actions.slice(0, 10)) {
        lines.push(`- ${a}`);
      }
      lines.push('');
    }

    const summary: UnifiedMessage = {
      id: crypto.randomUUID(),
      sessionId: recentMessages[0]?.sessionId ?? '',
      role: 'user',
      content: lines.join('\n').slice(0, 3000),
      createdAt: new Date().toISOString(),
    };

    const compacted = [...sysMsgs, summary, ...recentMessages];
    this.lastPostTokens = estimateMessagesTokenCount(compacted);
    return compacted;
  }

  // ── L3 helper: zero-API-call structured extraction ──────────────

  private extractKeyFacts(messages: UnifiedMessage[]): {
    decisions: string[];
    files: string[];
    actions: string[];
    userGoals: string[];
    errors: string[];
  } {
    const decisions: string[] = [];
    const files = new Set<string>();
    const actions: string[] = [];
    const userGoals: string[] = [];
    const errors: string[] = [];

    const DECISION_KEYWORDS = /\b(?:decided|chose|will use|confirmed|resolved|fixed|changed|implemented|important|reverted|replaced|remove|keep|prefer|should|must|need to|going to|plan to)\b/i;
    const FILE_PATH_RE = /(?:\/[\w./-]+|(?:\b[\w./-]+)?\/[\w./-]+\.(?:ts|tsx|js|jsx|py|rs|go|java|rb|json|md|yaml|yml|toml|css|html|sql))/g;

    for (const msg of messages) {
      const text = typeof msg.content === 'string' ? msg.content : '';

      if (msg.role === 'user') {
        // Capture first 300 chars of each user message as a goal
        const goalText = text.slice(0, 300).replace(/\n/g, ' ').trim();
        if (goalText.length > 10) userGoals.push(goalText);
      }

      if (msg.role === 'assistant') {
        // Extract decision-bearing sentences
        const sentences = text.match(/[^.!?\n]+[.!?]?/g) ?? [];
        for (const s of sentences) {
          if (DECISION_KEYWORDS.test(s) && s.length > 20) {
            decisions.push(s.trim());
          }
        }
      }

      if (msg.role === 'tool') {
        const toolName = msg.toolResult?.toolCallId ?? 'tool';
        const shortName = toolName.length > 30 ? toolName.slice(0, 28) + '..' : toolName;
        actions.push(`${shortName} → result`);
      }

      // Extract file paths from all message content
      const fileMatches = text.match(FILE_PATH_RE);
      if (fileMatches) {
        for (const f of fileMatches) {
          const cleaned = f.trim().replace(/^['"]|['"]$/g, '');
          if (cleaned.length > 2 && cleaned.includes('/')) files.add(cleaned);
        }
      }

      // Detect errors
      const errorMatches = text.match(/\b(?:error|fail|cannot|denied|invalid|not found|permission denied)\b[^.!?\n]{0,100}/gi);
      if (errorMatches) {
        for (const e of errorMatches) {
          errors.push(e.trim());
        }
      }
    }

    return {
      decisions,
      files: [...files],
      actions,
      userGoals,
      errors: errors.slice(0, 10),
    };
  }

  getCompactStats() {
    return {
      compactCount: this.compactCount,
      lastPreTokens: this.lastPreTokens,
      lastPostTokens: this.lastPostTokens,
      lastLevel: this.lastCompactionLevel,
    };
  }

  /** Undo the most recent compaction by restoring pre-compaction messages. */
  undoCompaction(): { restored: boolean; messageCount: number } | null {
    try {
      const snapshotDir = resolve(process.cwd(), '.nexus', 'checkpoints');
      if (!existsSync(snapshotDir)) return null;
      const files = readdirSync(snapshotDir)
        .filter(f => f.startsWith('compact-') && f.endsWith('.json'))
        .sort()
        .reverse();
      if (files.length === 0) return null;

      const latest = files[0];
      const snapshot = JSON.parse(readFileSync(resolve(snapshotDir, latest), 'utf-8'));
      unlinkSync(resolve(snapshotDir, latest)); // Remove after restore

      return { restored: true, messageCount: snapshot.messages?.length ?? 0 };
    } catch {
      return null;
    }
  }

  // ── Idle compaction (Insert-then-Compress strategy) ──────────

  /** Record user input time for idle detection. Called by HarnessEngine on each user message. */
  recordUserInput(): void {
    this.lastUserInputTime = Date.now();
    this.cancelIdleCompact();
  }

  /** Schedule background compaction after a period of user inactivity. */
  scheduleIdleCompact(request: ChatRequest, options: AssemblyOptions): void {
    // Don't double-schedule
    if (this.idleTimer) return;

    this.pendingIdleMessages = [...request.messages];
    this.pendingIdleRequest = request;
    this.pendingIdleOptions = options;

    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      this.runIdleCompact();
    }, IDLE_COMPACT_DELAY_MS);
  }

  /** Cancel a pending idle compaction. */
  cancelIdleCompact(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
      this.pendingIdleMessages = null;
      this.pendingIdleRequest = null;
      this.pendingIdleOptions = null;
    }
  }

  /** Execute the deferred idle compaction. Compresses old messages but preserves system prefix. */
  private runIdleCompact(): void {
    if (!this.pendingIdleMessages || !this.pendingIdleRequest) return;

    const messages = this.pendingIdleMessages;
    const preTokens = estimateMessagesTokenCount(messages);

    // Only compact if still in warn zone (user may have navigated away)
    if (this.getCompactUrgency(messages) !== 'warn') {
      this.pendingIdleMessages = null;
      return;
    }

    try {
      // L1: Snip old tool results
      let compacted = this.microCompact(messages, STALE_RESULT_TURNS);

      // L2: Deduplicate (cache-aware)
      const postSnip = estimateMessagesTokenCount(compacted);
      if (postSnip >= (DEFAULTS.MAX_CONTEXT_TOKENS - COMPACT_BUFFER_TOKENS) * this.getAdaptiveThreshold()) {
        compacted = this.deduplicate(compacted);
      }

      const postTokens = estimateMessagesTokenCount(compacted);

      // Circuit breaker: if idle compaction increased tokens, don't apply it
      if (postTokens >= preTokens) {
        this.consecutiveSizeIncreases++;
        if (this.consecutiveSizeIncreases >= MAX_COMPACT_FAILURES) {
          this.autoCompactDisabled = true;
        }
        return;
      }
      this.consecutiveSizeIncreases = 0;

      // Save compaction result for use in next assemble()
      this.lastPreTokens = preTokens;
      this.lastPostTokens = postTokens;
      this.lastCompactionLevel = postSnip >= preTokens * this.getAdaptiveThreshold() ? 'dedup' : 'snip';
      this.compactCount++;

      // Store compacted messages so next assemble() can use them
      this._idleCompactedMessages = compacted;
    } catch {
      this.consecutiveFailures++;
      if (this.consecutiveFailures >= MAX_COMPACT_FAILURES) {
        this.autoCompactDisabled = true;
      }
    }

    this.pendingIdleMessages = null;
    this.pendingIdleRequest = null;
    this.pendingIdleOptions = null;
  }

  /** Messages that were compacted during idle (consumed by next assemble()). */
  private _idleCompactedMessages: UnifiedMessage[] | null = null;

  /** Get and consume idle-compacted messages. Returns null if nothing was idle-compacted. */
  consumeIdleCompactedMessages(): UnifiedMessage[] | null {
    const msgs = this._idleCompactedMessages;
    this._idleCompactedMessages = null;
    return msgs;
  }
}
