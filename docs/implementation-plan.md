# Nexus 全量架构实现计划 — 最小可执行单元流

> 基于 `docs/architecture-plan.md` 的全部内容拆解为最小实现单元
> 创建日期: 2026-07-03 · 最后更新: 2026-07-03
> 预计单元总数: ~86
> 当前进度: **23/86 (27%)** — 详见 [`completion-report.md`](./completion-report.md)

---

## Context

当前 Nexus 已实现 198/249 最小功能单元（vs CC 的 176），核心系统（引擎、工具、安全、hook）质量持平。需补齐剩余 51 个功能差距 + 实现完整规划案中的五层架构（Sandbox/Evolution/Agent Federation/Memory Tiers/RAG Engine）。

---

## 重构原则与设计优先级

### 核心认知：RAG + 内置知识库是系统中枢神经

当前 AI coding agent 赛道竞争的本质差异不在于工具数量或命令系统——这些终将被拉平。**RAG（检索增强生成）+ 内置知识库才是系统的长期护城河和差异化核心。** 原因：

1. **模型智商上限已被锁定**：所有产品调用同一批模型（Claude/GPT/DeepSeek），单靠 prompt engineering 的边际效益递减。模型能"推理"的质量直接取决于它拿到的上下文质量——RAG 决定了喂给模型什么信息。
2. **领域知识不可替代**：通用模型永远无法内化特定代码库的架构拓扑、特定科研领域的公式边界条件、特定项目的历史经验教训。这些只能靠 RAG 系统在运行时动态注入。
3. **知识复用是效率的根本**：L1(Woking)→L2(Project)→L3(Experience)→L4(Scientific) 四层记忆递进，是将每次任务执行成本从 O(N) 降到 O(log N) 甚至 O(1) 的关键。没有知识积累的系统每次都是从零开始。
4. **RAG 质量决定了 Agent 自主性的上限**：当 Agent 能准确检索到"上次类似问题是怎么解决的"、"修改这个函数会影响哪些下游调用者"、"这个物理参数在 14K 低温下的有效范围是多少"，它就不需要人类频繁介入纠偏。RAG 越好，HITL 越少。

**因此计划中 RAG 和 Memory 相关 Phase 不再放在后期——它们是 Phase 2 的基础设施，必须在核心引擎稳定后立即构建。**

### 重构策略：宁可重写，不可将就

本计划遵循以下工程原则：

- **当现有代码架构阻碍新功能时，直接重构，不做无意义的增量修补。** 在已有脆弱的抽象上叠加新功能只会加速系统腐烂。
- **三个判断标准：**
  1. 一个模块若需要 >30% 的代码量变更来实现新需求 → 重写
  2. 接口设计不合理导致调用链扭曲（如多层级穿透访问内部状态）→ 重写接口层
  3. 测试覆盖率不足且难以补充（逻辑与 IO 耦合严重）→ 重写为可测试的纯净函数
- **典型案例**：当前 `GlobalMemory.ts`/`OrganizedMemoryStore.ts`/`KnowledgeDistiller.ts` 是独立演进的功能孤岛，彼此之间缺乏统一的数据模型和查询接口。RAG 重构时会建立统一的 `KnowledgeBus` 作为所有记忆/知识/经验存储的唯一读写入口——旧模块直接废弃，不保留向后兼容。
- **重构节奏**：每个 Phase 内部的重构必须在进入下一 Phase 前通过 A 层全量回归。重构粒度限于当前 Phase 涉及模块，不蔓延。

---

## Phase 0: 测试修复 (4 units)

**目标**: 全部 A-E 层 43 题通过

| # | ID | 问题 | 修改文件 | 方案 |
|---|----|------|---------|------|
| 0.1 | A3 | grep regex `import\s+.*\s+from\s+['\"]` 太复杂失败 | `SystemPrompt.ts` | 加 grep 使用提示：避免复杂正则，用简单字符串匹配 |
| 0.2 | B2 | ItemList.tsx 编辑 maxTurns 不足 | `c-layer.jsonl` | maxTurns 从 12 提升到 18 |
| 0.3 | B5 | useLocalStorage Hook bash 运行报错 | `SystemPrompt.ts` | 加 bash 后置验证提示 |
| 0.4 | E4 | 多轮中文 permission 确认卡住 | `ToolPermissionManager.ts` | 连续中文上下文降低确认阈值 |

