# Nexus AI — Project Instructions

## Changelog
**Every code change must be logged** in `CHANGELOG.md` under the current date. Format:
- `### Fixed` — bug fixes
- `### Added` — new features
- `### Changed` — modifications to existing behavior
- `### Infrastructure` — repo, CI, tooling

Each entry: one line describing what changed and why. No need to repeat what the code already says.

## Architecture Summary

Nexus implements a 15-phase architecture spanning 5 packages:

```
packages/
├── core/        Engine, agents, evolution, tools, security, policy
├── shared/      Types, IPC channels, constants
├── sandbox/     Docker runtime, Git snapshots, circuit breakers, HITL gateway
├── rag/         KnowledgeBus, 4-layer memory, AST parsing, formula atomization
├── memory/      Embedding, vector store, retrieval, skills, session memory
└── storage/     SQLite persistence, vault, repositories

apps/
├── cli/         Ink React TUI — primary interface (22 commands, sessions, modes, agents)
└── desktop/     Electron app — chat, dashboard, triple-panel streaming, IDE integration
```

### Key subsystems

| Layer | Phase | Components |
|-------|:-----:|-----------|
| Engine | 1,4,5,6 | HarnessEngine (streaming, retry, fallback), ContextAssembler, Compressor, ModeSystem |
| RAG | 2,3 | KnowledgeBus, HybridRetriever, ASTParser, FormulaAtomizer, 4-tier Memory |
| Tools | 7 | 22 built-in tools, 10 slash commands, completion engine |
| Mode | 8 | 4 modes (off/quick/deep/research), tool allowlists, model tier binding, stage sensors |
| Sandbox | 9 | Docker isolation, Git snapshots, TestRunner sensor, NumericalWatchdog, CircuitBreaker, HITL |
| Agents | 10 | 29 agent types, AgentDispatcher (DAG), ParallelCluster, TheoryAgent, RetrospectiveAgent, ExpertPanel |
| Evolution | 11,12 | ExperienceCollector, LessonGenerator, PolicyUpdater, ToolGeneration, 4 closed-loops (Code/Experiment/Knowledge/Evolution) |
| Desktop | 13 | IDE integration (Unix socket/TCP), Dashboard (Evolution + Memory), Triple-panel streaming |
| Observability | 14 | Prometheus metrics server, Health/Readyz endpoints, DriftDetector |

### Test matrix

| Layer | Questions | Status |
|-------|:--------:|--------|
| A (basic) | 10 | 10/10 |
| B (medium) | 10 | pending re-run |
| C (tool) | 10 | 10/10 |
| D (science) | 8 | pending re-run |
| E (multi) | 5 | pending re-run |

## Build
- Shared types: `npx tsc -p packages/shared/tsconfig.json`
- Core: `npx tsc -p packages/core/tsconfig.json`
- CLI: `npx tsc -p apps/cli/tsconfig.json`
- Dist must be rebuilt after any source change before testing with the `nexus` CLI.
- `apps/cli/bin/nexus` is the shell entry point; it `cd`s to nexus root but preserves user CWD in `NEXUS_WORKSPACE`.

## Tests
- Run: `npx vitest run` from repo root
- New tests: `packages/core/src/evolution/closed-loop.test.ts` — E2E pipeline verification
- Regression runner: `./runner.sh --all-layers`
- C-layer: 10/10 (DeepSeek tool role validation — must not inject messages into tool message stream)
