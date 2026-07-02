# Portable AI Harness Workspace — 系统架构草案 v1

## Context

一个放在移动介质(256GB U 盘)上的跨平台 AI 桌面工作台。基于 Electron + TypeScript 全栈，通过统一 Harness 层封装多厂商大模型 API，提供记忆、知识库、工具增强、自我进化能力。

产品定位：不是替代各家模型，而是统一、增强、约束、组织它们。把分散的 AI 使用行为沉淀成可迁移的用户资产。

## 技术栈决策

| 事项 | 选型 | 理由 |
|------|------|------|
| 桌面壳 | Electron 33+ | 生态成熟，256GB U 盘不在乎 bundle 体积 |
| 语言 | TypeScript 5.7+ (strict) | 全栈类型安全 |
| 前端框架 | React 19 + Vite 6 | 最大生态，HMR 快 |
| 状态管理 | Zustand 5 | 按 domain 拆分 store，无 boilerplate |
| UI 组件 | shadcn/ui + Tailwind CSS 4 | 复制即拥有，a11y 好，风格统一 |
| 数据库 | better-sqlite3 | 同步 API，单文件，跨平台 |
| HTTP | Node.js 24 原生 fetch | 零依赖，支持 streaming |
| Markdown | react-markdown + remark-gfm + rehype-highlight | 标准方案 |
| 加密 | Node.js crypto (AES-256-GCM + PBKDF2) | 零第三方依赖 |
| Token 计数 | tiktoken (WASM) | OpenAI 官方 tokenizer |
| 本地 Embedding | @xenova/transformers | WASM，无原生依赖 |
| 测试 | Vitest + Testing Library + Playwright | 现代方案 |
| 文档解析 | pdf-parse + mammoth | 纯 JS / 少原生依赖 |

## 项目目录结构

```
portable-usb/
├── package.json                    # npm workspaces
├── tsconfig.base.json
├── forge.config.ts                 # Electron Forge
│
├── packages/
│   ├── shared/                     # @portable-ai/shared — 所有类型、常量、Zod schema、IPC 通道定义
│   │   └── src/
│   │       ├── types/              # chat.ts, provider.ts, tool.ts, memory.ts, knowledge.ts, skill.ts, config.ts, ipc.ts
│   │       ├── constants/          # providers.ts, defaults.ts, errors.ts
│   │       └── utils/              # tokens.ts, cost.ts, schemas.ts
│   │
│   ├── harness-core/               # @portable-ai/harness-core — Provider Hub + Harness Engine + Tool Runtime + Policy
│   │   └── src/
│   │       ├── engine/             # HarnessEngine.ts, ContextAssembler.ts, Router.ts, ResponseNormalizer.ts
│   │       ├── providers/          # BaseProvider.ts, OpenAI/Anthropic/Gemini/OpenRouter/DeepSeek/Ollama + ProviderFactory.ts
│   │       ├── tools/              # ToolRegistry.ts, ToolExecutor.ts, ToolPermissionManager.ts + builtin/
│   │       └── policy/             # RateLimiter.ts, FallbackManager.ts, UsageTracker.ts
│   │
│   ├── intelligence/               # @portable-ai/intelligence — Memory + Knowledge + Skill/Evolution
│   │   └── src/
│   │       ├── memory/             # MemoryEngine.ts, SessionMemory.ts, ProfileMemory.ts, Summarizer.ts
│   │       ├── knowledge/          # KnowledgeEngine.ts, DocumentImporter.ts, Chunker.ts, Embedder.ts, VectorStore.ts, Retriever.ts
│   │       └── skills/             # SkillEngine.ts, PromptLibrary.ts, SkillGenerator.ts, Recommender.ts
│   │
│   └── storage/                    # @portable-ai/storage — DB + 文件 + 安全
│       └── src/
│           ├── db/                 # Database.ts, migrations/, repositories/
│           ├── files/              # FileStore.ts, PathResolver.ts
│           └── security/           # Vault.ts, CryptoService.ts, MasterKey.ts
│
├── apps/
│   └── desktop/                    # @portable-ai/desktop — Electron 应用
│       └── src/
│           ├── main/               # 主进程: index.ts, windows.ts, ipc/, services/AppService.ts
│           ├── renderer/           # 渲染进程: pages/, components/, hooks/, stores/, lib/ipc.ts
│           └── preload/            # contextBridge 暴露 API
│
└── scripts/                        # dev.ts, build.ts
```

## 核心数据流（Chat Message 端到端）

```
ChatInput → chatStore.sendMessage() → ipc.chat.stream()
  → Main: chat.ipc → HarnessEngine.processStream()
    → ContextAssembler (Skill + Memory + Knowledge + Tools)
    → Router.select() (模型选择 + 降级链)
    → Provider.completeStream()
    → [Tool Calling Loop: ToolExecutor.executeBatch()]
    → ResponseNormalizer
  ← IPC MessageChannel streaming events ←
chatStore → MessageList 渲染
```

### Streaming 事件类型
```typescript
type HarnessStreamEvent =
  | { type: 'text-delta'; content: string }
  | { type: 'tool-call-start'; toolCall: ToolCall }
  | { type: 'tool-result'; result: ToolResult }
  | { type: 'knowledge-citations'; sources: KnowledgeCitation[] }
  | { type: 'needs-confirmation'; toolCall: ToolCall }
  | { type: 'error'; error: HarnessError }
  | { type: 'done'; usage: TokenUsage; cost: number };
```