**验证**: `./runner.sh --all-layers` 全绿

---

## Phase 1: HarnessEngine P0 — 稳定性与效率 (4 units)

| # | 条目 | 修改文件 | 描述 |
|---|------|---------|------|
| 1.1 | **并行只读工具执行** | `ToolExecutor.ts` | 同轮的所有只读工具（grep/glob/ls/file-read/web-fetch/web-search）通过 Promise.all 并行执行。写工具（write/edit/multi-edit/bash）保持串行。新增 `partitionTools()` 将工具调用按读/写分组，并行执行读组后串行执行写组 |
| 1.2 | **上下文溢出自适应** | `HarnessEngine.ts` | 在 `processStreamInternal` 的 catch 中检测 error message 包含 "prompt too long"/"context length"/"maximum context" → 将 maxTokens 减半 → 自动重试一次 |
| 1.3 | **Retry-After 头解析** | `HarnessEngine.ts` | 在 provider 返回 429 或 503 时解析 HTTP response headers 中的 Retry-After（支持秒数和 HTTP-date），精确等待后再重试，替代当前固定 delay |
| 1.4 | **重复调用死循环检测** | `HarnessEngine.ts` | 维护 `roundHistory: Map<string, number>`，key = `${toolName}::${JSON.stringify(args)}`。同一 key 连续出现 ≥3 轮 → 注入系统警告消息提示模型换策略。不强制 kill，留给模型自救 |

**验证**: A 层全通过

---

## Phase 2: RAG + Knowledge Bus — 统一知识中枢（8 units）🔴 最高优先级基础设施

**这是整个架构的中枢神经。** 当前 `GlobalMemory`、`OrganizedMemoryStore`、`KnowledgeDistiller`、`knowledge-search` 是独立演进的功能孤岛，各自为政。Phase 2 建立统一的 `KnowledgeBus` 作为所有记忆/知识/经验存储的唯一读写入口——**旧模块直接废弃，clean-sheet 重写。**

### 2.1 统一数据模型 `KnowledgeSchema`

建立跨 L1-L4 的统一知识条目 schema：

```typescript
interface KnowledgeEntry {
  id: string;
  tier: 'L1' | 'L2' | 'L3' | 'L4';
  type: 'memory' | 'experience' | 'lesson' | 'formula' | 'code_graph' | 'policy';
  // 结构化检索字段
  conditions: Record<string, unknown>;   // e.g. { language: 'ts', temp: '14K' }
  actions: string[];                      // e.g. ['edit', 'bash:tsc']
  outcome: 'success' | 'failure' | 'partial';
  // 内容
  content: string;                        // 人类可读摘要
  sourceRef: string;                      // 来源追溯（session/file/url）
  embedding: Float32Array | null;         // dense vector
  // 元数据
  createdAt: number;
  lastHitAt: number;
  hitCount: number;
  ttl: number | null;                     // null = permanent
  tags: string[];
}
```

### 2.2 KnowledgeBus 核心

| # | 条目 | 新建文件 | 描述 |
|---|------|---------|------|
| 2.1 | **KnowledgeBus 统一读写入口** | `packages/rag/src/KnowledgeBus.ts` | 所有知识写入（L1-L4）必须经过此总线。提供 `ingest(entry)`, `query(filter, topK)`, `evict(id)`, `consolidate()` 四个核心 API。内部采用 write-ahead-log 保证持久化。废弃旧的 GlobalMemory / OrganizedMemoryStore 的多头写入 |
| 2.2 | **Hybrid Retriever 混合检索引擎** | `packages/rag/src/HybridRetriever.ts` | BM25 关键词 + Dense Vector (all-MiniLM-L6-v2 via ONNX Runtime 本地推理) 双路并行检索 → 加权融合 → Top-K 返回。完全不依赖外部 embedding API，零成本、离线可用 |
| 2.3 | **Reranker 重排序** | `packages/rag/src/Reranker.ts` | 基于 cross-encoder 对 Top-K 候选精排。轻量模型本地运行，不增加延迟 |
| 2.4 | **Knowledge Indexer 自动索引** | `packages/rag/src/KnowledgeIndexer.ts` | 监听 HarnessEngine 事件流（tool 执行、bash 结果、文件变更）→ 自动结构化提取 → 写入 KnowledgeBus。Agent 无需手动调用 `/knowledge import` |

