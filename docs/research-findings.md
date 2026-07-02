# Nexus AI — 竞品调研完整档案

> 调研时间：2026-06-30
> 数据来源：Web 调研（15+ 来源）+ 本机实测（OMC v4.15.1、CC v2.1.181）+ Claude Code 泄露源码分析

---

## 一、Claude Code 架构（泄露 TS 源码，2026年3月 npm）

### 1.1 4层渐进压缩

每层的触发阈值是相对于模型 context window 的百分比：

| 层 | 类型 | 触发条件 | 算法 | 说明 |
|----|------|---------|------|------|
| L1 | Snip | 超过 85% | 删除最旧的 user/assistant 消息对 | 优先保留 system 和 tool 消息 |
| L2 | Deduplicate | Snip 后仍 >85% | 删除重复的 tool 输出（相同命令+相同输出的只保留一份） | 此层可以释放大量空间 |
| L3 | Collapse | Dedup 后仍 >85% | 将 tool 调用折叠为"X 读取了文件 Y"的摘要形式 | 丢弃具体内容 |
| L4 | Summarize | Collapse 后仍 >85% | 调小模型对已删除消息生成摘要，保留在系统消息中 | 代价最高，最后手段 |

每层完成后重新计算 token 使用率，如果降到 70% 以下就停止后续层级。压缩后自动恢复最近 5 个编辑过的文件（重新 Read 回来）。`/compact` 命令可手动触发。

### 1.2 工具预执行

在模型生成 `text-delta` 的同时，对模型输出做流式分析——当检测到模型"即将"调用 Read/Grep/Glob 等读工具时（通过解析尚未完成的 JSON tool_call 参数），**先启动工具执行**，等模型正式发出 tool-use 事件时结果可能已经就绪。这利用了 LLM 生成速度（约 50 tok/s）和 I/O 延迟（约 1ms 磁盘 / 50ms 网络）之间的巨大落差。

具体实现：
- 在 `processStream` 中维护一个 `speculativeResults: Map<callId, Promise<toolResult>>`
- 每次收到 `text-delta` 后尝试解析部分 JSON，若识别出读工具立即启动
- 收到正式 `tool-call` 时如果已有 specResult，立即 yield 而不再等待

### 1.3 66+ 工具分类

| 类别 | 工具 | 执行策略 |
|------|------|---------|
| 阅读 | Read, Grep, Glob, LS, lsp_diagnostics, lsp_find_references 等 | 并行（partition algorithm） |
| 写入 | Write, Edit, MultiEdit, NotebookEdit | 串行（每次只写一个文件） |
| 执行 | Bash, Task (sub-agent), TaskOutput, EnterWorktree, ExitWorktree | 串行 |
| 交互 | AskUserQuestion, TodoWrite | 阻塞等待用户 |
| 外部 | WebFetch, WebSearch, MCP tools | 并行（独立的外部调用） |

工具执行权限和安全检查对 MCP 工具和内置工具一视同仁——使用相同的 ToolPermissionManager 管线。

### 1.4 7层 System Prompt 注入

```
system[] (API 层):
  [0] Output Styles       — 用户选择的输出样式（最大指令权重，永不压缩）
  [1] (空白预留)

messages[] (消息层):
  [0] CLAUDE.md           — <system-reminder> 块注入，auto-load + compaction 重读
  [1] Auto Memory         — ~/.claude/projects/<hash>/memory/MEMORY.md，200行上限
  [2] Conversation        — 用户消息 + 模型回复 + tool 结果

tools[] (工具层):
  All tool definitions    — 66+ 工具的 JSON Schema
```

OMC 在此基础上额外注入（通过 `SessionStart` 和 `UserPromptSubmit` hook）：
- OMC CLAUDE.md 的 XML 指导（agent delegation rules, execution protocols）
- Project Memory（`.omc/project-memory.json`）
- Wiki Memory（可选）

### 1.5 5层 Bash 安全分析（tree-sitter）

CC 使用 tree-sitter 解析 Bash 语法树（非 regex），共 22 个验证器：

| 类别 | 验证器示例 | 检测 |
|------|-----------|------|
| 命令执行 | cmd_exec, subshell, backtick | `$(...)`, `` `...` ``, eval |
| IO 重定向 | redirect_stdin, redirect_stdout, redirect_append | `>`, `>>`, `<` |
| 环境变量 | env_export, env_unset, env_read | `export`, `unset`, `$HOME` |
| 管道 | pipe_cmd | `|` |
| 控制流 | if_then, for_loop, while_loop | 条件执行 |
| 文件操作 | rm_rf, mv_overwrite, chmod, chown | 破坏性操作 |
| 网络 | curl, wget, nc | 网络请求 |
| 进程 | kill_signal, bg_process, daemon | 进程控制 |