## 关键架构决策

### 1. Harness Engine 在主进程，Embedding 在独立进程
- Harness Engine 主要是 I/O bound（API 调用），不阻塞主进程
- Embedding 是 CPU bound，fork 到 `utilityProcess` 执行

### 2. Streaming 用 MessageChannel 而非 ipcMain.handle
- Streaming 需要持久双向通道
- MessageChannel 提供干净的 per-conversation 数据流
- 其他 RPC 用 `ipcMain.handle` / `ipcRenderer.invoke`

### 3. 向量检索用 brute-force 而非专用向量数据库
- 个人规模 <100K chunks，Float32Array 余弦相似度 ~50ms
- 避免原生依赖（LanceDB/chromadb 在 USB 上的兼容性问题）
- 升级路径: 启动时构建内存 HNSW 索引并序列化到 SQLite BLOB

### 4. 主密码方案而非仅 OS Keychain
- OS Keychain 是 per-machine 的，与 USB 便携性冲突
- Phase 1: 主密码 + PBKDF2 → AES-256-GCM 加密 vault.enc
- Phase 2: 可选 `safeStorage` 缓存密码，同机器免重复输入

### 5. Zustand 按 domain 拆分 store
- chatStore, providerStore, settingsStore, knowledgeStore, uiStore
- 避免单一巨型 store
- 跨 store 通信在 React 组件层通过 hooks 组合

## USB 存储布局

```
USB_ROOT/PortableAI/
├── PortableAI.exe          # Electron 打包的应用
├── config/
│   ├── settings.json       # 应用设置
│   ├── providers.json      # Provider 配置（不含 key）
│   └── vault.enc           # AES-256-GCM 加密的 API keys
├── data/
│   ├── portable-ai.db      # SQLite（sessions, messages, memory, knowledge, skills, usage_log）
│   └── knowledge/documents/ # 原始导入文档
├── workspace/              # 用户工作区（工具 sandbox 根目录）
├── logs/
└── cache/                  # transformers 模型缓存 + 临时文件
```

## Phase 1 MVP 范围（8 周）

### Phase 1A — 骨架 (Week 1-2)
1. Monorepo 脚手架（npm workspaces, tsconfig, ESLint, Prettier）
2. `@portable-ai/shared` 所有类型定义
3. Electron app 骨架 + React app 骨架 + 布局 Shell

### Phase 1B — 聊天核心 (Week 3-4)
4. `@portable-ai/storage`: Database + migrations + Vault
5. `@portable-ai/harness-core`: BaseProvider + OpenAIProvider + AnthropicProvider + ProviderFactory
6. Router（基本版：仅用户显式选模型）
7. IPC: chat streaming, provider CRUD, vault CRUD
8. UI: ChatWindow, ChatInput, MessageBubble, StreamingText, ModelSelector
9. UI: ProviderManager, ApiKeyDialog
10. Session 持久化

### Phase 1C — 增强 (Week 5-6)
11. `@portable-ai/intelligence`: MemoryEngine（仅会话记忆）
12. KnowledgeEngine（txt/md 导入，API embedding 模式）
13. Tool Runtime（file-read, web-fetch, knowledge-search）
14. ContextAssembler 完整组装
15. UI: KnowledgePage + ToolCallCard

### Phase 1D — 打磨 (Week 7-8)
16. SkillEngine 基础版（手动 Prompt Library）
17. Session 导出（JSON/Markdown）
18. UsageTracker + StatusBar 费用显示
19. 错误处理 / loading / empty states 全 UI 覆盖
20. Electron Forge 打包当前平台

### Phase 2+ 推迟
- 自动路由（任务分类 + 成本优化 + 自动降级）
- 本地 Embedding 模式
- 长期记忆画像 + 跨会话记忆
- 从使用中自动生成 Skill
- Workflow 引擎（多步编排）
- Ollama/DeepSeek/Gemini/OpenRouter providers
- PDF/DOCX 文档导入
- OS Keychain 集成
- 高级 Dashboard（成本分析、用量图表、模型对比）
- 插件系统

## 需要最先实现的 5 个关键文件

1. `packages/shared/src/types/chat.ts` — UnifiedMessage, HarnessStreamEvent 等核心类型，所有模块都依赖
2. `packages/harness-core/src/providers/BaseProvider.ts` — 抽象 Provider 接口，定义所有 Provider 实现的契约
3. `packages/harness-core/src/engine/HarnessEngine.ts` — 中心编排器，最复杂的单文件
4. `packages/storage/src/security/Vault.ts` — API Key 静态加密，安全关键组件
5. `apps/desktop/src/main/ipc/chat.ipc.ts` — Streaming IPC 桥接，主进程与渲染进程的最复杂集成点

## 验证方案

1. `npm run dev` 启动 Electron 应用
2. 配置一个 OpenAI/Anthropic Provider，设置 API Key
3. 创建会话，发送消息，确认流式响应正常
4. 切换模型，确认 Router 工作
5. 导入 txt/md 文档到知识库，确认检索注入
6. 关闭重启应用，确认会话和配置持久化
7. 锁定/解锁 Vault，确认 API keys 加密存储
8. `npm run test` 全部通过（Vitest 单元测试）
9. `npm run make` 打包成功