### 2.3 代码智能检索

| # | 条目 | 新建文件 | 描述 |
|---|------|---------|------|
| 2.5 | **AST Dependency Graph** | `packages/rag/src/ASTParser.ts` | 基于 tree-sitter 解析 TypeScript/JavaScript/Python → 提取函数签名、调用关系（call graph）、import/export 依赖拓扑。存入 L2 Project Memory。查询某函数时自动捞取所有上游调用者和下游依赖 |
| 2.6 | **Code Change Impact Analyzer** | `packages/rag/src/ImpactAnalyzer.ts` | Edit/MultiEdit 工具执行前，Harness 调用此分析器：输入修改文件+行号 → 返回受影响的函数列表 + 建议同时修改的文件。结果作为系统消息注入当前轮次 |

### 2.4 科学/公式检索

| # | 条目 | 新建文件 | 描述 |
|---|------|---------|------|
| 2.7 | **Formula Atomizer** | `packages/rag/src/FormulaAtomizer.ts` | 解析 Markdown/LaTeX 文档中的 `$$...$$` + `\begin{...}` 公式块 → 每个公式作为不可分割的 "Formula Atom" → 自动绑定上下文元数据（温度范围、误差限制、适用条件）→ 存入 L4 Scientific Knowledge |
| 2.8 | **Knowledge Search Tool 重构** | `tools/builtin/knowledge-search.ts` | 基于 KnowledgeBus 完全重写。输入自然语言查询 → 内部走 HybridRetriever → 返回格式化上下文块：相关代码依赖 + 公式 + 历史经验 + 策略建议。输出带来源引用 |

### 验证
- 新建 `rag-knowledgebus.test.ts`：模拟 100 条知识写入 → 不同查询方式检索 → 验证 Top-5 召回率 ≥ 80%
- A 层回归：knowledge-search 工具可用
- 旧模块清理：确认 GlobalMemory/OrganizedMemoryStore/KnowledgeDistiller 不再被引用

---

## Phase 3: Memory Tier Upgrade — 四层记忆固化 (5 units)

Phase 3 依赖 Phase 2 的 KnowledgeBus。不再修改旧模块，**基于 KnowledgeBus 从零建立四层记忆的读写策略。**

| # | 条目 | 新建文件 | 描述 |
|---|------|---------|------|
| 3.1 | **L1 Working Memory** | `packages/rag/src/WorkingMemory.ts` | 基于 KnowledgeBus 的短期热缓存。自动维护当前 session 内最近 N 轮的关键决策、待办项、文件变更列表。HarnessEngine 每轮结束自动 push，新轮开始自动 query 注入 system message。TTL = 当前 session，进程退出即清 |
| 3.2 | **L2 Project Memory** | `packages/rag/src/ProjectMemory.ts` | 项目级持久化。存储：DAG 状态树、历史测试快照、文件架构拓扑（AST 索引）、编译/构建日志。`checkout(sessionId)` 可回溯任意历史状态。数据存于 `.nexus/project-memory/` |
| 3.3 | **L3 Experience Memory** | `packages/rag/src/ExperienceMemory.ts` | 跨项目的"条件→行动→结果→教训"四元组。RetrospectiveAgent 在每次任务结束时写入。HybridRetriever 在同类任务启动时自动检索相关经验并注入系统提示。支持经验衰减（90 天未命中降权重） |
| 3.4 | **L4 Scientific Knowledge** | `packages/rag/src/ScientificKnowledge.ts` | 公式 + 文献引用拓扑 + 教科书知识点。基于图 DB（Semantic Graph，非 RDBMS）存储引用关系。FormulaAtomizer 输出自动流入此层。支持 "在 14K 低温 PIMD 模拟中有哪些公式适用" 这类精确检索 |
| 3.5 | **Memory Dashboard** | `app.tsx` | `/memory` 命令增强：按四层展示条目数/最近命中时间/命中率/存储占用。支持手动查询、手动写入经验、删除过期条目 |

### 验证
- 新建 `memory-tiers.test.ts`：模拟完整 session → 验证 L1→L2→L3 数据自动流转
- A 层回归：记忆功能不退化

---

## Phase 4: HarnessEngine P1 — 错误处理增强 (5 units)