### 1.6 9阶段并行启动

关键路径约 235ms：
1. 读取配置文件（settings.json, CLAUDE.md）— 并行
2. 初始化 SQLite 连接池 — 并行
3. 加载 tool registry — 并行
4. 初始化 MCP 连接（stdio 启动外部进程）— 并行
5. 加载 hook 系统 — 并行
6. 读取 git status — 并行
7. 构建初始 system prompt — 等待 1-6
8. 预加载 prompt cache（`max_tokens: 0`）— 等待 7
9. 渲染 TUI — 等待 8

### 1.7 3种多 Agent 模式

| 模式 | 调用方式 | 权限 | 隔离 |
|------|---------|------|------|
| **Sub-agent** | `Task(subagent_type="...", prompt="...")` | 继承父权限（可限制工具） | 独立上下文窗口，只返回 final result |
| **Coordinator** | 专用于复杂任务 | 纯指挥：不能 Read/Write/Edit，只能 spawn sub-agent | 独立上下文 |
| **Swarm** | P2P 网络 | 平等节点，通过 worktree 文件交换结果 | 每个 agent 独立 worktree |

---

## 二、OMC 架构（本机实测 + 源码）

### 2.1 19 种 Agent 完整列表

位于 `~/.local/share/nvm/v24.15.0/lib/node_modules/oh-my-claude-sisyphus/agents/`：

| Agent | Model | 工具限制 | 典型用途 |
|-------|-------|---------|---------|
| analyst | Opus | 读写 | 需求分析 |
| architect | Opus | **只读**（Write/Edit 禁止） | 架构诊断、根因分析 |
| claude | 继承 | 全部 | 通用任务 |
| code-reviewer | Opus | **只读** | 安全审查、代码质量、SLOD 检查 |
| code-simplifier | Sonnet | 读写 | 代码简化、重构 |
| critic | Opus | **只读** | 计划审查、多视角评估 |
| debugger | Sonnet | 全部 | 根因分析、回归隔离 |
| designer | Sonnet | 读写 | UI/UX 设计实现 |
| document-specialist | Haiku | **只读** | 外部文档搜索 |
| executor | Sonnet | 读写 | 代码实现（核心执行者） |
| Explore | Haiku | **只读** | 代码库搜索 |
| git-master | Sonnet | 全部 | Git 操作 |
| planner | Opus | 读写 | 实施计划设计 |
| Plan | Sonnet | **只读** | 架构计划 |
| qa-tester | Sonnet | 全部 | 交互式 CLI 测试 |
| scientist | Opus | **只读** | 数据分析研究 |
| security-reviewer | Opus | **只读** | OWASP Top 10、secrets 检测 |
| test-engineer | Sonnet | 读写 | 测试策略、集成/E2E 覆盖 |
| tracer | Opus | 读写 | 因果追踪、假设检验 |
| verifier | Opus | **只读** | 验证策略、完整性检查 |
| writer | Haiku | 读写 | 文档写作 |

### 2.2 Agent Prompt 模板结构

OMC 的 agent prompt 统一采用以下 XML 结构（以 executor 为例）：

```xml
<Agent_Prompt>
  <Role>明确的身份和职责</Role>
  <Why_This_Matters>为什么这些规则存在</Why_This_Matters>
  <Success_Criteria>可衡量的成功标准（用 - 列举）</Success_Criteria>
  <Constraints>限制条件（用 - 列举）</Constraints>
  <Investigation_Protocol>6步调查协议（具体步骤编号）</Investigation_Protocol>
  <Tool_Usage>工具使用规则 + External_Consultation</Tool_Usage>
  <Execution_Policy>执行策略</Execution_Policy>
  <Output_Format>结构化输出模板</Output_Format>
  <Failure_Modes_To_Avoid>8种失败模式，每种含解释</Failure_Modes_To_Avoid>
  <Examples>
    <Good>具体的好例</Good>
    <Bad>具体的坏例</Bad>
  </Examples>
  <Final_Checklist>完成前的检查清单</Final_Checklist>
</Agent_Prompt>
```

这套模板是 Nexus agent prompt 重写的直接范本。

### 2.3 8 个 Hook 生命周期

