# Nexus AI — 对标优化路线图

> 基于 Claude Code + OMC、Codex + OMX、OpenCode、Cursor、开源替代品（OpenClacky、keen-code、ggcode、claude-code.js、MiMo Code、Goose、Aider、Cline）的深度调研，以及 Claude Code 泄露源码分析和 OMC 源码实测。

最后更新：2026-06-30

> 关联文档: [完整架构规划案](./architecture-plan.md) | [可执行实现计划](./implementation-plan.md) | [完成度跟踪报告](./completion-report.md)

---

## 一、竞品洞察摘要

### Claude Code（泄露 TS 源码，2026-03 npm）
- **4 层渐进压缩**：Snip → Deduplicate → Collapse → Summarize，自动恢复最近 5 个编辑的文件
- **工具预执行**：模型还在生成时已启动读文件，I/O 延迟隐藏在生成窗口内
- **66+ 工具**：读并行、写串行；5 层 tree-sitter Bash AST 安全分析（22 验证器）
- **9 阶段并行启动**：约 235ms 关键路径
- **7 层 system prompt 注入**：Output Styles / CLAUDE.md / Slash Commands / Skills / Sub-Agents / Auto Memory / Tool Definitions
- **3 种多 agent 模式**：Sub-agent / Coordinator（纯指挥）/ Swarm（P2P + worktree 隔离）

### OMC（oh-my-claudecode，本机实测）
- 19 种 agent，XML 结构化 prompt，每 agent 含 Role/Why/Success_Criteria/Constraints/Failure_Modes
- 8 个生命周期 hook：UserPromptSubmit / SessionStart / PreToolUse / PostToolUse / SubagentStart/Stop / PreCompact / Stop
- 36 个 skill，关键词自动触发
- 执行脊椎：autopilot → ralplan → ultrawork → ralph → ultragoal（五级 gating）
- Team 模式：tmux 多 worker + worktree + 消息邮箱
- 70 行 CLAUDE.md，全部 XML 包裹

### Codex CLI + OMX
- 3 个 surface 统一引擎（CLI/Cloud/IDE），Apache 2.0 开源
- Prefix-preserving 缓存：静态前缀 + 动态后缀，缓存命中使采样从 O(n²)→O(n)
- 自动 compact + encrypted_content：透明上下文压缩
- Record & Replay：工作流录制成 skill
- OMX 32+ agent，auto model routing，fail-closed team execution

### OpenCode（MIT，~180K stars）
- **Plan/Build 双模式**：Tab 切换，Plan 只读，Build 全权限。首次通过率 +40%
- **隔离子 agent 上下文窗口**：每个子 agent 只有窄任务，主 agent 不污染——最值得抄的架构模式
- 75+ provider，regex 权限规则，checkpoint 恢复

### 开源替代品亮点
- **keen-code — TurnMemory**：每轮结束丢弃原始 tool trace，只保留 mutation + failure。信号密度极高
- **OpenClacky — 16 工具极简**：Insert-then-Compress 缓存（~100% 命中率），idle 自动压缩
- **ggcode — 多 surface 展开**：TUI/Desktop/Mobile/Web + gRPC plugin + A2A mesh

---

## 二、八维对标得分（当前 → 目标）

| # | 维度 | 现状 | 目标 |
|---|------|------|------|
| 1 | 首轮理解 | ⭐⭐ | ⭐⭐⭐⭐ |
| 2 | 长对话稳定性 | ⭐⭐ | ⭐⭐⭐⭐ |
| 3 | 复杂任务拆解 | ⭐⭐ | ⭐⭐⭐⭐ |
| 4 | 输出质量稳定性 | ⭐⭐⭐ | ⭐⭐⭐⭐ |
| 5 | 工具/知识调用质量 | ⭐⭐⭐⭐ | ⭐⭐⭐⭐⭐ |
| 6 | 产品交互顺滑度 | ⭐⭐ | ⭐⭐⭐⭐⭐ |
| 7 | 失败兜底 | ⭐⭐⭐ | ⭐⭐⭐⭐ |
| 8 | 用户复用价值 | ⭐⭐ | ⭐⭐⭐⭐ |

---

## 三、实施路线

### Phase 1：灵魂注入 — System Prompt 分层 + Agent Prompt 重写

**目标**：让模型"知道自己是谁"，不再像通用聊天 AI