| # | 条目 | 修改文件 | 描述 |
|---|------|---------|------|
| 2.1 | **工具超时粒度** | `ToolRegistry.ts` + 各工具 | 在 ToolManifest.definition 中增加 `timeout` 字段，当前已有部分支持。bash 默认 600s，web-fetch 30s，edit 10s，write 10s，grep 30s。ToolExecutor 读取该字段设置 AbortController 超时 |
| 2.2 | **3 层主动压缩** | 新建 `ContextCompressor.ts` | 第 1 层：工具输出 > 10KB 截断保留头尾。第 2 层：总上下文 > 50K tokens 时用轻量模型摘要旧轮。第 3 层：> 80K tokens 硬丢弃最旧轮次。在 HarnessEngine 每轮结束后检查 |
| 2.3 | **可回滚 abort** | `HarnessEngine.ts` | abort() 被调用时，调用 `cancel_turn()` 将本轮新增的 assistant+tool 消息从 messages 数组中移除，回滚到本轮开始前的状态。增加 `messageSnapshotIndex: number` 记录每轮开始时的消息数量 |
| 2.4 | **交替模式死循环检测** | `HarnessEngine.ts` | 检测最近 6 轮的工具调用模式是否出现 A-B-A-B-A-B 交替（编辑两个文件来回切换但无进展）。检测到 → 注入警告 |
| 2.5 | **Fallback 模型链增强** | `FallbackManager.ts` | 当前仅 >50% 失败触发 fallback。新增触发条件：(1) 连续 3 轮无实质进展 (2) 特定错误码 401/402 不 fallback (3) 429/503 优先切换 provider 而非同 provider 换模型 |

**验证**: B 层全通过

---

## Phase 5: HarnessEngine P2 — 上下文与性能 (8 units)

| # | 条目 | 修改文件 | 描述 |
|---|------|---------|------|
| 3.1 | **工具输出大小分级限制** | `ToolExecutor.ts` | grep/ls/bash 输出限制为 50KB，web-fetch 100KB。超限截断并追加 `[truncated N bytes]` 标记 |
| 3.2 | **会话 token 预算** | `HarnessEngine.ts` | 新增 `tokenBudget: number` 配置。每轮结束后计算已消耗 token，超过预算 80% 自动触发 ContextCompressor |
| 3.3 | **输出 token 耗尽检测** | `HarnessEngine.ts` + providers | 解析 provider stream 结束事件中的 finish_reason。若为 "length"/"max_tokens"，在下一轮 system message 中追加 `[WARNING: Previous response was truncated — output token limit reached]` |
| 3.4 | **图片/二进制上下文感知** | `ContextAssembler.ts` | 检测消息中 image 的尺寸，超出 provider 限制时用 sharp 降采样。检测二进制内容不直接传入模型 |
| 3.5 | **每轮延迟统计** | `HarnessEngine.ts` | 每轮记录 `llmDurationMs`（API 调用耗时）和 `toolDurationMs`（工具执行耗时），在 audit log 中输出 |
| 3.6 | **连接池复用** | providers | 各 provider 的 fetch 调用使用共享的 HTTP Agent（keep-alive），复用 TLS 连接 |
| 3.7 | **请求级缓存** | `ReadCache.ts`（已有） | 增强已有 ReadCache，同轮相同路径+偏移不重复读磁盘，从内存缓存返回 |
| 3.8 | **provider 错误分类器** | 新建 `ProviderErrorClassifier.ts` | 统一解析各 provider 的错误响应，分类为 AUTH(401)/BILLING(402)/RATE(429)/SERVER(5xx)/NETWORK/CONTEXT_OVERFLOW，不同分类不同重试策略 |

**验证**: B 层全通过 + C 层全通过

---

## Phase 6: 上下文与循环控制深度优化 (6 units)

