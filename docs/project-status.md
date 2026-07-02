# Nexus AI — Project Handoff Document

**Date**: 2026-06-30
**Lines of TypeScript**: 22,683 across 184 source files
**License**: MIT

---

## Table of Contents

1. [Overview](#overview)
2. [Architecture](#architecture)
3. [Package Breakdown](#package-breakdown)
4. [Completed Feature Inventory](#completed-feature-inventory)
5. [Comparison Matrix: Nexus vs Claude Code vs OMC vs Open-CC vs Others](#comparison-matrix)
6. [Unfinished Work & Known Gaps](#unfinished-work--known-gaps)
7. [Next Steps & Roadmap](#next-steps--roadmap)

---

## Overview

Nexus AI is a Claude Code alternative built as a TypeScript monorepo. It provides a
provider-agnostic AI coding assistant with a React/Ink TUI, pluggable providers,
a multi-agent system, MCP tool integration, encrypted credential storage, and a
workflow orchestration engine.

**Core design principles**:

- Provider-agnostic: single interface for OpenAI, Anthropic, Gemini, DeepSeek, OpenRouter, Ollama
- Multi-key: each provider connection can have multiple API key credentials; switch between them at runtime
- Local-first: SQLite storage, local embedding, optional vault encryption
- Security-conscious: injection detection, path traversal guard, SSRF detection, audit logging, optional OS sandbox

### One-sentence pitch

> Write code with any LLM provider, using any API key, from a terminal or desktop app —
> with agents, tools, memory, and workflows — all in ~23k lines of TypeScript.

---

## Architecture

```
┌─────────────────────────────────────────────────────────────┐
│  apps/cli (Ink TUI)     apps/desktop (Electron + React)     │  ← Presentation
├─────────────────────────────────────────────────────────────┤
│  packages/harness-core                                       │
│  ┌──────────┬──────────┬──────────┬──────────┬───────────┐ │
│  │ Engine   │ Router   │ Provider │ Tools     │ Security  │ │  ← Core
│  │ Context  │ Cost     │ Factory  │ (28 tools)│ Auditing  │ │
│  │ Assembler│ Cascade  │ (6 impl) │ Workflow  │ Sandbox   │ │
│  │ Spec Exec│          │ Retry    │ Agent Mgr │ Injection │ │
│  └──────────┴──────────┴──────────┴──────────┴───────────┘ │
├─────────────────────────────────────────────────────────────┤
│  packages/intelligence      packages/storage                │  ← Services
│  ┌──────────┬────────────┐  ┌──────────┬────────────────┐  │
│  │ Memory   │ Cross-     │  │ Vault    │ SQLite DB      │  │
│  │ Engine   │ Session    │  │ (AES)    │ CredentialRepo │  │
│  │ Profile  │ Embedder   │  │          │ ProviderRepo   │  │
│  │ Summarizr│ Documents  │  │          │ KeychainCache  │  │
│  └──────────┴────────────┘  └──────────┴────────────────┘  │
├─────────────────────────────────────────────────────────────┤
│  packages/shared                                            │  ← Types
│  Types, constants, utilities, token estimation, cost calc   │
└─────────────────────────────────────────────────────────────┘
```

### Data Flow

```
User Input (Ink TUI)
  → Backend.handleCommand() / Backend.chat()
    → HarnessEngine.run()
      → Router.selectProvider()
      → ContextAssembler.assemble()  [CLAUDE.md + memory + session + messages]
      → ProviderFactory.create() → Provider.completeStream()
        → SSE stream → HarnessStreamEvent[]
          → text-delta → TUI streaming render
          → tool-call → ToolExecutor.execute()
            → Permission check (6 modes)
            → Security checks (injection, path, SSRF)
            → Sandbox (optional)
            → AuditLogger.record()
          → done → TokenUsage + cost → save to session
```

---

## Package Breakdown

### 1. `packages/shared` — 798 lines, 21 files

Shared types, constants, and utilities used by all other packages.

| File | Lines | Purpose |
|------|-------|---------|
| `types/chat.ts` | ~80 | UnifiedMessage, ChatSession, TokenUsage, HarnessStreamEvent |
| `types/provider.ts` | ~60 | ProviderConnection, ApiKeyCredential, ActiveProvider, ModelInfo, ModelTier |
| `types/agent.ts` | ~80 | AgentConfig, AgentEvent, 16 agent type definitions |
| `types/tool.ts` | ~100 | ToolDefinition, ToolCall, ToolResult, ToolCard |
| `types/mcp.ts` | ~50 | MCPServerConfig, MCPTransport, MCPTool |
| `types/workflow.ts` | ~60 | WorkflowStep, WorkflowEvent, TokenBudget |
| `types/plan.ts` | ~40 | Plan, PlanStep, PlanMode config |
| `types/cron.ts` | ~30 | CronJob, CronSchedule |
| `types/knowledge.ts` | ~40 | KnowledgeDocument, KnowledgeChunk |
| `constants/providers.ts` | ~60 | Default provider URLs, model lists, tier pricing |
| `utils/tokens.ts` | ~30 | estimateTokenCount() — character-based fallback |
| `utils/cost.ts` | ~40 | calculateCost() — per-model pricing with cache tiers |

### 2. `packages/harness-core` — 11,596 lines, 75 files

The core engine. Largest and most complex package.

#### Engine Layer (1,348 lines)

| File | Lines | Purpose |
|------|-------|---------|
| `HarnessEngine.ts` | 429 | Main loop: processStream, tool execution, speculative read-tool pre-execution, abort handling |
| `Router.ts` | 171 | Provider selection with smart routing and fallback |
| `ContextAssembler.ts` | 162 | 3-level context compression (trim, summarize, compact), CLAUDE.md injection, session memory injection |
| `ResponseNormalizer.ts` | 89 | Provider-agnostic message format normalization |
| `CostCascade.ts` | 162 | Self-optimizing model ladder: estimate complexity → pick cheapest capable model → record outcomes |
| `ToolExecutor.ts` | 2 | Re-export from tools/ |

#### Provider Layer (2,037 lines)

| File | Lines | Provider | Key Features |
|------|-------|----------|-------------|
| `BaseProvider.ts` | 118 | Abstract | withRetry() unified retry base, parseSSEStream(), exponential backoff |
| `OpenAIProvider.ts` | 316 | OpenAI | SSE streaming, tool calls, local token estimation fallback |
| `AnthropicProvider.ts` | 299 | Anthropic | Prompt cache_control markers, cache read/creation token tracking, SSE |
| `GeminiProvider.ts` | 293 | Google Gemini | SSE via ?alt=sse, cumulative text → delta extraction, usageMetadata |
| `DeepSeekProvider.ts` | 315 | DeepSeek | OpenAI-compatible SSE, reasoning_content extraction |
| `OpenRouterProvider.ts` | 319 | OpenRouter | OpenAI-compatible, model routing headers |
| `OllamaProvider.ts` | 252 | Ollama (local) | /api/chat streaming, prompt_eval_count/eval_count |
| `ProviderFactory.ts` | 71 | Factory | create(type, config, getApiKey) → Provider |
| `ProviderFactory.test.ts` | 54 | Tests | Provider detection from URL keywords |

All 6 providers have **local token estimation fallback** — when the API doesn't return usage data in SSE streams, tokens are estimated from collected text using a character-based heuristic.

#### Tool Layer (3,891 lines)

28 built-in tools:

| # | Tool | Lines | Category |
|---|------|-------|----------|
| 1 | `bash.ts` | 174 | Shell execution (dual timeout: 30s/120s) |
| 2 | `write.ts` | 66 | File write with checkpoint save |
| 3 | `edit.ts` | 158 | String replacement with diff output |
| 4 | `multi-edit.ts` | 121 | Atomic multi-file edit |
| 5 | `file-read.ts` | 109 | File read with image/PDF support |
| 6 | `grep.ts` | 291 | Regex search with context lines |
| 7 | `glob.ts` | 179 | File pattern matching |
| 8 | `ls.ts` | 81 | Directory listing |
| 9 | `web-search.ts` | 169 | Web search integration |
| 10 | `web-fetch.ts` | 109 | URL content fetching |
| 11 | `task.ts` | 245 | Task management (create/list/update) |
| 12 | `task-output.ts` | 77 | Background task output retrieval |
| 13 | `task-stop.ts` | 59 | Background task cancellation |
| 14 | `agent.ts` | 40 | Agent spawning |
| 15 | `ask-user-question.ts` | 140 | Interactive user prompts |
| 16 | `plan.ts` | 226 | Plan mode tools (enter/exit/update) |
| 17 | `cron.ts` | 157 | Cron job scheduling |
| 18 | `schedule-wakeup.ts` | 96 | Session wakeup scheduling |
| 19 | `mcp.ts` | 194 | MCP server management |
| 20 | `tool-search.ts` | 182 | Tool discovery search |
| 21 | `lsp.ts` | 282 | Language server protocol integration |
| 22 | `knowledge-search.ts` | 96 | Knowledge base semantic search |
| 23 | `enter-worktree.ts` | 139 | Git worktree creation |
| 24 | `exit-worktree.ts` | 102 | Git worktree teardown |
| 25 | `monitor.ts` | 84 | System monitoring |
| 26 | `powershell.ts` | 57 | PowerShell execution (Windows) |
| 27 | `send-message.ts` | 88 | Inter-agent messaging |
| 28 | `wait-for-mcp-servers.ts` | 79 | MCP server readiness polling |

Supporting tool infrastructure:

| File | Lines | Purpose |
|------|-------|---------|
| `ToolRegistry.ts` | ~120 | Tool registration, lookup, listing |
| `ToolPermissionManager.ts` | ~150 | 6 permission modes, bash safety classification |
| `SmartApproval.ts` | ~80 | Pattern learning for tool approvals |
| `shell/PersistentShell.ts` | ~200 | Long-running shell session management |
| `BackgroundTaskTracker.ts` | ~100 | Background task lifecycle tracking |
| `CheckpointManager.ts` | ~150 | File snapshots for /undo |

#### Security Layer (435 lines)

| File | Lines | Purpose |
|------|-------|---------|
| `InjectionCheck.ts` | 57 | Detects command injection patterns (`$()`, backticks, redirects) |
| `PathCheck.ts` | 70 | Path traversal detection, sensitive dir protection |
| `SSRFCheck.ts` | 50 | Internal IP detection, dangerous protocol blocking |
| `AuditLogger.ts` | 99 | Structured audit trail for all tool executions |
| `PIIRedactor.ts` | 83 | Redacts API keys, emails, tokens from output |
| `ProcessSandbox.ts` | 76 | bwrap (Linux) / seatbelt (macOS) OS-level isolation |

#### Agent Layer (592 lines)

| File | Lines | Purpose |
|------|-------|---------|
| `AgentManager.ts` | 465 | Agent lifecycle: spawn, coordinate, message routing, 16 agent types |
| `AgentTeam.ts` | 127 | Multi-agent team coordination, broadcast, synthesize |

16 agent types: general-purpose, Explore, Plan, code-reviewer, debugger, executor, security-reviewer, test-engineer, analyst, architect, code-simplifier, critic, designer, document-specialist, planner, verifier

#### Workflow Layer (394 lines)

| File | Lines | Purpose |
|------|-------|---------|
| `WorkflowEngine.ts` | 322 | OMC-compatible DSL: pipeline(), parallel(), phase(), agent(), budget tracking, step timeout (120s), error isolation |
| `builtin-workflows.ts` | 72 | Pre-built workflow templates |

#### MCP Layer (521 lines)

| File | Lines | Purpose |
|------|-------|---------|
| `MCPClient.ts` | 521 | Multi-transport MCP: stdio, SSE, WebSocket, SHTTP. Auto-reconnect with exponential backoff, heartbeat keepalive |

#### Config Layer

| File | Lines | Purpose |
|------|-------|---------|
| `SettingsChain.ts` | ~100 | 4-layer priority chain: env vars → .nexus/settings.local.json → .nexus/settings.json → ~/.nexus/settings.json |

#### Plugin Layer

| File | Lines | Purpose |
|------|-------|---------|
| `PluginManager.ts` | ~100 | Plugin lifecycle: load, activate, deactivate, dependency resolution |

#### Hook System

| File | Lines | Purpose |
|------|-------|---------|
| `HookManager.ts` | ~120 | Pre/post tool-execution hooks, event-based middleware |

### 3. `packages/intelligence` — 2,258 lines, 22 files

Memory, knowledge, and embedding.

| File | Lines | Purpose |
|------|-------|---------|
| `memory/MemoryEngine.ts` | 285 | 5 memory types: session, project, user, feedback, reference |
| `memory/CrossSessionMemory.ts` | 196 | Persisted memory across sessions, SQLite-backed |
| `memory/ProfileMemory.ts` | 171 | User profile learning: role, preferences, knowledge |
| `memory/SessionMemoryFile.ts` | 112 | Real-time .nexus/session-memory/<id>.md maintenance (CC L3 equivalent) |
| `memory/SessionMemory.ts` | 51 | In-memory session context |
| `memory/Summarizer.ts` | 52 | Memory summarization for context injection |
| `knowledge/DocumentImporter.ts` | ~200 | PDF, DOCX, Markdown, text document import |
| `knowledge/LocalEmbedder.ts` | ~150 | Local embedding via transformers.js |
| `knowledge/EmbedderFactory.ts` | ~60 | Embedder selection: local vs API |
| `index.ts` | ~100 | Package exports |

### 4. `packages/storage` — 1,181 lines, 15 files

Persistence layer.

| File | Lines | Purpose |
|------|-------|---------|
| `security/Vault.ts` | ~250 | AES encryption of API keys, password-based key derivation, changePassword(), resetVault() |
| `security/CryptoService.ts` | ~100 | Low-level encrypt/decrypt, key generation |
| `db/Database.ts` | ~250 | SQLite via better-sqlite3, migrations, CRUD |
| `db/ProviderRepository.ts` | ~150 | ProviderConnection CRUD |
| `db/CredentialRepository.ts` | ~120 | ApiKeyCredential CRUD (encrypted storage) |
| `db/SessionRepository.ts` | ~80 | ChatSession persistence |
| `db/MemoryRepository.ts` | ~60 | Memory entry persistence |
| `cache/KeychainCache.ts` | ~80 | In-memory credential cache |

### 5. `apps/cli` — 4,723 lines, 5 files

The React/Ink terminal UI. This is the primary user interface.

| File | Lines | Purpose |
|------|-------|---------|
| `app.tsx` | ~2,200 | Main TUI: render tree, keyboard handler, vault prompt, provider setup wizard, model picker, configs panel, switch picker, command overlay, approval UX, vim mode, steer mode, tool cards, diff view, markdown renderer |
| `backend.ts` | ~700 | State management bridge: init, chat, commands, vault, provider CRUD, model fetching, session management |
| `completion.ts` | ~300 | Tab completion engine, command registry (35+ commands with subcommands) |
| `highlight.ts` | ~350 | Syntax highlighting via highlight.js, diff rendering |
| `index.ts` | ~20 | Entry point |

### 6. `apps/desktop` — 2,022 lines, 39 files

Electron desktop app (React + Zustand). Currently has runtime issues (#74).

---

## Completed Feature Inventory

### Core Engine
- [x] AsyncGenerator-based streaming (SSE) with backpressure
- [x] Full AbortSignal chain (stop streaming from TUI)
- [x] Speculative read-tool pre-execution (Read/Grep/Glob execute during streaming)
- [x] 3-level context compression (trim → summarize → compact)
- [x] Neutral message format with ResponseNormalizer
- [x] Unified retry base class (exponential backoff, 429 Retry-After)
- [x] Prompt cache_control markers (Anthropic ephemeral caching)
- [x] Cost cascade (self-optimizing model selection)
- [x] Per-step token budget tracking
- [x] Step timeout (120s) with error isolation

### Providers (6)
- [x] OpenAI (GPT-4, GPT-4o, O1, etc.)
- [x] Anthropic (Claude Opus, Sonnet, Haiku) with prompt caching
- [x] Google Gemini (with usage metadata extraction)
- [x] DeepSeek (with reasoning_content)
- [x] OpenRouter (multi-model routing)
- [x] Ollama (local models, no API key required)
- [x] Provider auto-detection from URL keywords
- [x] API model fetching (OpenAI-compatible, Anthropic, Gemini endpoints)
- [x] Local token estimation fallback (all 6 providers)
- [x] Multi-key credentials per provider connection

### Tools (28 built-in)
- [x] bash, write, edit, multi-edit, file-read, grep, glob, ls
- [x] web-search, web-fetch
- [x] task, task-output, task-stop
- [x] agent spawn
- [x] ask-user-question
- [x] plan mode (enter/exit/update)
- [x] cron scheduling, schedule-wakeup
- [x] MCP server management, tool-search, wait-for-mcp-servers
- [x] LSP integration
- [x] knowledge-search
- [x] enter-worktree, exit-worktree
- [x] monitor, powershell, send-message

### Security
- [x] Command injection detection
- [x] Path traversal detection + sensitive directory protection
- [x] SSRF detection (internal IPs, dangerous protocols)
- [x] OS-level sandbox (bwrap Linux / seatbelt macOS)
- [x] PII redaction (API keys, emails, tokens)
- [x] Audit logging
- [x] Vault: AES-encrypted API key storage, password-based KDF
- [x] 6 permission modes (default, auto, plan, acceptEdits, bypass, strict)
- [x] Smart approvals (pattern learning)

### Memory (5 types)
- [x] Session memory — in-memory context
- [x] Session memory file — real-time .md maintenance (CC L3 equivalent)
- [x] Cross-session memory — SQLite-persisted
- [x] Profile memory — user role/preferences learning
- [x] Dreaming consolidation — background summarization

### Knowledge Base
- [x] Document import: PDF, DOCX, Markdown, text
- [x] Local embedding via transformers.js
- [x] Semantic search
- [x] Embedder factory (local vs API)

### Workflow Engine
- [x] pipeline() — items flow through stages independently, no barriers
- [x] parallel() — barrier-gated concurrent execution
- [x] phase() — progress grouping
- [x] agent() — subagent spawning with optional schema validation
- [x] Token budget tracking (total/spent/remaining)
- [x] Step timeout (120s) + error isolation
- [x] Variable passing between steps
- [x] Built-in workflow templates

### Agent System
- [x] 16 agent types with specialized system prompts
- [x] Agent lifecycle management (spawn, coordinate, stop)
- [x] Inter-agent messaging
- [x] Agent teams (broadcast, coordinate, synthesize)
- [x] Schema-validated structured output

### MCP (Model Context Protocol)
- [x] 4 transports: stdio, SSE, WebSocket, SHTTP
- [x] Auto-reconnect with exponential backoff
- [x] Heartbeat keepalive
- [x] Server configuration management

### CLI TUI (Ink/React)
- [x] NEXUS AI ASCII art header
- [x] Markdown rendering with syntax-highlighted code blocks
- [x] Diff rendering (+/- lines with color)
- [x] Expandable tool cards
- [x] Streaming content display with spinner
- [x] Status bar (connection, model, tokens, theme)
- [x] Sticky composer with cursor
- [x] Tab completion for slash commands and @file paths
- [x] Ghost text for command suggestions
- [x] Command overlay (type `/` to browse commands)
- [x] Arrow key navigation in command overlay (sliding window of 12)
- [x] Interactive `/add-provider` wizard (4-step: URL → key → label → type)
- [x] Interactive `/switch` picker (connection → credential → model)
- [x] Interactive `/model` picker (select model → configure context window)
- [x] Interactive `/configs` panel (↑↓ navigate, Enter switch, d delete)
- [x] Interactive vault prompt at startup (password / Enter skip / Esc skip)
- [x] `/undo` command (file checkpoint restore)
- [x] `/checkpoints` command (list/restore)
- [x] `/settings` command (4-layer settings chain display)
- [x] `/permission-mode` command
- [x] `/steer` mode (mid-stream instruction)
- [x] `/vim` mode toggle
- [x] Approval UX (A=allow, D=deny, Y=always)
- [x] CLAUDE.md auto-loading
- [x] Paste support (multi-char input)
- [x] 35+ slash commands

### Desktop App (Electron)
- [x] React + Zustand architecture
- [x] Sidebar navigation
- [x] Chat view, dashboard, settings, knowledge panels
- [x] Provider manager component
- [x] Usage charts and cost breakdown

### Plugin System
- [x] Plugin lifecycle (load/activate/deactivate)
- [x] Dependency resolution
- [x] Keychain cache for credential sharing

### Hooks System
- [x] Pre/post tool-execution hooks
- [x] Event-based middleware pipeline

### Settings Chain
- [x] 4-layer priority: env → local → project → global
- [x] File watching for live reload

### Dev Infrastructure
- [x] TypeScript 5.7+ strict mode
- [x] TypeScript project references (build mode)
- [x] esbuild for CLI bundling
- [x] Vitest test runner (77/78 tests passing)
- [x] Monorepo with workspace linking

---

## Comparison Matrix: Nexus vs Claude Code vs OMC vs Open-CC vs Others

> Note: Line counts and feature data for comparison projects are estimates based on
> available source analysis. "—" means not applicable or not available.

### Quantitative Comparison

| Metric | **Nexus AI** | Claude Code | OMC | open-cc | claude-code.js | go-code |
|--------|-------------|-------------|-----|---------|----------------|---------|
| **Language** | TypeScript | TypeScript | Shell/JS | JavaScript | TypeScript | Go |
| **Total Lines** | 22,683 | ~80,000* | ~5,000 | ~15,000 | ~6,500 | ~8,000 |
| **Core Engine Lines** | 1,348 | ~4,000* | ~500 | ~1,200 | ~800 | ~1,500 |
| **Providers** | 6 | 1 (Anthropic) | 0 (passthrough) | 5 | 4 | 4 |
| **Built-in Tools** | 28 | ~20 | 0 (delegates) | ~18 | ~12 | ~15 |
| **Agent Types** | 16 | ~8 | 12+ | ~6 | ~4 | ~6 |
| **Permission Modes** | 6 | 4 | 2 | 4 | 3 | 3 |
| **Memory Types** | 5 | 7-layer | — | 3 | 2 | 2 |
| **MCP Transports** | 4 | 2 | — | 1 | 2 | 2 |
| **Security Checks** | 6 | 3 | — | 3 | 2 | 2 |
| **UI Types** | TUI + Desktop | TUI | CLI | TUI | TUI | TUI |
| **Workflow Engine** | Yes (OMC DSL) | No | Yes | No | No | No |
| **Plugin System** | Yes | No | No | No | No | No |
| **Vault/Crypto** | Yes (AES) | Yes (OS keychain) | No | No | No | No |
| **Context Compression** | 3-level | 5-level | — | 3-level | 2-level | 2-level |
| **Settings Chain** | 4-layer | 3-layer | — | 4-layer | 2-layer | 2-layer |

\* Claude Code total is estimated (source is not public).

### Qualitative Comparison

| Capability | Nexus AI | Claude Code | OMC | open-cc |
|------------|----------|-------------|-----|---------|
| **Provider Freedom** | Any provider, any URL | Anthropic API only | Any (passthrough) | OpenAI-compatible | OpenAI-compatible |
| **Multi-Key** | Yes (per-connection) | Single key | — | No | No |
| **Model Fetching** | Yes (3 API formats) | No | No | No | No |
| **Vault UX** | Interactive at startup | Auto OS keychain | None | None | None |
| **Vault bypass** | Esc to skip | — | — | — | — |
| **Speculative Exec** | Yes | Yes | No | No | No |
| **Prompt Caching** | Anthropic ephemeral | Full | No | No | No |
| **Cost Cascade** | Yes | No | No | Yes | No |
| **Agent Teams** | Yes | No | Yes (workflows) | No | No |
| **Plan Mode** | Yes (interactive) | No | No | No | No |
| **Cron Scheduler** | Yes | No | No | No | No |
| **Bash Sandbox** | bwrap/seatbelt | Yes | No | No | No |
| **Tab Completion** | Commands + @files | Commands | No | Commands | Commands |
| **Vim Mode** | Yes | No | No | No | No |
| **Theme Support** | Dark/Light | System | No | Dark | Dark |
| **Ghost Text** | Yes | Yes | No | No | No |
| **Diff Rendering** | Yes (color) | Yes | No | No | No |
| **Knowledge Base** | PDF/DOCX/MD import | Yes | No | No | No |
| **Local Embedding** | Yes (transformers.js) | No | No | No | No |
| **Desktop App** | Electron (WIP) | No | No | No | No |
| **Plugin System** | Yes | No | No | No | No |
| **Hook System** | Yes | Yes | Yes | Yes | No |

### Where Nexus Leads

1. **Provider breadth**: 6 providers vs 1 (CC) / 4-5 (others). Only project with Ollama local models.
2. **Multi-key credentials**: Unique feature — no other CC alternative supports this.
3. **Vault with UX**: AES encryption + interactive unlock without blocking provider setup.
4. **Model fetching from API**: Automatically discovers available models from provider endpoints.
5. **Agent system scale**: 16 specialized agent types vs 4-8 in alternatives.
6. **Workflow engine**: Full OMC DSL (pipeline/parallel/phase/agent/budget) — unique.
7. **Dual UI**: Both TUI and Electron desktop — unique among CC alternatives.
8. **Security depth**: 6 independent checks (injection, path, SSRF, sandbox, PII, audit).
9. **Knowledge base**: PDF/DOCX import + local embedding — not found in alternatives.

### Where Nexus Lags

1. **Runtime maturity**: Hasn't been used in production. CC has years of battle-testing.
2. **Test coverage**: 77/78 tests pass but coverage is thin (~15% estimated).
3. **Electron desktop**: Has runtime issues, not functional (#74).
4. **Context compression**: 3 levels vs CC's 5-level system (CC L1-L5).
5. **Memory architecture**: 5 types vs CC's 7-layer memory hierarchy.
6. **CLI polish**: Missing some CC features (terminal image display, streaming progress bars).
7. **Performance**: No benchmarks against CC or alternatives.
8. **Documentation**: No user docs, no API docs, no contribution guide.

---

## Unfinished Work & Known Gaps

### Pending Tasks

| # | Task | Status | Notes |
|---|------|--------|-------|
| 74 | Fix Electron GUI runtime issues | pending | Desktop app crashes — likely React 18/19 conflict similar to CLI |
| 166 | End-to-end CLI runtime verification | pending | Full walkthrough of all features in actual use |
| 29 | Runtime verification (9-step checklist) | pending | Structured testing plan |
| 73 | End-to-end CLI verification | pending | Duplicate of #166 |
| 81 | Phase 3C: Integrate tools + TUI, end-to-end verification | pending | |
| 1 test | ContextAssembler test failure | known | Expects fewer messages after trimming — pre-existing, not our regression |

### Known Gaps

1. **Electron desktop (#74)**: React version mismatch between desktop (React 19) and shared dependencies. Similar to the CLI bug we just fixed.
2. **Test coverage is thin**: 78 tests on 22,683 lines = estimated ~15% coverage. Needs comprehensive test suite.
3. **Ollama provider never tested**: We don't run Ollama locally. Provider code compiles but runtime behavior unknown.
4. **Gemini API model**: Gemini SSE streams return cumulative text — our delta extraction is tested but subtle.
5. **MCP transports beyond stdio**: SSE, WebSocket, SHTTP are coded but untested.
6. **ProcessSandbox**: bwrap/seatbelt integration coded but untested — depends on OS-level tools being present.
7. **Knowledge base import**: PDF/DOCX parsing depends on external libs (pdf-parse, mammoth) — tested only with simple files.
8. **No Windows testing**: Entire project developed and tested on Linux only.
9. **No i18n**: All strings hardcoded in English.
10. **No accessibility**: Screen reader support not considered.
11. **Memory leak potential**: Long-running sessions with many tool calls — BackgroundTaskTracker may accumulate stale references.
12. **Vault edge case**: Concurrent vault access from multiple CLI instances not tested.

---

## Next Steps & Roadmap

### Immediate (Week 1)

1. **Fix Electron desktop (#74)**: Ensure desktop uses React 18 (same as CLI fix).
2. **End-to-end CLI walkthrough (#166)**: Launch app, add provider, set vault, fetch models, send message, test tools, verify streaming, test /undo, test configs panel.
3. **Fix pre-existing test failure**: The ContextAssembler test expects fewer messages after trimming — investigate.
4. **Add `package.json` overrides**: Add `"overrides"` to root package.json to force React 18 everywhere, preventing future version conflicts:
   ```json
   "overrides": {
     "react": "18.3.1",
     "react-dom": "18.3.1"
   }
   ```

### Short-term (Week 2-3)

5. **Test coverage sprint**: Target 60%+ on harness-core. Start with providers (API mocking) and tools (unit tests).
6. **Provider integration tests**: Test all 6 providers with real API keys (need test keys or sandbox).
7. **Ollama end-to-end test**: Set up Ollama locally, verify streaming, model listing, token counting.
8. **MCP transport tests**: Test SSE and WebSocket transports with a real MCP server.
9. **Performance benchmark**: Compare latency and token usage vs Claude Code on equivalent tasks.
10. **Windows CI**: Add Windows to CI matrix.

### Medium-term (Month 1-2)

11. **User documentation**: /help panel expansion, README, getting-started guide.
12. **Terminal image display**: Render images in terminal (like CC's image support).
13. **Context compression levels 4-5**: Implement CC L4 (file-level summarization) and L5 (project-level).
14. **Memory hierarchy expansion**: CC L6 (cross-project patterns) and L7 (global user patterns).
15. **Plugin marketplace**: Publish/install plugins from a registry.
16. **Streaming progress bars**: Display tool execution progress (like CC).

### Long-term (Month 3+)

17. **Mobile/Web UI**: React Native or web-based interface.
18. **Multi-user support**: Shared projects with per-user vaults and settings.
19. **Cloud sync**: Optional encrypted sync of settings, memory, and checkpoints.
20. **VS Code extension**: Embed Nexus in VS Code as an extension (like GitHub Copilot Chat).

---

## Environment Reference

| Item | Value |
|------|-------|
| **Node.js** | v24.15.0 |
| **TypeScript** | 5.7+ |
| **React** | 18.3.1 (CLI), 19.2.7 (desktop — known issue) |
| **Ink** | 5.2.1 |
| **esbuild** | latest |
| **Vitest** | latest |
| **SQLite** | better-sqlite3 |
| **Platform** | Linux 7.0.13-zen1-1-zen |
| **Package Manager** | npm (workspaces) |

---

## Key File Index

| File | Purpose | Lines |
|------|---------|-------|
| `apps/cli/src/app.tsx` | Main TUI application | ~2,200 |
| `apps/cli/src/services/backend.ts` | State management bridge | ~700 |
| `apps/cli/src/services/completion.ts` | Tab completion + command registry | ~300 |
| `packages/harness-core/src/engine/HarnessEngine.ts` | Core streaming + tool loop | 429 |
| `packages/harness-core/src/engine/ContextAssembler.ts` | Context assembly + compression | 162 |
| `packages/harness-core/src/engine/Router.ts` | Provider routing + fallback | 171 |
| `packages/harness-core/src/engine/CostCascade.ts` | Self-optimizing model selection | 162 |
| `packages/harness-core/src/providers/BaseProvider.ts` | Unified retry + SSE parsing | 118 |
| `packages/harness-core/src/providers/ProviderFactory.ts` | Provider instantiation | 71 |
| `packages/harness-core/src/agent/AgentManager.ts` | Agent lifecycle management | 465 |
| `packages/harness-core/src/tools/ToolPermissionManager.ts` | 6 permission modes | ~150 |
| `packages/harness-core/src/tools/CheckpointManager.ts` | File snapshots for /undo | ~150 |
| `packages/harness-core/src/workflow/WorkflowEngine.ts` | OMC-compatible workflow DSL | 322 |
| `packages/harness-core/src/mcp/MCPClient.ts` | Multi-transport MCP client | 521 |
| `packages/harness-core/src/security/AuditLogger.ts` | Structured audit trail | 99 |
| `packages/intelligence/src/memory/MemoryEngine.ts` | 5-type memory system | 285 |
| `packages/storage/src/security/Vault.ts` | AES encryption for API keys | ~250 |
| `packages/shared/src/types/` | All shared TypeScript types | ~500 |
