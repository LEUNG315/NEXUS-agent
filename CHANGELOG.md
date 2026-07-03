# Nexus Changelog

## 2026-07-02

### Fixed
- **Streaming tool calls** across 6 providers (OpenAI, DeepSeek, OpenRouter, Anthropic, Gemini, Ollama). OpenAI-compatible providers emitted each SSE delta as a separate incomplete tool-call-start. Anthropic completely ignored `tool_use` events. Fixed by accumulating arguments across deltas and yielding only on `finish_reason`/`content_block_stop`.
- **deduplicateToolResults** collapsing different tool_call results with identical error strings. OpenAI requires 1:1 tool_call:tool_result mapping. Fixed by including `toolCallId` prefix in the dedup key.
- **ToolExecutor permission** not checking `manifest.permission` as an allow source, causing built-in `allow` tools (like TodoWrite) to require confirmation. Fixed by adding `manifestDefault === 'allow'` to the resolution chain.
- **File change detection** extracting paths from non-edit tool outputs (web-fetch HTML). Fixed by restricting to edit tools only.
- **Stream interruption** not retried: `isRecoverable()` only caught `HarnessError`, missing `TypeError` (network) and `AbortError`. Widened recovery check.
- **Output budget enforcement** reading `event.usage?.outputTokens` on text-delta events that never carry usage data. Changed to `assistantContent.length > outputBudget * 3`.
- **Workspace path**: `file-read.ts` resolved to `{cwd}/workspace` while `glob.ts`/`grep.ts` used `{cwd}`. Unified all tools to `process.env.NEXUS_WORKSPACE ?? process.cwd()`.
- **Startup script** (`apps/cli/bin/nexus`) unconditionally `cd`-ed to nexus install directory, making `process.cwd()` always point to the nexus source tree regardless of where the user invoked it. Now exports `NEXUS_WORKSPACE` env var preserving the original CWD, `cd`s to nexus root for config loading.
- **Research mode permissions**: base `permissionMode` was `'plan'` (read-only), blocking all write/edit tools even in write-capable stages. Changed to `'acceptEdits'`.
- **Session title control characters**: auto-generated session titles only replaced `\n`, missing `\r` (carriage return) from Windows-style line endings. `\r` causes the terminal cursor to jump to column 0, overwriting earlier characters — this made the selection cursor `▸` disappear in the session list and produced rendering artifacts (stacking separator lines). Now uses `/[\r\n]+/g` at all 3 title entry points (auto-create, manual create, rename), plus whitespace collapse and trim.
- **Session list ghosting on delete**: Ink's log-update could not track the line count change when `SessionsPanel` shrank after deleting sessions, leaving ghost copies of the entire status bar + divider + input area. Fixed by (1) removing the Ink-rendered divider line that amplified the ghosting, (2) keying `SessionsPanel` on `sessions.length` so Ink mounts a fresh panel on each delete, and (3) keying the panel container on `state.page` so page transitions force clean remounts.
- **Status bar ghosting with multi-line input**: the multi-line text area varied in height from 1–N Ink rows. When the input shrank (e.g. deleting lines), Ink's log-update left old render lines visible — producing duplicate status bars in the scrollback. Fixed by capping visible input rows at 6 with empty padding rows, so the component height is always stable regardless of how much (or how little) text the user typed.
- **No way to clear input**: Esc cleared panels and overlays but had no handler for the chat page itself. Now Esc on the chat page (no streaming, no overlay) clears the entire input and cursor position.
- **Bash permission in acceptEdits mode**: `ToolPermissionManager` forced bash to `ask-user` even in `acceptEdits` mode, causing "Tool requires user confirmation" errors in research/autopilot modes. Changed to `allow` for bash in acceptEdits; only agent spawn still prompts.
- **Tool name aliases**: model frequently uses CC-style PascalCase names (`Read`, `Grep`) or alternate spellings (`read-file` vs `file-read`). Added `ToolRegistry.addAlias()` mapping 8 aliases so tools resolve regardless of naming convention.
- **grep error messages**: reported the raw `searchPath` argument instead of the resolved absolute path, making path debugging difficult. Now reports `resolvedPath`.
- **file-read manifest permission**: incorrectly marked `ask-user` despite being a read-only tool. Changed to `allow` consistent with grep/glob/ls.
- **Workspace boundary enforcement**: `write`/`edit`/`multi-edit` tools only validated via `PathCheck` (system dirs, sensitive files) but had no workspace boundary check. Model could write files outside `NEXUS_WORKSPACE`, e.g. into the nexus source tree instead of the testbed. Added `isWithinWorkspace()` gate matching `file-read`'s behavior.
- **Bash tool CWD leakage**: `spawn('bash')` inherited the Node process CWD (`nexus` install dir) instead of using `NEXUS_WORKSPACE`. Running `pwd` in bash showed the nexus source tree, confusing the model into treating it as the workspace. Added `cwd` option to spawn.
- **Workspace boundary for remaining read tools**: `ls`/`glob`/`grep` lacked workspace boundary checks, so absolute paths outside the workspace (e.g. `/home/leung/Projects/nexus/src/utils`) were silently searched instead of being blocked. Added `isWithinWorkspace()` gate to all three.
- **ls/glob/grep path resolution fragmentation**: `ls`/`glob`/`grep` each had their own local `getWorkspaceDir()` + `isWithinWorkspace()` instead of using the shared `resolveWorkspacePath`. This meant absolute paths from the model (e.g. `/home/leung/Projects/nexus/src`) were rejected outright by these three tools, while `file-read`/`edit`/`write`/`multi-edit` would silently remap them. Unified all tools to call `resolveWorkspacePath` so every tool has the same path-remapping behavior.
- **web-search API config never wired**: tool was implemented and registered but `setWebSearchConfigGetter` was never called, so all search queries returned "not configured" and model fell back to raw `web-fetch`. Now reads `SERPER_API_KEY`, `BRAVE_API_KEY`, or `GOOGLE_API_KEY`+`GOOGLE_CSE_ID` from env. Also fixed Brave (GET with query params + X-Subscription-Token header) and Google CSE (GET with key+cx in URL) request formats, and added Brave `web.results` response parsing.
- **Excessive tool calls from mandatory verify step**: SystemPrompt's execution protocol required "type-check compiles with zero errors" for every task. Model ran `bash` with `tsc` (downloading packages) even for trivial refactors like extracting a shared function. Changed verify step to conditional: only when user asks for tests, signatures change, or critical path is affected. For simple refactors, re-reading the file is sufficient verification.
- **Duplicate user message in scrollback**: during fast Enter key presses, the key handler could fire twice before React flushed `isStreaming: true`, causing `handleSend` to enqueue the same message twice. Fixed by adding `streamingRef.current` check in the key handler (synchronous guard, bypasses React batching).