| # | 条目 | 修改文件 | 描述 |
|---|------|---------|------|
| 4.1 | **上下文溢出精确降级** | providers | 当 API 返回 context overflow 错误时，从 error body JSON 中解析 available tokens 数量，精确设置下次请求的 max_tokens |
| 4.2 | **死循环检测（no-op）** | `HarnessEngine.ts` | 检测连续 3 轮工具调用返回完全相同的输出 → 模型在做无用功 → 注入警告提示换策略 |
| 4.3 | **自适应 maxRounds** | `HarnessEngine.ts` | 分析 initial prompt 的复杂度（通过 Router.classifyIntent），简单任务 maxRounds=5，中等=12，复杂=25 |
| 4.4 | **产出速率检测** | `HarnessEngine.ts` | 连续 3 轮无文件变更（无 write/edit/multi-edit 成功调用且 bash 无副作用输出）→ 提前终止 |
| 4.5 | **部分工具失败智能重试** | `ToolExecutor.ts` | 若同轮 ≥2 个只读工具失败（网络错误），仅重试失败的那几个，不全部重跑 |
| 4.6 | **流式工具执行预热** | `HarnessEngine.ts` | LLM 还在 streaming 时预加载工具上下文（读取文件列表等），减少流结束到工具执行之间的空闲 |

**验证**: C 层全通过

---

## Phase 7: 命令补齐 — 高频差距 (10 units)

| # | 命令 | 文件 | 描述 |
|---|------|------|------|
| 5.1 | `/init` | `app.tsx` | 扫描项目根目录，调用 LLM 生成 CLAUDE.md/NEXUS.md 项目上下文文件（参考 CC 实现） |
| 5.2 | `/compact [instructions]` | `app.tsx` | 手动压缩当前对话，调用 ContextAssembler.compact()，保留所有文件修改+关键决策，丢弃中间过程 |
| 5.3 | `/clear` | `app.tsx` | 清空当前对话 messages 数组，保留系统提示和工作区状态。等同 `/reset` |
| 5.4 | `/config` | `app.tsx` + 新建 `ConfigPanel.tsx` | 交互式设置面板：API keys、model defaults、permission defaults、theme |
| 5.5 | `/model` 交互式 | `app.tsx` | 增强已有的 `/model` 命令，无参数时显示箭头键选择的交互式列表（provider → model 两列） |
| 5.6 | `/permissions` | `app.tsx` | 显示当前权限状态表（每种工具 allow/ask/deny），可交互式切换 |
| 5.7 | `/rename <name>` | `app.tsx` | 重命名当前会话 |
| 5.8 | `/diff` | `app.tsx` | 交互式 diff 查看器，展示当前会话所有修改文件的 unified diff（side-by-side 视图） |
| 5.9 | `/btw <question>` | `app.tsx` + `ContextAssembler.ts` | 旁问：向 LLM 发送问题但不将回答加入主上下文历史 |
| 5.10 | `/background <prompt>` | `app.tsx` | 启动后台 agent 处理任务，主会话不阻塞，完成时通知 |

**验证**: 每个命令手动测试

---

## Phase 8: 矩阵式 Mode 分档增强 (5 units)

当前 `ModeSystem.ts` 已有 4 档模式（off/quick/deep/research）和 7 阶段 pipeline。需补齐规划案中的工具裁剪、模型路由和主题联动：

| # | 条目 | 文件 | 描述 |
|---|------|------|------|
| 6.1 | **Mode 工具裁剪** | `ModeSystem.ts` + `ToolRegistry.ts` | Low: 仅 file-read + web-search。Medium: 读写 + grep + glob + ls。High: 全部除删除工具。XHigh: 全部工具开放。在 Router 根据 mode 动态裁剪 ToolManifest 列表 |
| 6.2 | **Mode 模型绑定** | `ModeSystem.ts` + `Router.ts` | Low → 最便宜/最快模型。Medium → 默认模型。High → 专用推理模型（如 o4-mini）。XHigh → 顶级推理模型（如 o1/o3/Opus） |
| 6.3 | **Stage 传感器联动** | `ResearchStageMachine.ts` | 在 research 模式的 sweep/ablation 阶段自动启用实验记录（ExperimentStore），在 verify 阶段自动强制运行测试 |
| 6.4 | **Mode 联动主题色** ✅ | `ModeSystem.ts` + `app.tsx` | 每个 mode 绑定主色调：off=灰、quick=青、deep=紫、research=琥珀。切换 mode 时 UI 主题自动跟随。支持 `/theme` 手动覆盖或 `/theme auto` 恢复跟随 |

**验证**: A 层分别用 4 档 mode 跑，确保裁剪、路由、和主题色自动切换正确

---

## Phase 9: Sandbox Layer — 物理隔离层 (7 units)

