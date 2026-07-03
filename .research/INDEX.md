# Nexus Research Index — 开源 AI 编程 Agent 仓库镜像

最后更新: 2026-07-02
总计: 25 个项目，按 GitHub Stars 排序

## 完整清单

| # | 项目 | Stars (approx.) | 语言 | 规模 | Nexus 参考价值 |
|---|------|----------------|------|------|---------------|
| 1 | **openclaw** | 378k | TypeScript | 大 | 个人 Agent 架构，多渠道集成，持久化守护进程 |
| 2 | **hermes-agent** | 200k | Python | 大 | 自改进 Agent，持久记忆 |
| 3 | **claw-code** (Kabeer) | 194k | Python/Rust | 大 | CC 源码泄露后重写，75k+ stars in 2h |
| 4 | **opencode** | 172k | TypeScript/Go | 大 | 75+ provider，Plan/Build 双模式，Scout 子代理 |
| 5 | **gemini-cli** | 105k | TypeScript | 大 | Google 官方，1M token 上下文，免费 1000 req/day |
| 6 | **codex** | 91k | Rust | 大 | OpenAI 官方，60 Rust crates，Apache 2.0 |
| 7 | **OpenHands** | 76k | Python | 大 | Docker 沙箱，72% SWE-bench，$18.8M 融资 |
| 8 | **cline** | 64k | TypeScript | 大 | VS Code 扩展，Plan/Act 工作流，MCP |
| 9 | **learn-claude-code** | 64k | Shell/Python | 中 | "Bash is all you need" — nano 版 CC harness |
| 10 | **Roo-Code** | ~60k | TypeScript | 大 | VS Code agent fork，多模式 |
| 11 | **nanochat** | 55k | Python | 小 | Karpathy 的训练教程 |
| 12 | **aider** | 46k | Python | 大 | Git diff/patch 编辑，map-reduce 仓库搜索 |
| 13 | **goose** | 45k | Rust/TypeScript | 大 | Block/Square，MCP 70+ 扩展，15+ providers |
| 14 | **continue** | ~30k | TypeScript | 大 | VS Code/JetBrains IDE 扩展 |
| 15 | **DeepSeek-TUI** | 8.7k | Rust | 中 | Ratatui TUI，16 并行子代理，思维流渲染 |
| 16 | **claurst** | 10k | Rust | 大 | 完整 CC 逆向工程规范(14 docs)，Ink 渲染分析 |
| 17 | **claudecode** (soongenwong) | 1.1k | Rust | 中 | TUI dashboard，实时 diff 流式渲染 |
| 18 | **pydantic-deepagents** | new | Python | 大 | Live Run Forking，Docker 沙箱，Textual TUI |
| 19 | **bolt.new** | ~20k | TypeScript | 中 | StackBlitz AI web app 生成器 |
| 20 | **positron** | ~5k | TypeScript | 大 | Posit 数据科学 IDE |
| 21 | **CoreCoder** | new | Python(1400行) | 极小 | 教育用蓝图：7 模式提炼自 CC 源码 |
| 22 | **cc-mini** | new | Python(1000行) | 极小 | 极简 harness + AI pet + KAIROS 记忆 |
| 23 | **agentlys-dev** | new | Python | 小 | 多 Agent 协作 |
| 24 | **Openagenticai** | new | Python | 小 | 3 模式 agent (ask/auto/plan) |
| 25 | **awesome-cli-coding-agents** | new | Markdown | 极小 | 终端 AI agent 目录 |

## 按语言分布

```
Rust:       codex, claurst, DeepSeek-TUI, claudecode, goose (partial), claw-code (dev branch)
TypeScript: openclaw, opencode, gemini-cli, cline, Roo-Code, continue, bolt.new, positron
Python:     hermes-agent, OpenHands, aider, pydantic-deepagents, CoreCoder, cc-mini, agentlys-dev, Openagenticai, nanochat, learn-claude-code, claw-code
Go:         opencode (TUI client only)
```

## 总规模

```
25 个项目
~3.5 GB 磁盘
~50万+ 源文件
覆盖 6 种编程语言
Stars 范围: 1000 ~ 378,000
```

## 按 Nexus 需求优先级的阅读顺序

1. **CoreCoder** (1400行 Python) — 先读懂所有模式
2. **cc-mini** (1000行 Python) — 极简 harness 的创造性设计
3. **claurst/spec/** (14 个 Markdown 规范) — 最完整的 CC 架构文档
4. **opencode/packages/opencode/src/tool/** — 工具实现参考
5. **opencode/packages/opencode/src/session/** — 系统提示组装
6. **gemini-cli** — Google 的 TypeScript TUI 实现
7. **codex** — OpenAI 的 Rust 实现
8. **DeepSeek-TUI** — Ratatui TUI 架构
9. **claudecode** — Rust 实时 diff 渲染
10. 其余按需查阅