OMC 使用 Claude Code 的 hooks.json 系统注入 8 个生命周期钩子：

| Hook | 触发时机 | OMC 脚本 | 作用 |
|------|---------|---------|------|
| **UserPromptSubmit** | 用户每次输入前 | keyword-detector.mjs + skill-injector.mjs | 关键词触发 skill、自动注入技能提示 |
| **SessionStart** | 会话开始 | session-start.mjs + project-memory-session.mjs + wiki-session-start.mjs | 加载 project memory、wiki、初始化状态 |
| **PreToolUse** | 工具使用前 | pre-tool-enforcer.mjs | 工具使用策略执行 |
| **PermissionRequest** | Bash 权限请求时 | permission-handler.mjs | 自定义权限处理 |
| **PostToolUse** | 工具使用后 | post-tool-verifier.mjs + project-memory-posttool.mjs + post-tool-rules-injector.mjs | 验证工具结果、更新 memory、注入规则 |
| **SubagentStart/Stop** | 子 agent 启停 | subagent-tracker.mjs | 追踪子 agent 状态 |
| **PreCompact** | 压缩前 | pre-compact.mjs + project-memory-precompact.mjs + wiki-pre-compact.mjs | 保存状态到持久存储 |
| **Stop** | 会话停止前 | context-guard-stop.mjs + workflow-drift-guard.mjs + persistent-mode.mjs + code-simplifier.mjs | 上下文守护、工作流漂移检测、代码简化 |
| **SessionEnd** | 会话结束（async） | session-end.mjs + wiki-session-end.mjs | 最终持久化（30s 超时） |

### 2.4 执行脊椎（Execution Spine）

OMC 的多级 gating 系统：

```
用户描述任务
    │
    ▼
$ralplan (共识规划)      ← 产出 approved plan，存入 .omc/plans/
    │ (plan 通过 review 后)
    ▼
$ultragoal (持久 goal)   ← 注册到 ledger，跟踪进度
    │
    ▼
$ultrawork (断点执行)    ← 按 plan 步骤逐个执行，每步 checkpoint
    │ (单步执行)
    ▼
$ralph (自循环完成)     ← 循环直到完成或明确阻塞
    │
    ▼
$autopilot (全自动)      ← 从 idea 到 working code 全自动
```

关键 gating 规则：
- `ralplan` 通过后 plan 进入 `.omc/plans/`（不可变）
- `ultragoal` link 到 plan，跟踪每步完成状态
- `ultrawork` 每步完成后写 checkpoint 到 `.omc/ultragoal/`
- `ralph` 持续循环直到所有 steps 完成 + verified
- gating 失败时 → 回流到 `ralplan` 重新设计

---

## 三、Codex CLI 架构

### 3.1 Prefix-Preserving 缓存

```
┌─────────────────────────────┐
│  静态前缀（提前缓存）         │
│  - Instructions              │
│  - Examples                  │
│  - AGENTS.md                 │  ← 这部分永远不变
│  - Skills                    │
│  - Tool definitions          │
├─────────────────────────────┤
│  cache_control breakpoint ───│  在此处放置断点
├─────────────────────────────┤
│  动态后缀（每次变化）         │
│  - 用户问题                  │  ← 只有这部分每次变化
│  - 历史消息                  │
│  - 最新的 context            │
└─────────────────────────────┘
```

- 模型切换时缓存失效
- 工具列表变化时缓存失效
- 沙箱变化时缓存失效
- Sandbox 变化时用 `ephemeral_surface` 隔离

### 3.2 Auto-Compact + Encrypted Content

当 token 数超过 `auto_compact_limit` 时：
1. Codex 调 `/responses/compact` 端点
2. 端点返回 `encrypted_content`（不透明 blob）
3. 这个 blob 保留了模型的"潜在理解"（latent understanding）
4. 后续请求携带 `encrypted_content` 替代原始历史
5. 在 2026 年 4 月前是手动 `/compact`，现在全自动

### 3.3 App-Server 架构

```
┌──────────────┐  ┌──────────────┐  ┌──────────────┐
│  CLI (terminal)│  │  Cloud (Chat) │  │  IDE (VS Code)│
└──────┬───────┘  └──────┬───────┘  └──────┬───────┘
       │                 │                 │
       └─────────┬───────┴─────────┬───────┘
                 │ JSON-RPC (stdio)│
                 ▼                 ▼
        ┌────────────────────────────────────┐
        │         Codex Harness Core         │
        │  (Prompt Builder → LLM → Tool Exec)│
        └────────────────────────────────────┘
```