| # | 条目 | 新建文件 | 描述 |
|---|------|---------|------|
| 7.1 | **Docker Runtime** | `packages/sandbox/src/DockerRuntime.ts` | 管理 Docker 容器生命周期（启动、执行命令、销毁）。支持 `docker exec` 执行沙盒命令，捕获 stdout/stderr + 退出码 |
| 7.2 | **Git Time Machine** | `packages/sandbox/src/GitTimeMachine.ts` | 每次写操作前 `git add -A && git commit -m "pre_tool_call_snapshot"`。失败时 `git reset --hard` 回滚。暴露 `createSnapshot()`, `restoreSnapshot()`, `listSnapshots()` |
| 7.3 | **Python Sandbox Runner** | `packages/sandbox/src/SandboxRunner.ts` | Hard-coded: 接收 bash 命令 → docker exec 执行 → 带回 exitCode/stdout/stderr → 不信任模型声称的"成功" |
| 7.4 | **Test Runner Sensor** | `packages/sandbox/src/sensors/TestRunner.ts` | 沙盒内执行 `npm test`/`pytest` 等 → 解析结果 → 返回通过率 |
| 7.5 | **Numerical Watchdog** | `packages/sandbox/src/sensors/NumericalWatchdog.ts` | 计算科学特化：解析模拟输出中的数值（能量、压力张量），进行方差校验。超出阈值 → 拦截 + 报错 |
| 7.6 | **Circuit Breaker** | `packages/sandbox/src/CircuitBreaker.ts` | 维护 `failureCount: Map<taskId, number>`。同一 task 连续失败 ≥3 次 → 熔断：kill 沙盒、git reset --hard、通知用户 |
| 7.7 | **HITL Gateway** | `packages/sandbox/src/HITLGateway.ts` | 敏感操作拦截器。高危命令（rm -rf、chmod 777、curl pipe bash）挂起等人类审批 |

**验证**: 新建 `sandbox.test.ts` 测试 docker exec + git snapshot + circuit breaker

---

## Phase 10: Agent Federation — 多 Agent 协同 (6 units)

| # | 条目 | 文件 | 描述 |
|---|------|------|------|
| 8.1 | **Agent Dispatcher** | 新建 `AgentDispatcher.ts` | 主 Agent 拆解 DAG 节点后，将并行子任务分发到多子 Agent。管理 Agent 生命周期（spawn, await, cancel） |
| 8.2 | **Parallel Agent Cluster** | 增强 `ToolExecutor.ts` | 当前已有 Agent 工具，增强并行度：检测可并行的子任务 → 同时 spawn 多个 sub-agent → 汇聚结果 |
| 8.3 | **Theory Agent** | 新建 `agents/TheoryAgent.ts` | 计算科学特化：接收物理公式 + 参数 → 用边界条件校验（如 14K 低温下 beads >= 64）→ 返回通过/拦截 + 理由 |
| 8.4 | **Retrospective Agent** | 新建 `agents/RetrospectiveAgent.ts` | 每个任务结束时强制触发，分析 stderr + 测试结果 → 提取 Root Cause → 存入 L3 经验库 |
| 8.5 | **Expert Panel** | 新建 `agents/ExpertPanel.ts` | 召唤 3 个异构 Agent（算法理论/代码工程/边界安全）并行评审同一问题 → 投票或主 Agent 裁决 |
| 8.6 | **Agent Manager UI** | `app.tsx` | 增强 `/agents` 交互式 TUI：列出所有 agent 类型和运行状态，可按类型 spawn 新 agent |

**验证**: 新建 `agent-federation.test.ts`

---

## Phase 11: Evolution Layer — 知识进化层 (5 units)

| # | 条目 | 新建文件 | 描述 |
|---|------|---------|------|
| 9.1 | **Experience Collector** | `packages/evolution/src/ExperienceCollector.ts` | 拦截每次任务执行的参数链（input params → actions → results → success/failure）→ 结构化存储为经验条目 |
| 9.2 | **Lesson Generator** | `packages/evolution/src/LessonGenerator.ts` | 定期对 L3 经验库运行蒸馏：聚类相似经验 → LLM 提炼因果规律 → 生成 Lesson（条件 → 结论格式） |
| 9.3 | **Policy Updater** | `packages/evolution/src/PolicyUpdater.ts` | Lesson 经人工确认后 → 转化为 `active_policy.yaml` 中的默认参数策略 → 影响下次 Planner 的 DAG 规划 |
| 9.4 | **Skill Generator** | `ToolShed.ts`（已有，增强） | 当检测到 agent 连续 ≥5 次重复相同的手动操作 → 自动生成 Python/Bash 脚本 → 沙盒测试 → 注册为 Tool |
| 9.5 | **Evolution Dashboard** | `app.tsx` | `/evolution` 命令：展示 L3 经验条目数、最新 Lesson、策略变更历史、Skill 注册列表 |

