# Nexus v1 — Developer Manual

> 版本: 1.0.0 | 日期: 2026-07-03 | 定位: 终端原生 AI 编程助手，多 Agent 协同 + 知识进化

---

## 1. 架构总览

```
┌─────────────────────────────────────────────────────────┐
│                    apps/cli (Ink React TUI)              │
│  22 commands · sessions · modes · agents · stream UI    │
├─────────────────────────────────────────────────────────┤
│                 apps/desktop (Electron)                  │
│  Chat · Dashboard · TriplePanel · IDE Integration       │
├─────────────────────────────────────────────────────────┤
│              packages/core — HarnessEngine               │
│  ┌──────────┬──────────┬──────────┬──────────────────┐  │
│  │ Engine   │ Tools    │ Agents   │ Evolution        │  │
│  │ Stream   │ 22 built │ 29 types │ 4 closed-loops   │  │
│  │ Retry    │ Registry │ Dispatch │ Experience→Policy│  │
│  │ Fallback │ Aliases  │ Expert   │ Code/Experiment/ │  │
│  │ Compress │ Filtered │ Panel    │ Knowledge/Evol   │  │
│  └──────────┴──────────┴──────────┴──────────────────┘  │
├─────────────────────────────────────────────────────────┤
│  packages/shared     types · IPC · constants             │
│  packages/sandbox    Docker · Git · CircuitBreaker       │
│  packages/rag        KnowledgeBus · 4-tier Memory        │
│  packages/memory     Embedding · Vector Store            │
│  packages/storage    SQLite · Vault · Repositories       │
└─────────────────────────────────────────────────────────┘
```

**5 packages, 2 apps, 1 engine loop.**

---

## 2. 核心引擎 — HarnessEngine

文件: `packages/core/src/engine/HarnessEngine.ts` (41KB, ~820 行)

### 2.1 执行循环

每轮（round）执行以下步骤:

```
assemble context → select provider → get API key → select model
  → rate limit check → stream LLM → collect tool calls
  → execute tools (reads parallel, writes serial)
  → partition + dedup results → inject warnings
  → build continuation request → recurse (next round)
  → yield done (no tools) or error
```

关键常量:
- `MAX_TOOL_ROUNDS_DEFAULT = 10` — 每请求最大工具轮次
- `DEFAULT_OUTPUT_BUDGET = 8192` — 默认输出 token 上限
- `MAX_OUTPUT_BUDGET = 65536` — 输出 token 硬上限

### 2.2 工具执行分区算法

```typescript
// reads: Promise.all 并行执行（grep, glob, ls, file-read, web-fetch, web-search）
// writes: 串行依序执行（write, edit, multi-edit, bash, notebook-edit）
// 同轮内 reads 全部完成后才开始 writes
```

关键影响: 如果你在同一轮调用 3 个只读工具 + 2 个写入工具，3 个读取同时发出，2 个写入按顺序执行。这是为了一致性。

### 2.3 12 个运行时防护模块

每个模块在引擎中的触发时刻和位置:

| 模块 | 触发时机 | 位置 |
|------|---------|------|
| messageSnapshotIndex | 每轮开始 | `processStreamInternal` 入口 |
| ContextCompressor (3层) | continuationRequest 构建后，token > 80% 预算 | `processStreamInternal` tool 段 |
| roundCallHistory (重复调用检测) | 工具执行后 | `processStreamInternal` tool 段 |
| roundToolNames (A-B-A-B 交替检测) | 工具执行后 | `processStreamInternal` tool 段 |
| all-failed guard | 工具全部失败 + 上轮已是 all-failed | `processStreamInternal` tool 段 |
| partial-failure reminder | 工具部分失败 | `processStreamInternal` tool 段 |
| no-op fingerprint | 工具输出与上轮完全相同 | `processStreamInternal` tool 段 |
| velocity stall | 连续 3+ 轮无文件变更 | `processStreamInternal` tool 段 |
| adaptiveMaxRounds | stall/no-op 时缩减为 round+2 | `processStreamInternal` tool 段 |
| roundLatencies | 每轮 LLM 耗时，每 3 轮 emit | `processStreamInternal` tool 段 |
| Context overflow halving | 错误消息匹配 context overflow 模式 | error handler |
| Retry-After 解析 | 错误消息匹配 Retry-After header | error handler |
| finishReason 检测 | done 事件 finishReason=length/max_tokens | `processStreamInternal` done 段 |
| ProviderErrorClassifier | 流错误分类（AUTH/BILLING/RATE/...） | 通过 HarnessError 间接使用 |