JSON-RPC 消息格式（推测）：
```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "chat.send",
  "params": { "messages": [...], "tools": [...], "stream": true }
}
```

OpenAI 尝试过 MCP 做这个桥接但放弃了——因为 MCP 的 tool model 无法映射到丰富的对话语义（流式 diff、审批流、线程持久化）。

### 3.4 OMX（oh-my-codex）

和 OMC 相同的作者（Yeachan Heo），结构几乎一致：
- 32+ agent（比 OMC 多）
- 相同的执行脊椎（deep-interview → ralplan → ultragoal → ultrawork → ralph → autopilot）
- tmux team runtime + worktree 隔离
- auto model routing by complexity
- 130+ skills across 4 sources
- **重要警告**：README 明确说加载过多 skill 会"膨胀会话上下文，让模型在无关工作流上分散注意力"

---

## 四、OpenCode 架构

### 4.1 Plan/Build 双模式

| 模式 | 工具权限 | 切换方式 | 用途 |
|------|---------|---------|------|
| **Plan** | 只读工具（Read/Grep/Glob/LS）、Bash 需确认 | Tab 键 | 分析代码库、生成计划 |
| **Build** | 全部工具（含 Write/Edit/Bash） | Tab 键 | 执行批准的计划 |

Plan 模式产出结构化 Markdown 计划（任务拆解、影响文件、风险评估）。**关键**：这种分离让用户先审查计划再授权写代码，社区测试显示首次通过率提升 ~40%。

### 4.2 子 Agent 隔离上下文

| Agent | 上下文 | 工具权限 | 典型用法 |
|-------|--------|---------|---------|
| Main Agent | 完整上下文 | 全部工具 | 整体协调 |
| @explore (Sub) | **隔离**—只有被分配的子任务 | 只读 | 代码库探索 |
| @scout (Sub) | **隔离**—外部研究 | WebFetch、WebSearch | 查文档、clone 依赖仓库 |
| @general (Sub) | **隔离**—通用任务 | 除 todo 外的全部 | 并行任务执行 |
| Worker (Blueprint) | **隔离**—代码生成 | **只有写工具** | 唯一能写代码的 agent |
| Reviewer (Blueprint) | **隔离**—审查 | 只读 | 审查 Worker 输出 |

**关键设计约束**：只有 Worker Agent 能写 `.blueprint/` 之外的文件——这在**工具层面**（非 prompt 层面）强制执行。

隔离的实现方式：每个子 agent 是独立的 API 调用（新的 conversation），不是同一个 request 里的 tool call。主 agent 只接收子 agent 的 final result（摘要），子 agent 的中间过程完全不进入主 agent 上下文。

### 4.3 Permission 规则

```
"Bash: *": "ask"
"Bash: rm -rf *": "deny"
"Bash: npm test *": "allow"
"Write: *.test.ts": "ask"
"Edit: src/*": "allow"
```

通配符匹配，Deny 优先于 Allow。

---

## 五、开源替代品核心数据

### 5.1 keen-code — TurnMemory

每轮结束后：
1. 丢弃原始 tool 输出
2. 保留：哪些文件被修改了、哪些 bash 命令失败了
3. 读取操作的结果被视为"随时可以重新计算"——丢弃

**6 个工具**：read_file, write_file, edit_file, glob, grep, bash

哲学："smaller context and a better signal-to-noise ratio, at the cost of occasionally re-reading files"

所有 agent 交互记录在 `.ai-interactions/` 中留存完整审计追踪。

### 5.2 OpenClacky — 极简工具 + 缓存优化

- 16 个核心工具 + 1 个 `invoke_skill` 元工具（用 skill 替代专用工具）
- 4 种 token 效率策略：
  1. Insert-then-Compress（先注入完整系统 prompt 再压缩，利用缓存）
  2. 最小工具集 = 更小的 schema = 更好的缓存行为
  3. 空闲时自动压缩 + 缓存预热（冷启动减少 50%+）
  4. 自动路由子任务到更便宜的模型

### 5.3 MiMo Code (Xiaomi, MIT) — 长任务之王

- SWE-bench Verified: **82%**（超越 CC 的 79%）
- 1M token 上下文窗口
- SQLite 跨会话记忆 + "checkpoint-writer" 子 agent
- 200+ 步骤长任务
- 自动导入 CC settings.json/MCP 配置
- 语音控制

### 5.4 ggcode — 多 surface 展开