**验证**: 新建 `evolution.test.ts`，模拟 5 次重复操作触发 Skill Generator

---

## Phase 12: Closed-Loop Engines — 四大闭环 (4 units)

| # | 条目 | 文件 | 描述 |
|---|------|------|------|
| 12.1 | **Code Loop** | `HarnessEngine.ts` + `SweepEngine.ts` | 编码 → 编译 → 测试 → 失败自动修复 → 通过后 commit。大部分已有，串联为闭环 |
| 12.2 | **Experiment Loop** | `ExperimentStore.ts` + `SandboxRunner.ts` | 参数注入 → 沙盒运行 → Numerical Watchdog 分析 → 拦截发散 → 记录实验数据 |
| 12.3 | **Knowledge Loop** | `KnowledgeDistiller.ts` + `RetrospectiveAgent.ts` | 实验/重构完成 → 复盘 → Root Cause → L3 经验 → Lesson |
| 12.4 | **Evolution Loop** | `PolicyUpdater.ts` + `ModeSystem.ts` | Lesson → active_policy.yaml → 影响 Planner DAG → 下次任务更优 |

**验证**: D 层全部通过（D1-D8 科学工作流）

---

## Phase 13: Desktop App — 补齐 (3 units)

| # | 条目 | 文件 | 描述 |
|---|------|------|------|
| 13.1 | **IDE Integration** | `apps/desktop/src/main/` | VS Code / JetBrains 插件通信（socket 或 stdin），支持从 IDE 中发送选中代码到 Nexus |
| 13.2 | **Dashboard 增强** | `apps/desktop/src/renderer/` | 增加 Cache Hit Rate 实时显示、四层记忆统计卡片、Evolution 变更日志 |
| 13.3 | **三刷系统 UI** | `apps/desktop/src/renderer/` | 独立面板：思考链实时流 + Tokens 实时曲线（Chart.js）+ 累计时间计时器 |

**验证**: 桌面端手动测试

---

## Phase 14: Observability & Polish (3 units)

| # | 条目 | 文件 | 描述 |
|---|------|------|------|
| 14.1 | **Prometheus Metrics 端点** | `MetricsCollector.ts`（已有,增强） | `/metrics` 暴露：tokens 总量、tool 调用次数、cache 命中率、agent 活跃数、错误率 |
| 14.2 | **Health 端点增强** | `health.ts`（已有） | 增加 `/readyz`（依赖检查：provider 连通性、Docker daemon 状态） |
| 14.3 | **Drift Detection** | 新建 `DriftDetector.ts` | 在 godmode 连续自主运行时检测：输出是否偏离初始目标（embedding similarity < 阈值）→ 自动暂停 |

**验证**: curl 测试 endpoints

---

## Phase 15: Cross-cutting — 最终贯通 (3 units)

| # | 条目 | 描述 |
|---|------|------|
| 15.1 | **端到端集成测试** | 编写 E2E 测试覆盖完整的 "用户输入 → Plan → Agent → Sandbox → Evolution → Policy" 闭环 |
| 15.2 | **全量回归** | A-E 层 43 题全部通过，性能无退化 |
| 15.3 | **文档更新** | NEXUS.md / README / CLAUDE.md 更新至最新架构 |

---

## 实施顺序

```
Phase 0  →  测试修复（立即，4 units）
Phase 1  →  Harness P0 稳定性与效率（4 units）
Phase 2  →  🔴 RAG + KnowledgeBus 统一知识中枢（8 units）— 中枢神经，最高优先级
Phase 3  →  🔴 Memory Tier 四层记忆固化（5 units）— 依赖 Phase 2
Phase 4  →  Harness P1 错误处理增强（5 units）
Phase 5  →  Harness P2 上下文与性能（8 units）
Phase 6  →  深度优化（6 units）
Phase 7  →  命令补齐（10 units）
Phase 8  →  Mode 增强（4 units）
Phase 9  →  Sandbox Layer（7 units）
Phase 10 →  Agent Federation（6 units）
Phase 11 →  Evolution Layer（5 units）
Phase 12 →  Closed-Loop（4 units）
Phase 13 →  Desktop App（3 units）
Phase 14 →  Observability（3 units）
Phase 15 →  Integration（3 units）
────────────────────────────────
Total: ~85 minimum implementable units
```