- **web-search "not configured" blocked retry**: HarnessEngine's "all tools failed" guard killed the round immediately — the model never saw the failure messages and couldn't fall back to web-fetch. Changed to allow one retry round: first all-fail injects a strong reminder ("switch your approach, use web-fetch instead"), second consecutive all-fail kills the round. Combined with updated web-search error message that explicitly says "Fall back to web-fetch on 1-2 authoritative sources."

### Changed
- **Output depth**: enhanced RESEARCH AND ANALYSIS TASKS section with structure requirements (min 6 sections for briefs, min 3 tables for comparisons, code comparison examples, numbered tutorial steps with WHY). Added mandatory Sources citation after any web-fetch/web-search response.
- **Tool efficiency**: added parallel web-fetch guidance (launch 3+ fetches simultaneously) and early-output strategy (start writing after 2-3 sources, don't wait to collect everything).
- **Current date injection**: `<environment>` block now includes `Current date: YYYY-MM-DD` dynamically computed at startup, preventing models from defaulting to training-era dates (e.g. "2025" vs actual "2026").
- **UI beautification**: status bar redesigned as three-column layout (mode label with background color block | model name | context tokens + elapsed time). Separator character changed from `─` to `╌`. Error banners use yellow background + black text chip. Input prompt shows "Ask anything..." placeholder when empty. Cursor color changed from cyan to theme accent. Elapsed time shown during streaming in status bar.
- **web-search "not configured" blocked fallback**: error message told the model to configure a key but didn't suggest falling back to web-fetch. If web-search was the only tool in a round, the "all tools failed" guard killed the round before retry. Updated error message to explicitly say "Fall back to web-fetch on 1-2 authoritative sources."
- **Bash over-use for precondition checks**: model used `bash` to check directory existence before `write` (write does mkdir), verify package installation (package.json declares deps), and run `tsc` for trivial refactors. Added 3 explicit "Do NOT use Bash to..." rules to the BASH section.
- **web-fetch used for discovery instead of web-search**: model hit CoinGecko API directly with web-fetch rather than using web-search to find information. Rewrote DATA RETRIEVAL STRATEGY to establish clear priority: web-search for discovery, web-fetch only for known URLs. Added explicit "Do NOT use web-fetch to guess URLs or hit raw JSON APIs."
- **`read` tool alias**: model used bare `read` name which resolved to nothing. Added to alias table alongside existing `read-file`/`Read`.
- **Anti-hallucination guard insufficient**: model fabricated success ("已创建 src/utils/string.ts") after both `file-read` and `write` returned "Access denied" errors. Two fixes: (1) all workspace boundary errors now include actionable guidance ("Use a relative path within the workspace") and the denied path; (2) failed tool results are prefixed with `TOOL CALL FAILED:` so the model cannot miss the error; (3) when 100% of tools in a round fail, the injected reminder escalates to `priority="critical"` with explicit instructions not to fabricate.

### Added
- **Mode → thinking effort wiring**: `ChatRequest` now carries `effort` and `thinkingBudget` from the active mode to all 5 providers (Anthropic, OpenAI, DeepSeek, OpenRouter, Gemini). Mapping: `off→off/0`, `quick→4096`, `deep→16384`, `research→32768`.
- **Anti-hallucination guard**: when any tool in a round returns an error, the engine injects a `<system-reminder>` message telling the model not to fabricate success. Uses `role: 'user'` to avoid OpenAI-compatible API restrictions on mid-conversation `system`/`tool` roles without required fields.
- **Tool failure honesty** rule in `SystemPrompt.ts`: new "TOOL FAILURE HONESTY" entry in `<failure_modes_to_avoid>`.
- **Edit tool description** now explicitly states "EXISTING file...use the write tool to create new files."
- **`@mozilla/readability` + `jsdom`** for HTML article extraction in `web-fetch`. Strips nav/footer/ads, caps at 30KB, falls back to regex strip.
- **Research mode 7-stage pipeline** (`ModeSystem.ts`): baseline_reproduction → parameter_sweep → ablation → analysis → paper_writing → review → archive.
- **Semantic intent classification** in `Router.ts`: 6 labels (experiment/analysis/implementation/debugging/exploration/conversation) with keyword heuristic fallback.
- **Per-model rate limiting** with exponential backoff on 429 responses (`RateLimiter.ts`).
- **Bash permission AST analysis** in `ToolPermissionManager.ts`: quote-aware tokenization, destructiveness detection.
- **Research auto-advance** in `ResearchStageMachine.ts`: completion criteria for all 7 stages.
- **SweepEngine** for parameter grid batch execution with independent seeds/traces.
- **WorkflowEngine** DSL primitives: `pipeline()`, `parallel()`, `runWorkflow()`, `loopUntilDry()`.
- **HookManager** MCP/Agent hook execution with `Promise.race` timeout protection.
- **MCPClient health checks**: 30-second interval with auto-reconnect.
- **UsageTracker budget tracking**: `setBudget()`, `tagSessionBudget()`, per-session stats.
- **E2E runtime test** (62 checks) and **stress test** (93 checks).
- **Output formatting**: dual-layer (prompt-level `output_formatting` + code-level `HARD_STRIP_PATTERNS` in `ResponseNormalizer`).

### Changed
- **System prompt**: identity changed to "Nexus AI". Added DATA RETRIEVAL STRATEGY, ANTI-PATTERNS section (8 forbidden patterns), RESEARCH AND ANALYSIS TASKS section.
- **ANSI rendering** (`writeMarkdown` only): `#`/`##` bold white, `###` bold white, bullets use dim `-`, checklists use `- [ ]`/`- [x]`, code blocks left border only. Chrome (banner, separators, tool banners, cost line) unchanged.
- **Agent wiring**: `setAgentManagerForSendMessage` called after AgentManager instantiation.
- **ToolExecutor** permission resolution: `anyAllow = approvalDecision==='allow' || permission==='allow' || manifestDefault==='allow'`.
- **All tool files** (`edit.ts`, `write.ts`, `ls.ts`, `bash.ts`, `multi-edit.ts`, `file-read.ts`, `glob.ts`, `grep.ts`) now resolve paths via `NEXUS_WORKSPACE` env var, falling back to `process.cwd()`.

### Infrastructure
- **GitHub repo**: https://github.com/LEUNG315/NEXUS-agent (private)
- **1113 tests passing**, 0 regressions across all changes
- **Testbed**: `/tmp/nexus-testbed` for CC vs Nexus format comparison (10 questions)