最大的产品覆盖面：
- 6 种 UI surface：TUI (Bubble Tea), Desktop GUI (Wails/React), Daemon, Pipe, WebUI, iOS/Android
- gRPC 插件系统（多语言 extension）
- A2A mesh（mDNS 自动发现，P2P 局域网协作）
- IM 网关（Telegram, QQ, Discord, Slack, DingTalk, Feishu, WeCom, WhatsApp）

---

## 六、Anthropic API 缓存 & 思考机制

### 6.1 Prompt Caching 关键参数

| 参数 | 说明 |
|------|------|
| `cache_control: { type: "ephemeral" }` | 标记断点，5 分钟 TTL |
| 缓存写入成本 | 1.25x base input price |
| 缓存读取成本 | 0.10x base input price（**90% 节省**） |
| 最小 token 数 | 1,024 for Opus 4.8/Sonnet 4.6；4,096 for Opus 4.6/Haiku 4.5 |
| 查找方向 | 系统检查前 20 个 blocks 找匹配 |
| 最佳实践 | 在最后一个**不变**的 block 上放断点（如果放在含时间戳的 block 上永远不命中） |

**缓存预热**：`max_tokens: 0` 发一次请求，把 system prompt 预热到缓存中，后续请求直接命中。

### 6.2 Extended Thinking 新 API

> **重要**：Opus 4.6+ / Sonnet 4.6+ 推荐用 `type: "adaptive"`，手动 `budget_tokens` 已弃用。

```json
{
  "thinking": {
    "type": "adaptive",
    "effort": "low" | "medium" | "high" | "xhigh" | "max"
  }
}
```

| effort | 说明 |
|--------|------|
| low | 快速判断，1-3s |
| medium | 中等推理，3-8s |
| high | 深度推理，8-15s |
| xhigh/max | 最深度推理，15-30s |

**Interleaved thinking**：Claude 在工具调用之间也会思考。在 Fable 5 / Mythos 5 / Opus 4.6+ / Sonnet 4.6+ 上自动开启。

**display: "omitted"**：更快的 TTFT（跳过了 thinking token stream），但仍按全量 thinking token 计费。

**Signature 字段**：加密的完整思考内容，实现多轮连续性（即使 display 设为 omitted）。

### 6.3 缓存与 Thinking 的交互

- Thinking blocks 和 tool results 一起传回时自动缓存
- 计为 input tokens
- Opus 4.5+/Sonnet 4.6+：thinking blocks 在缓存中**跨非 tool-result 用户消息存活**（早期模型会剥离它们）

**含义**：如果在同一轮多次调用 API，后续调用的 thinking blocks 可以缓存，大幅减少 cost。

---

## 七、System Prompt 设计最佳实践

### 7.1 Anthropic 规范模板

```markdown
You are [specific role] specializing in [specific domain].

Your Core Responsibilities:
1. [Primary responsibility]
2. [Secondary responsibility]

[Process Name]:
1. [Concrete step with tool names]
2. [Concrete step with file paths]

Quality Standards:
- [Measurable standard]

Output Format:
[Explicit structure with required sections]

Edge Cases:
- [Case]: [Specific handling approach]
```

**长度指南**：
- 最小：~500 词
- 标准：~1,000-2,000 词
- 完整：~2,000-5,000 词
- **硬上限**：10,000 词（边际收益递减）

### 7.2 四种设计模式

1. **分析 Agent**：Gather → Scan → Deep Analysis → Synthesize → Prioritize → Report
2. **生成 Agent**：Understand → Gather → Design → Generate → Validate → Document
3. **验证 Agent**：Pass/Fail + 严重性分类 + 修复建议
4. **编排 Agent**：Plan → Prepare → Execute → Monitor → Verify → Report

### 7.3 关键反模式

| 反模式 | 示例 | 修正 |
|--------|------|------|
| 模糊职责 | "Help the user with their code" | "You analyze TypeScript code for type errors and suggest fixes" |
| 缺失步骤 | "Analyze the code and provide feedback" | "1. Read the file. 2. Check for type errors. 3. Report findings" |
| 未定义输出格式 | "Provide a report" | 给定模板：标题、必填字段、结构 |
| 人格模式 | "Act as a security expert" | **证据显示这导致最高的平均安全漏洞数量** |

### 7.4 写作风格规则

- 用第二人称（"You are responsible for..."）
- 具体（"Check for SQL injection by examining all database queries"）
- 可执行（"Read the file using the Read tool"）
- 引用确切文件路径

### 7.5 安全指令（OpenSSF，2025年9月）