关键依赖链：
- **Phase 2 (RAG) → Phase 3 (Memory)** : KnowledgeBus 是四层记忆的唯一读写入口
- **Phase 2 (RAG) → Phase 8 (Mode)** : Mode 工具裁剪依赖 AST 依赖分析结果
- **Phase 2 (RAG) → Phase 11 (Evolution)** : 经验收集/规律总结依赖 KnowledgeBus 检索已有知识
- **Phase 2/3 (RAG+Memory) → Phase 12 (Closed-Loop)** : 四大闭环全部依赖 RAG 检索和记忆系统
- Phase 9 (Sandbox) → Phase 12 (Experiment Loop)
- Phase 10 (Agent Federation) → Phase 12 (Knowledge Loop / Evolution Loop)
- Phase 5/7 独立，可随时并行开始
- Phase 13/14 独立，可随时开始

**Phase 2 是整个路线图的转折点。** 一旦 KnowledgeBus 上线，后续所有 Phase 都受益于更好的上下文检索质量——Agent 不再"猜"，而是"查"。

每个 phase 完成后跑 A 层回归验证无退化。

## Cost Estimate

| Phase | Units | Tokens (est.) | Time (est.) | 备注 |
|-------|:-----:|:------------:|:----------:|------|
| 0 | 4 | 50K | 30min | 修复 |
| 1 | 4 | 200K | 2h | 引擎核心 |
| **2** | **8** | **500K** | **5h** | 🔴 RAG 中枢 — 最大投资 |
| **3** | **5** | **300K** | **3h** | 🔴 四层记忆 |
| 4 | 5 | 250K | 2.5h | |
| 5 | 8 | 350K | 3h | |
| 6 | 6 | 300K | 2.5h | |
| 7 | 10 | 400K | 3h | 命令补齐 |
| 8 | 4 | 150K | 1.5h | |
| 9 | 7 | 500K | 4h | Sandbox |
| 10 | 6 | 400K | 3h | Agent |
| 11 | 5 | 350K | 3h | Evolution |
| 12 | 4 | 200K | 2h | |
| 13 | 3 | 150K | 1.5h | Desktop |
| 14 | 3 | 100K | 1h | |
| 15 | 3 | 150K | 1.5h | |
| **Total** | **~85** | **~4.4M** | **~39h** | |

Phase 2+3 占总 token 的约 18%，这是刻意的——RAG/知识库是差异化核心，值得这个投入。

---

## 已完成（构建前基线）

当前 Nexus 代码库已有这些关键系统。标记 ⚠️ 的模块将在后续 Phase 中被重构或废弃（见重构原则）：

- [x] HarnessEngine（42KB 核心引擎，含 retry/dedup/stream）
- [x] ModeSystem（4 档 mode × 7 阶段 pipeline）
- [x] SystemPrompt（40KB 7 层架构 L0-L6）
- [x] Router（智能路由 + 意图分类）
- [x] ToolExecutor（确认/权限/执行）
- [x] ContextAssembler（28KB 上下文拼接）
- [x] ToolShed（工具自举）
- [x] ExperimentStore / HypothesisStore
- [x] ⚠️ KnowledgeDistiller / MemoryExtractor — Phase 2 重写为 KnowledgeBus
- [x] ⚠️ GlobalMemory / OrganizedMemoryStore — Phase 3 废弃，由 KnowledgeBus 替代
- [x] SessionCheckpointManager / ResumeManager
- [x] StateStore / TodoStore / RulesSystem
- [x] 6 providers（Anthropic/OpenAI/DeepSeek/Gemini/Ollama/OpenRouter）
- [x] 22 种 Agent 类型 + 22 个工具
- [x] 29 Hook events × 5 handler types
- [x] A-E 层 43 题测试矩阵 + runner.sh
- [x] ⚠️ knowledge-search 工具 — Phase 2 完全重写，基于 KnowledgeBus