### 2.4 消息注入顺序

DeepSeek 兼容的消息构建顺序（根因修复）:

```
continuationRequest.messages = [
  ...enrichedRequest.messages,    // 基础消息历史
  ...postDoneMessages,            // 输出耗尽警告
  ...preAssistantMessages,        // 死循环/velocitiy stall/失败提醒
  assistantMsg,                   // assistant(tool_calls)
  ...toolMessages,                // tool(results)
]
```

**关键约束**: 所有注入的 user 角色消息必须在 assistant 消息之前。DeepSeek 要求 tool 消息紧跟在包含 tool_calls 的 assistant 消息之后。

---

## 3. Mode System — 四档模式

文件: `packages/core/src/engine/ModeSystem.ts`

### 3.1 模式矩阵

| 模式 | 工具白名单 | 模型绑定 | 权限模式 | 用途 |
|------|-----------|---------|---------|------|
| `off` | 只读 (Read/Grep/Glob/LS/web-fetch/web-search) | fast tier | acceptEdits | 代码阅读/调研 |
| `quick` | 读写 (只读+Write/Edit/Bash等) | balanced tier | acceptEdits | 快速修改 |
| `deep` | 读写 (同 quick) | capable tier | acceptEdits | 复杂编程 |
| `research` | 全部工具 | capable tier | auto | 实验/分析 |

### 3.2 触发方式

```bash
nexus --mode off     # 只读模式
nexus --mode quick   # 快速模式（默认）
nexus --mode deep    # 深度模式
nexus --mode research # 研究模式

# 会话内切换
/mode off
/mode deep
```

### 3.3 Stage Pipeline（仅 research 模式）

```
explore → plan → prototype → expand → verify → polish → deliver
```

每个 stage 可以独立启用传感器联动（实验记录、数值看门狗等）。通过 `/stage next` 推进。

---

## 4. Tool System

### 4.1 工具注册

文件: `packages/core/src/tools/ToolRegistry.ts`

每个工具实现 `ToolManifest` 接口:

```typescript
interface ToolManifest {
  definition: ToolDefinition;   // name, description, parameters, timeout, requiresConfirmation
  permission: ToolPermission;   // 'allow' | 'deny' | 'ask-user'
  handler: (args) => Promise<ToolResult>;
}
```

### 4.2 22 个内置工具

| 类别 | 工具名 | 只读 | 说明 |
|------|--------|:--:|------|
| 文件 | `file-read` | ✅ | 读取文件，接受 `path`/`file_path`/`filePath` |
| 文件 | `write` | | 创建/覆盖文件 |
| 文件 | `edit` | | 精确字符串替换 |
| 文件 | `multi-edit` | | 单次多文件编辑 |
| 搜索 | `grep` | ✅ | 正则搜索 |
| 搜索 | `glob` | ✅ | 文件名模式匹配 |
| 搜索 | `ls` | ✅ | 目录列表 |
| 网络 | `web-fetch` | ✅ | 获取 URL 内容 |
| 网络 | `web-search` | ✅ | 搜索引擎 |
| 执行 | `bash` | | Shell 命令 |
| Agent | `agent` | | 派生子 Agent |
| Agent | `task` | | 任务跟踪 |
| 知识 | `knowledge-search` | ✅ | 本地知识检索 |
| 协作 | `todo-write` | | 待办列表 |
| 协作 | `plan-mode` | | 计划模式 |
| 其他 | `notebook-edit` | | Jupyter 编辑 |
| 其他 | `mcp-call` | | MCP 工具调用 |

### 4.3 工具别名

通过 `ToolRegistry.addAlias()` 注册，在 `backend.ts` 中配置:

```typescript
// OpenAI/Claude 兼容
toolRegistry.addAlias('Read', 'file-read');
toolRegistry.addAlias('Write', 'write');
toolRegistry.addAlias('Edit', 'edit');
toolRegistry.addAlias('Bash', 'bash');
toolRegistry.addAlias('Grep', 'grep');

// DeepSeek 兼容
toolRegistry.addAlias('read-file', 'file-read');
toolRegistry.addAlias('web_fetch', 'web-fetch');
toolRegistry.addAlias('web_search', 'web-search');
```

### 4.4 工具分层缓存

工具定义按频率分两层传递给 LLM:
- **highFreq**: 文件读写、搜索、bash — 每次请求完整定义
- **lowFreq**: 知识搜索、agent、notebook — 精简定义或按需展开

这减少了前缀 token 消耗，提高 cache 命中率。

---

## 5. Provider Layer

### 5.1 支持的 Provider

| Provider | 特性 |
|----------|------|
| Anthropic | Claude 全家桶，cache 感知 |
| OpenAI | GPT/o-series，streaming |
| DeepSeek | 消息修复层，tool role validation |
| Google Gemini | Gemini 2.x |
| Ollama | 本地模型 |
| OpenRouter | 多模型路由 |

### 5.2 共享连接池

文件: `packages/core/src/providers/SharedAgent.ts`

所有 6 个 provider 使用同一个 `https.Agent` 实例:

```typescript
new Agent({
  keepAlive: true,
  keepAliveMsecs: 30_000,  // 30s 保活
  maxSockets: 50,
  maxFreeSockets: 10,
  timeout: 120_000,
})
```

TLS 连接跨请求复用，减少 30-50% 延迟。

### 5.3 DeepSeek 消息修复

文件: `packages/core/src/providers/DeepSeekProvider.ts` `repairToolRolePairing()`

DeepSeek 要求每个 `role: 'tool'` 消息前有一个包含匹配 `tool_call_id` 的 `assistant` 消息。引擎注入的 user 消息可能破坏此配对。修复方法: API 调用前扫描全部消息，将 orphaned tool 消息转为 `role: 'user'`。

---

## 6. Agent Federation

文件: `packages/core/src/agent/`

### 6.1 29 种 Agent 类型

分组:
- **Read-only**: analyst, architect, explore, code-reviewer, security-reviewer, verifier, tracer 等
- **Write-capable**: executor, debugger, writer, designer, test-engineer 等
- **Coordination**: planner, Plan, general-purpose
- **Research**: scientist, document-specialist, git-master 等

### 6.2 AgentDispatcher — DAG 调度

```
任务 → 拆解 DAG 节点 → 检测可并行节点 → 并行 spawn → 汇聚结果
```

支持 dependsOn 依赖链，自动串行化有依赖的子任务。

### 6.3 ExpertPanel — 三角色并行评审

```
问题 → algorithm-theory Agent ─┐
     → code-engineering Agent ─┼→ 投票 → 仲裁
     → boundary-safety Agent ──┘
```

多数票通过，平局由 arbitrator 裁决。

### 6.4 RetrospectiveAgent — 任务复盘

```
任务完成 → 错误模式识别 → 工具失败诊断 → 4元组输出:
  { condition, action, result, lesson }
```

---

## 7. Evolution — 知识进化闭环

文件: `packages/core/src/evolution/`

### 7.1 四大闭环

```
CodeLoop:       编码 → 编译 → 测试 → 自动修复 → commit → 记录经验
ExperimentLoop: 参数 Cartesian 积 → 命令模板 → 沙盒执行 → 校验 → 存储
KnowledgeLoop:  任务完成 → 复盘 → 经验 → 每10次蒸馏 → 教训
EvolutionLoop:  Lesson(≥70% 置信) → 自动确认 → Policy → Planner 注入
```

### 7.2 经验生命周期

```
ExperienceCollector.record()
  → .nexus/experience/{id}.json
  → LessonGenerator.distill()  // Tag 聚类 + 因果规则提取
  → PolicyUpdater.updateFrom() // confirmed lessons → active_policy.json
  → policy.getPolicyInjection(tags) // 下次任务 tag 匹配时注入 Planner
```