- 输入验证、参数化查询、常量时间比较
- 禁止硬编码密钥，使用环境变量
- 安全默认值（HTTPS、强加密、最小权限）
- SBOM 生成（SPDX 或 CycloneDX）
- 容器安全（最小基础镜像、非 root、验证签名）
- 语言特定指导：Rust 避免 `unsafe`、Python subprocess 用 `shell=False`、JS 用 prepared statements

---

## 八、Terminal AI TUI 最佳实践

### 8.1 关键架构决策：内联 vs 全屏

**所有主流终端 AI agent 都使用内联模式**（写入正常终端缓冲区），而不是全屏交替模式：

```
┌─ 正常终端输出（println）────────────┐
│  Tool banners, markdown, diffs       │  ← 保留原生 scrollback
│  所有模型响应                         │  ← Cmd+F 搜索
│                                      │  ← 文本选择
├─ Ink 管理区域（内联）─────────────────┤
│  ▸ user input here_                  │  ← tui-textarea / TextInput
│  model │ normal │ 5%                │  ← 状态栏
└──────────────────────────────────────┘
```

Nexus 当前是全屏交替模式（`render(<App />)` 占用整个终端），这是"像聊天 AI"感觉的来源之一。

### 8.2 42 条实践规则中的 Top 5

| # | 类别 | 规则 |
|---|------|------|
| 1 | 渲染（关键） | 批量输出单次 write——最小化终端重绘 |
| 2 | 渲染（关键） | 覆盖而非清除——避免闪烁 |
| 3 | 渲染（关键） | 目标 60fps——平滑动画 |
| 4 | 输入（关键） | 始终提供退出路线——Esc 取消任何交互 |
| 5 | 弹性 | TTY 检测（pipe/CI 自适应）、信号处理、退出时恢复终端状态 |

### 8.3 CC 的具体 TUI 实现

- 自定义 Ink fork（非 vanilla），用 yoga-layout 做终端尺寸计算
- 三个全屏视图：REPL、diagnostics、session management
- 统一状态存储（`src/state/store.ts`），单向数据流
- PromptInput 带 Vim 模式、斜杠命令建议、全局 keybinding registry
- DevBar 作为一等公民组件（token 使用量和性能指标）

---

## 九、OMC CLAUDE.md 完整结构

```xml
<operating_principles>       — 委托 > 假设、验证 > 声明
<delegation_rules>           — 何时用 agent、何时直接做
<model_routing>              — haiku/sonnet/opus 路由规则
<skills>                     — 技能触发关键词表
<verification>               — 完成前验证要求
<failure_mode_guards>        — 澄清时用 AskUserQuestion、stale context 检查、拒绝 fake completion
<execution_protocols>        — 探索→计划→实现、author/review 分离
<hooks_and_context>          — hook 注入模式、remember/persist、kill switches
<cancellation>               — 取消规则
<worktree_paths>             — .omc/ 状态目录结构
```

这个结构被注入到 CC 的 system prompt 中（通过 hook），在 Nexus 中应该直接内嵌到 SystemPromptBuilder 的 Base 层。

---

## 十、对 Nexus 的具体启示

### 10.1 可以直接抄的东西

| 来源 | 抄什么 | 优先级 |
|------|--------|--------|
| OMC agent/*.md | Agent prompt XML 模板结构 | P0 |
| OMC CLAUDE.md | 分隔标签 + delegation 规则格式 | P0 |
| OpenCode | Plan/Build 双模式 Tab 切换 | P1 |
| OpenCode | 子 agent 隔离上下文（独立 API call） | P1 |
| Codex | Prefix-preserving 缓存结构 | P1 |
| CC 源码 | 压缩自动化 + auto-restore 5 files | P2 |
| CC 源码 | 读工具并行化 | P2 |
| keen-code | TurnMemory（只保留 mutation+failure） | P2 |
| Codex | Record & Replay skill 系统 | P3 |
| OpenClacky | 16 工具极简 + invoke_skill | P3 |

### 10.2 不能用/不建议抄的东西

| 来源 | 为什么不行 |
|------|-----------|
| CC 全部源码 | Anthropic 专有代码，实现概念可学但代码不可用 |
| CC tree-sitter Bash | 实现工作量巨大（22 validator + AST），先用 regex 够用 |
| ggcode 多 surface | Nexus 目前需聚焦终端体验，以后再展开 |
| ggcode IM 网关 | 同上 |
| Codex encrypted_content | 需要 OpenAI 私有 API 端点 |
