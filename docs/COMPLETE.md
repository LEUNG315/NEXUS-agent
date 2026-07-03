# Nexus v1 — 完成文档

> 最后更新: 2026-07-03 | 分支: main | 提交: 8960dbf

---

## 快速启动

```bash
cd /home/leung/Projects/nexus
npx tsc -p packages/shared/tsconfig.json
npx tsc -p packages/core/tsconfig.json
npx tsc -p apps/cli/tsconfig.json
./apps/cli/bin/nexus
```

运行测试:
```bash
npx vitest run --root .                          # 1120 单元测试
bash .research/test-runner/runner.sh --layer C   # C 层 10 题
```

添加新 provider:
```
/add-provider
→ 输入 URL (如 https://api.deepseek.com)
→ 输入 API key
→ 输入标签
→ 上下键选类型，Enter 确认
```

切换模型: `/switch` 或 `/model`

---

## 关键文件

```
packages/core/src/engine/HarnessEngine.ts    # 核心引擎 (820行)
packages/core/src/engine/SystemPrompt.ts     # 系统提示词 (40KB, 影响所有对话)
packages/core/src/engine/ModeSystem.ts       # 4档模式 + 阶段流水线
packages/core/src/providers/DeepSeekProvider.ts  # DeepSeek 专有修复层
packages/shared/src/types/provider.ts        # 模型定价类型
apps/cli/src/app.tsx                         # TUI 主程序 (~1900行)
apps/cli/src/services/backend.ts             # 后端服务层
apps/cli/src/services/ansi.ts               # 终端输出工具
packages/core/src/evolution/                 # 进化闭环 (4个)
packages/core/src/agent/                     # Agent Federation
packages/sandbox/src/                        # 沙盒层
packages/rag/src/                            # RAG + 四层记忆
```

## 架构速览

```
apps/cli (Ink React TUI) → Backend → HarnessEngine → Provider → API
                                ↓           ↓
                          ToolRegistry   22 built-in tools
                          AgentManager   29 agent types
                          Evolution     4 closed-loops
                          Sandbox       Docker + Git + CircuitBreaker
                          RAG           4-tier Memory + KnowledgeBus
```

## 命令清单 (22个)

`/help` `/init` `/compact` `/clear` `/config` `/model` `/permissions` `/rename` `/diff` `/btw` `/background` `/mode` `/stage` `/agents` `/evolution` `/metrics` `/health` `/memory` `/tools` `/sessions` `/rules` `/todo`

## 12 个引擎防护模块

ContextCompressor · messageSnapshotIndex · roundCallHistory · roundToolNames · all-failed guard · partial-failure reminder · no-op fingerprint · velocity stall · adaptiveMaxRounds · roundLatencies · context overflow halving · Retry-After parsing

## 已知问题

| 问题 | 状态 |
|------|:--:|
| B/A 层 DeepSeek 通过率低 (max-turns/模型脑抽) | 换模型可解决 |
| 系统提示词 40KB 偏大 (首轮 9K+ input tokens) | 待精简 |
| Node.js v24 Undici 不接受 http.Agent dispatcher | 已删除 SharedAgent |
| 外部定价来源 (OpenRouter) 不可达时 cost 显示 $0.0000 | 不影响功能 |

## 注意

- `.nexus/` 目录下有 SQLite 数据库和加密 vault，不要删除
- 切换 provider 用 `/switch`，不是直接改 active.json
- DeepSeek 的 tool role validation 比 OpenAI 严格，路径别名修复 (`filePath`, `file_path`, `web_fetch`) 在 tool 层和 provider 层有双重保护
- 如果对话卡住，按 Ctrl+C 退出重进，通常是 API 网关波动