### 7.3 ToolGeneration — 工具自举

检测连续 ≥5 次相同的 tool call 模式 → 生成 bash/python 脚本 → 沙盒验证 → 注册为 Tool。

---

## 8. Sandbox Layer

文件: `packages/sandbox/src/`

### 8.1 组件

| 组件 | 功能 |
|------|------|
| DockerRuntime | 容器生命周期（network=none, cpus=2, mem=512m, pids-limit=100） |
| GitTimeMachine | 写操作前 `git add+commit` 快照，失败时 `git reset --hard` 回滚 |
| SandboxRunner | Docker+Git 联合安全执行 |
| TestRunner | 5 框架测试解析 (Jest/Vitest/Pytest/Go/Cargo) |
| NumericalWatchdog | NaN/Inf、边界条件、物理约束校验 |
| CircuitBreaker | CLOSED→OPEN→HALF_OPEN 状态机，3 次失败熔断 |
| HITLGateway | 16 条危险命令拦截 + 敏感文件保护 |

### 8.2 优雅降级

所有组件在 Docker 不可用时返回安全降级结果，不抛异常。`checkAvailable()` 先检查 Docker daemon 连通性。

---

## 9. RAG + Memory

### 9.1 KnowledgeBus — 统一知识入口

文件: `packages/rag/src/KnowledgeBus.ts`

```
ingest(entry)  →  write-ahead log → 索引
query(filter)  →  BM25 + Dense Vector 双路并行 → 加权融合 → Top-K
evict(id)      →  移除过期条目
consolidate()  →  跨 session 去重合并
```

### 9.2 四层记忆

| 层 | 存储位置 | TTL | 内容 |
|----|---------|:--:|------|
| L1 Working | `.nexus/session-memory/` | session | 当前会话热缓存 |
| L2 Project | `.nexus/knowledge/` | 永久 | AST 索引、构建日志 |
| L3 Experience | `.nexus/experience/` | 90d 衰减 | 条件→行动→结果→教训 |
| L4 Scientific | `~/.nexus/knowledge/` | 永久 | 公式、文献、引用拓扑 |

### 9.3 CLI Memory Dashboard

```bash
/memory dashboard
```

ANSI 表格显示 L1-L4 条目数、存储大小、路径。

---

## 10. Commands — 22 个斜杠命令

| 命令 | 说明 |
|------|------|
| `/init` | 生成项目上下文文件 |
| `/compact` | 手动压缩上下文 |
| `/clear` | 清空对话 |
| `/config` | 配置面板 |
| `/model` | 交互式模型选择 |
| `/permissions` | 权限管理 |
| `/rename` | 重命名会话 |
| `/diff` | 查看文件变更 |
| `/btw` | 旁问（不持久化） |
| `/background` | 后台任务 |
| `/mode` | 切换模式 |
| `/stage` | 推进 research stage |
| `/agents` | Agent 管理面板 |
| `/evolution` | 进化仪表盘 |
| `/metrics` | Prometheus 指标 |
| `/health` | 健康检查 |
| `/memory` | 记忆管理（15 个子命令 + dashboard） |
| `/tools` | 工具列表 |
| `/sessions` | 会话管理 |
| `/rules` | 规则管理 |
| `/todo` | 待办事项 |
| `/exit` | 退出 |

---

## 11. Testing — 5 层回归矩阵

### 11.1 层次结构

| 层 | 题数 | 说明 |
|----|:---:|------|
| A | 10 | 基础工具调用（Read/Grep/Bash/Write） |
| B | 10 | 中等编程任务（Express/React/Hooks） |
| C | 10 | 工具组合研究（行业简报/系统对比） |
| D | 8 | 科学计算工作流 |
| E | 5 | 多轮端到端（Agent/Evolution/Sandbox 全链路） |

### 11.2 运行方式

```bash
# 单层
bash .research/test-runner/runner.sh --layer C

# 全部
bash .research/test-runner/runner.sh --all-layers

# 全新会话
bash .research/test-runner/runner.sh --layer B --fresh-sessions
```

