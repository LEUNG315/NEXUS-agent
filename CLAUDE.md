# Nexus v1 — Claude Code 项目指令

## 构建与运行

```bash
# 依赖安装
npm install

# 编译（按依赖顺序）
npx tsc -p packages/shared/tsconfig.json
npx tsc -p packages/core/tsconfig.json
npx tsc -p apps/cli/tsconfig.json

# 运行
./apps/cli/bin/nexus                          # 交互模式
nexus -p "问题" --mode deep --max-turns 10     # 单次模式
NEXUS_NON_INTERACTIVE=1 nexus -p "..."         # CI/非交互

# 测试
npx vitest run --root .                        # 1120 单元测试
bash .research/test-runner/runner.sh --layer C # 回归测试 (A/B/C/D/E)
```

## 架构

```
apps/cli/        Ink React TUI — 主入口
apps/desktop/    Electron 桌面端
packages/core/   引擎 · 工具 · Agent · Evolution · Provider · 安全
packages/shared/ 共享类型 · IPC · 常量
packages/sandbox/ Docker · Git · CircuitBreaker · HITL
packages/rag/     KnowledgeBus · 4层记忆
packages/memory/  Embedding · Vector Store
packages/storage/ SQLite · Vault · 仓库
```

## 核心引擎 — HarnessEngine

位于 `packages/core/src/engine/HarnessEngine.ts` (820行)。每轮执行循环:
assemble context → select provider → get API key → select model → rate limit check → stream LLM → collect tool calls → execute tools (reads parallel, writes serial) → inject warnings → build continuation → recurse

12 个运行时防护模块: ContextCompressor / messageSnapshotIndex / roundCallHistory / roundToolNames / all-failed guard / partial-failure reminder / no-op fingerprint / velocity stall / adaptiveMaxRounds / roundLatencies / context overflow halving / Retry-After parsing

## 工具系统

注册: `packages/core/src/tools/ToolRegistry.ts`
22 个内置工具: file-read / write / edit / multi-edit / grep / glob / ls / web-fetch / web-search / bash / agent / task / knowledge-search / todo-write / plan-mode / notebook-edit / mcp-call 等

工具别名在 `apps/cli/src/services/backend.ts` 中配置，模型名/参数名兼容 DeepSeek (filePath, file_path, web_fetch 等)。

## Provider 层

6 个 provider: Anthropic / OpenAI / DeepSeek / Gemini / Ollama / OpenRouter
定价获取: 优先 provider 自身 /models 端点，无 pricing 时从 OpenRouter 公开 API 拉取
DeepSeek 专有: `repairToolRolePairing()` 修复 tool role 消息配对

## Agent Federation

29 种 agent 类型，位于 `packages/core/src/agent/`。
AgentDispatcher (DAG 调度) / ParallelAgentCluster / ExpertPanel (三角色并行评审+投票) / TheoryAgent / RetrospectiveAgent

## Evolution 闭环 (4个)

`packages/core/src/evolution/`
CodeLoop → ExperimentLoop → KnowledgeLoop → EvolutionLoop
数据流: ExperienceCollector → LessonGenerator → PolicyUpdater → active_policy.json

## Mode 系统

4 档: off(只读) / quick(轻量) / deep(深度) / research(研究)
各模式独立: 工具白名单 · 模型绑定 · 权限模式 · 阶段流水线
实现: `packages/core/src/engine/ModeSystem.ts`

## 重要约定

1. **消息注入顺序**: 引擎注入必须在 assistant 消息之前，不能在 tool 消息之后。DeepSeek 要求 `role:'tool'` 紧跟在包含 `tool_calls` 的 assistant 消息后面。

2. **connections 数组不可原地变异**: `Backend.connections` 每次 push/splice 后必须 `this.connections = [...this.connections]`，否则 React/Ink 不触发重渲染。

3. **后台耗时操作需非阻塞**: OpenRouter 定价拉取用 `.catch(()=>{})` fire-and-forget，不要 `await`。

4. **工具参数别名在 handler 层处理**: `args.path ?? args.file_path ?? args.filePath ?? ''` — 不在 schema definition 中声明，只在 handler 中兼容。

5. **Node.js v24 Undici fetch() 不接受 http.Agent dispatcher**: 不要往 fetch() 传自定义 dispatcher。

## 配置存储

- `.nexus/config/connections.json` — provider 连接
- `.nexus/config/active.json` — 当前 active provider
- `.nexus/config/vault.enc` — 加密 API key
- `.nexus/data/portable-ai.db` — SQLite (会话/消息/凭证)
- `~/.nexus/config.json` — 用户级配置

## 已知注意事项

- DeepSeek 对 tool role 校验严格，部分失败提醒注入后仍可能间歇性 400，`repairToolRolePairing()` 兜底
- 系统提示词 40KB，首轮 input token ~9K，后续可精简
- B/A 层测试通过率受模型能力影响，非代码 bug
- DeepSeek 官方 /models 端点不返回定价，依赖 OpenRouter 第三方查询