| 任务 | 文件 | 借鉴 | 工作量 |
|------|------|------|--------|
| 新建 `SystemPromptBuilder` | `packages/core/src/engine/SystemPrompt.ts` | CC 7 层注入 + OMC XML 结构 | 中 |
| 5 层 prompt 注入管线 | 同上 | Base → CLAUDE.md → Skill → Memory → Tools | 中 |
| 重写 19 个 agent prompt | `packages/core/src/agent/prompts/*.md` | OMC executor/architect/code-reviewer 模式 | 大 |
| CLAUDE.md 多源加载 | `apps/cli/src/services/backend.ts` | CC 4 层优先级（User→Project→Rules→Auto） | 小 |
| `/init` 生成 `.nexus/CLAUDE.md` | 已有，需增强 | CC /init 模式 | 小 |

### Phase 2：交互革命 — 内联 TUI 模式

**目标**：保留原生终端 scrollback、搜索、选择，不再"全屏霸占"

| 任务 | 文件 | 借鉴 | 工作量 |
|------|------|------|--------|
| 输出层改写为 stdout 直写 | `apps/cli/src/app.tsx` | 所有主流工具的 inline 模式 | 大 |
| Ink 只管理输入行 + 状态栏 | 同上 | CC TUI 架构 | 中 |
| 输入行增强：多行输入、语法高亮 | 同上 | tui-textarea | 中 |
| 输出 markdown 渲染为 ANSI | `apps/cli/src/services/highlight.ts` | 已有，需增强 | 小 |

### Phase 3：任务拆解 — Plan/Build 双模式 + Agent 隔离

**目标**：复杂任务不再一次性全扔给模型

| 任务 | 文件 | 借鉴 | 工作量 |
|------|------|------|--------|
| Plan/Build 双模式 Tab 切换 | `apps/cli/src/app.tsx` | OpenCode | 中 |
| Plan 模式限制只读工具 | `packages/core/src/tools/ToolPermissionManager.ts` | OpenCode | 小 |
| Agent 隔离子上下文 | `packages/core/src/agent/AgentManager.ts` | OpenCode | 中 |
| Workflow gating | `packages/core/src/workflow/WorkflowEngine.ts` | OMC 执行脊椎 | 中 |

### Phase 4：稳定性 — 上下文压缩 + 缓存优化

**目标**：长对话不炸，token 费用可控

| 任务 | 文件 | 借鉴 | 工作量 |
|------|------|------|--------|
| ContextAssembler 加 Deduplicate 层 | `packages/core/src/engine/ContextAssembler.ts` | CC 4 层压缩 | 小 |
| 自动 compact（90% context 时触发） | 同上 + backend.ts | CC + Codex | 小 |
| Prefix-preserving prompt cache 结构 | `packages/core/src/engine/SystemPrompt.ts` | Codex + Anthropic API | 中 |
| TurnMemory 模式（只保留 mutation+failure） | `packages/intelligence/src/memory/` | keen-code | 中 |

### Phase 5：工具 — 读写并行 + Bash 安全升级

**目标**：工具执行更快、更安全

| 任务 | 文件 | 借鉴 | 工作量 |
|------|------|------|--------|
| 读工具并行执行 | `packages/core/src/engine/HarnessEngine.ts` | CC partition algorithm | 小 |
| Bash AST 安全分析 | `packages/core/src/security/` | CC tree-sitter | 大 |
| 权限 regex 规则 | `packages/core/src/tools/ToolPermissionManager.ts` | OpenCode | 小 |
| 持久 shell 进程 | `packages/core/src/tools/shell/` | CC | 中 |

### Phase 6：增量价值 — Record & Replay + 记忆改进

| 任务 | 文件 | 借鉴 | 工作量 |
|------|------|------|--------|
| `/record` record & replay | `apps/cli/src/` | Codex | 中 |
| auto-dream 后台记忆清理 | `packages/memory/src/memory/` | CC | 小 |
| Auto model fallback | `packages/core/src/engine/HarnessEngine.ts` | CC | 小 |

---

## 四、执行顺序

```
Phase 1 (灵魂) → Phase 3 (拆解) → Phase 2 (交互) → Phase 4 (稳定) → Phase 5 (工具) → Phase 6 (增值)
    ↓                ↓                ↓                ↓                ↓                ↓
  第一优先级        第二优先级        第三优先级         质量保障         性能兜底         长期壁垒
```

建议明天开始从 Phase 1 做起。每个 Phase 做完立即 `nexus` 实测验证。