### 11.3 单元测试

```bash
npx vitest run --root .          # 全部 1120 个单元测试
npx vitest run --root . <file>   # 单个测试文件
```

---

## 12. Build & Run

### 12.1 编译

```bash
npx tsc -p packages/shared/tsconfig.json   # 共享类型（必须最先）
npx tsc -p packages/core/tsconfig.json     # 核心引擎
npx tsc -p apps/cli/tsconfig.json          # CLI
```

### 12.2 运行

```bash
# 交互模式
nexus

# 单次模式
nexus -p "你的问题" --mode deep --max-turns 10

# 非交互（CI/CD）
NEXUS_NON_INTERACTIVE=1 nexus -p "..."

# 指定 workspace
NEXUS_WORKSPACE=/path/to/project nexus
```

### 12.3 环境变量

| 变量 | 说明 |
|------|------|
| `NEXUS_WORKSPACE` | 工作根目录 |
| `NEXUS_NON_INTERACTIVE` | 非交互模式（1=启用） |
| `NEXUS_MODE` | 默认模式（off/quick/deep/research） |
| `DEEPSEEK_API_KEY` | DeepSeek API 密钥 |
| `ANTHROPIC_API_KEY` | Anthropic API 密钥 |
| `OPENAI_API_KEY` | OpenAI API 密钥 |

---

## 13. 关键设计决策

### 13.1 为什么消息注入在 assistant 之前

DeepSeek 的 tool role validation 比 OpenAI 更严格。把引擎注入放在 assistant 之前保证了消息配对正确性，同时对所有 provider 兼容。

### 13.2 为什么读取工具并行而写入工具串行

- 读取无副作用 — 并行不破坏一致性，且减少 wall-clock 耗时
- 写入有副作用（文件修改、命令执行）— 串行保证前一个写入的结果对后一个可见

### 13.3 为什么使用 ToolResult 去重

同一轮中多个工具可能返回完全相同的输出。如果不合并，LLM 会看到 N 份副本，浪费上下文窗口。去重使用 `toolCallId 前缀 + 内容指纹` 作为 key，不同 tool call 的相同输出不会被合并。

### 13.4 为什么使用分层工具缓存

每个工具定义的 JSON schema 约 200-500 tokens。22 个工具全部展开约 8000+ tokens。分为高频/低频两层后，前缀 token 减少约 40%，显著提高 Anthropic prompt cache 命中率。

### 13.5 为什么 all-failed 需要两次确认

第一次全部失败可能是瞬时问题（网络抖动、临时权限）。给模型一次重试机会，第二次仍全失败才强杀。CONFIRMATION_REQUIRED 和 PERMISSION_DENIED 不计入 all-failed 计数。

---

## 14. 目录速查

```
packages/core/src/
├── engine/          HarnessEngine, ContextAssembler, ModeSystem, Router
├── tools/           ToolRegistry, ToolExecutor, 22 built-in tools
├── agent/           AgentDispatcher, ExpertPanel, TheoryAgent, AgentTeam
├── evolution/       CodeLoop, ExperimentLoop, KnowledgeLoop, EvolutionLoop
├── providers/       Anthropic, OpenAI, DeepSeek, Gemini, Ollama, OpenRouter
├── policy/          MetricsServer, DriftDetector, FallbackManager
├── security/        AuditLogger, PathCheck, Vault
└── hooks/           HookManager, HookTypes

packages/sandbox/src/
├── DockerRuntime, GitTimeMachine, SandboxRunner
├── CircuitBreaker, HITLGateway
└── sensors/         TestRunner, NumericalWatchdog

packages/rag/src/
├── KnowledgeBus, ASTParser, FormulaAtomizer
├── WorkingMemory, ProjectMemory, ExperienceMemory, ScientificKnowledge
└── KnowledgeIndexer

apps/cli/src/
├── app.tsx          主 TUI 应用（~1900 行）
├── services/        backend.ts, completion.ts, ansi.ts
└── non-interactive.ts 无头模式

apps/desktop/src/
├── main/            Electron 主进程, IDE 集成
└── renderer/        Dashboard, TriplePanel, Chat
```
