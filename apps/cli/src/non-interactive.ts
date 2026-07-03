#!/usr/bin/env node
// Nexus AI — Non-interactive mode for CI/CD pipelines, automation, and one-shot queries
//
// Two modes:
//   1. One-shot:  nexus -p "Explain this code" [--output-format json] [--max-turns 5]
//   2. JSONL pipe: echo '{"message":"fix the bug"}' | NEXUS_NON_INTERACTIVE=1 nexus
//                  cat queries.jsonl | NEXUS_NON_INTERACTIVE=1 nexus
//
// CC parity flags: -p, --print, --output-format, --max-turns, --continue, --resume,
//                  --verbose, --max-budget-usd

import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import { Backend } from './services/backend.js';
import { getResumeManager, MODE_CONFIGS, getFirstStageId, getEffectivePermissionMode, buildModePromptInjection } from '@nexus-ai/core';
import type { SystemMode } from '@nexus-ai/core';
import type { HarnessStreamEvent } from '@nexus-ai/shared';

interface NonInteractiveInput {
  message: string;
  sessionId?: string;
  planMode?: boolean;
}

type OutputEventType =
  | 'start' | 'text' | 'tool-call' | 'tool-result'
  | 'done' | 'error' | 'resume' | 'status';

interface NonInteractiveOutput {
  type: OutputEventType;
  timestamp: string;
  data?: unknown;
}

const MAX_RETRIES = 3;

// ── Parse CLI flags (CC parity) ─────────────────────────────
const { values: flags } = parseArgs({
  options: {
    print: { type: 'string', short: 'p' },
    'output-format': { type: 'string', default: 'stream-json' },
    'max-turns': { type: 'string' },
    continue: { type: 'boolean', default: false },
    resume: { type: 'string' },
    verbose: { type: 'boolean', default: false },
    'max-budget-usd': { type: 'string' },
  },
  strict: false,
  allowPositionals: true,
});

const outputFormat = (flags['output-format'] as string) ?? 'stream-json';
const maxTurns = flags['max-turns'] ? parseInt(flags['max-turns'] as string, 10) : 0;
const continueSession = flags['continue'] === true;
const resumeSessionId = flags['resume'] as string | undefined;
const verbose = flags['verbose'] === true;
const maxBudget = flags['max-budget-usd'] ? parseFloat(flags['max-budget-usd'] as string) : 0;
const oneShotMessage = flags['print'] as string | undefined;

// ── Output helpers ──────────────────────────────────────────

function emit(out: NonInteractiveOutput): void {
  switch (outputFormat) {
    case 'json': {
      // Buffer JSON events, only emit the final 'done' or 'error'
      if (out.type === 'done' || out.type === 'error') {
        process.stdout.write(JSON.stringify(out) + '\n');
      }
      break;
    }
    case 'text': {
      // Human-readable output: only emit text deltas and final status
      if (out.type === 'text' && out.data && typeof out.data === 'object' && 'content' in out.data) {
        process.stdout.write(String((out.data as { content: string }).content));
      } else if (out.type === 'done') {
        const d = out.data as Record<string, unknown> | undefined;
        process.stdout.write('\n');
        if (verbose) {
          process.stderr.write(`[tokens: ${d?.tokens ?? 0}, cost: $${d?.cost ?? 0}, tools: ${d?.toolCalls ?? 0}]\n`);
        }
      } else if (out.type === 'error') {
        const e = out.data as Record<string, unknown> | undefined;
        process.stderr.write(`Error: ${e?.error ?? 'unknown error'}\n`);
      }
      break;
    }
    case 'stream-json':
    default: {
      process.stdout.write(JSON.stringify(out) + '\n');
      break;
    }
  }
}

function debug(msg: string): void {
  if (verbose) process.stderr.write(`[nexus:debug] ${msg}\n`);
}

// ── Core processing ─────────────────────────────────────────

async function processOne(backend: Backend, input: NonInteractiveInput, turnLimit: number): Promise<void> {
  emit({ type: 'start', timestamp: new Date().toISOString(), data: { message: input.message.slice(0, 200), sessionId: backend.activeSessionId } });

  // Switch or resume session if specified
  const targetSid = input.sessionId ?? resumeSessionId;
  if (targetSid && backend.activeSessionId !== targetSid) {
    try {
      backend.switchSession(targetSid);
      emit({ type: 'status', timestamp: new Date().toISOString(), data: { msg: `Resumed session ${targetSid.slice(0, 8)}` } });
    } catch {
      backend.createSession('CI Session');
    }
  }

  let toolCalls = 0;
  let toolErrors = 0;
  let turns = 0;
  let totalCost = 0;
  let lastContent = '';
  const startTime = Date.now();

  for await (const event of backend.chat(input.message, { planMode: input.planMode })) {
    const evt = event as HarnessStreamEvent;

    switch (evt.type) {
      case 'text-delta':
        lastContent = evt.content;
        emit({ type: 'text', timestamp: new Date().toISOString(), data: { content: evt.content } });
        break;
      case 'thinking-delta':
        break;
      case 'tool-call-start':
        toolCalls++;
        turns++;
        emit({ type: 'tool-call', timestamp: new Date().toISOString(), data: { name: evt.toolCall.name, args: evt.toolCall.arguments } });
        // Enforce --max-turns
        if (turnLimit > 0 && turns > turnLimit) {
          emit({ type: 'error', timestamp: new Date().toISOString(), data: { error: `Reached max-turns limit (${turnLimit})`, code: 'MAX_TURNS_EXCEEDED' } });
          return;
        }
        break;
      case 'tool-result':
        if (evt.result?.error) {
          toolErrors++;
          emit({ type: 'tool-result', timestamp: new Date().toISOString(), data: { error: evt.result.error, errorCode: evt.result.errorCode ?? 'EXECUTION_FAILED' } });
        } else {
          const output = evt.result?.output ?? '';
          emit({ type: 'tool-result', timestamp: new Date().toISOString(), data: { output: output.slice(0, 500), truncated: output.length > 500 } });
        }
        break;
      case 'done':
        totalCost = evt.cost ?? 0;
        emit({
          type: 'done',
          timestamp: new Date().toISOString(),
          data: {
            result: lastContent.slice(0, 2000),
            toolCalls,
            toolErrors,
            turns,
            tokens: evt.usage?.totalTokens ?? 0,
            cacheReadTokens: evt.usage?.cacheReadTokens ?? 0,
            cost: totalCost,
            durationMs: Date.now() - startTime,
            sessionId: backend.activeSessionId,
          },
        });
        // Check budget
        if (maxBudget > 0 && totalCost > maxBudget) {
          emit({ type: 'error', timestamp: new Date().toISOString(), data: { error: `Budget exceeded: $${totalCost.toFixed(4)} > $${maxBudget.toFixed(2)}`, code: 'BUDGET_EXCEEDED' } });
          process.exitCode = 1;
        }
        break;
      case 'error':
        emit({ type: 'error', timestamp: new Date().toISOString(), data: { error: evt.error.message, code: evt.error.code, recoverable: evt.error.recoverable } });
        process.exitCode = 1;
        break;
      case 'needs-confirmation':
        emit({ type: 'error', timestamp: new Date().toISOString(), data: { error: 'Blocked on user confirmation for ' + evt.toolCall.name + ' — use planMode for CI or auto-approve' } });
        process.exitCode = 1;
        break;
      case 'execution-degraded':
        emit({ type: 'status', timestamp: new Date().toISOString(), data: { msg: evt.message, errorCount: evt.errorCount, totalCount: evt.totalCount } });
        break;
    }
  }
}

// ── Mode initialization ──────────────────────────────────────

function applyMode(backend: Backend): void {
  const envMode = process.env.NEXUS_MODE as SystemMode | undefined;
  if (!envMode || !MODE_CONFIGS[envMode]) return;
  const config = MODE_CONFIGS[envMode];

  // Non-interactive: skip read-only first stages so the model can
  // write/edit/bash immediately. Interactive mode requires /stage next.
  let stage = getFirstStageId(envMode);
  if (envMode !== 'off') {
    for (const s of config.stages) {
      if (!s.constraints.blockWrites) { stage = s.id; break; }
    }
  }

  (backend as any)._systemMode = envMode;
  (backend as any)._currentStage = stage;
  (backend as any)._modePrompt = buildModePromptInjection(envMode, stage);
  if (backend.toolPermManager) {
    backend.toolPermManager.setMode(getEffectivePermissionMode(envMode, stage));
  }
  // Non-interactive: auto-approve all tool confirmations so the pipeline
  // never blocks waiting for user input that won't arrive.
  backend.engine.setConfirmationHandler({ requestConfirmation: async () => true });
  if (backend.activeProvider) {
    backend.activeProvider.effort = config.thinkingEffort;
    backend.activeProvider.thinkingBudget = config.thinkingBudget;
    backend.saveActive();
  }
  debug(`Mode: ${envMode} | stage: ${stage} | perm: ${getEffectivePermissionMode(envMode, stage)}`);
}

// ── One-shot mode (nexus -p "message") ──────────────────────

async function runOneShot(): Promise<void> {
  const backend = new Backend();
  await backend.initialize();
  applyMode(backend);

  // Handle --continue / --resume
  if (continueSession) {
    const sessions = backend.getSessions?.() ?? [];
    if (sessions.length > 0) {
      backend.switchSession(sessions[sessions.length - 1].id);
      debug(`Resumed last session: ${backend.activeSessionId?.slice(0, 8)}`);
    }
  } else if (resumeSessionId) {
    try {
      backend.switchSession(resumeSessionId);
      debug(`Resumed session: ${resumeSessionId.slice(0, 8)}`);
    } catch {
      debug(`Session ${resumeSessionId.slice(0, 8)} not found, creating new`);
    }
  }

  const input: NonInteractiveInput = {
    message: oneShotMessage!,
    planMode: false,
  };

  let retryCount = 0;
  while (retryCount < MAX_RETRIES) {
    try {
      await processOne(backend, input, maxTurns);
      break;
    } catch (err) {
      retryCount++;
      const msg = err instanceof Error ? err.message : String(err);
      if (retryCount < MAX_RETRIES) {
        debug(`Retry ${retryCount}/${MAX_RETRIES}: ${msg}`);
        await new Promise(r => setTimeout(r, 1000 * retryCount));
      } else {
        emit({ type: 'error', timestamp: new Date().toISOString(), data: { error: msg, retry: retryCount, fatal: true } });
        process.exitCode = 1;
      }
    }
  }

  process.exit(process.exitCode ?? 0);
}

// ── JSONL pipe mode (echo '{"message":"..."}' | NEXUS_NON_INTERACTIVE=1 nexus) ──

async function runJsonlPipe(): Promise<void> {
  const backend = new Backend();

  // Crash recovery check
  const rm = getResumeManager();
  const resumeState = rm.check();
  if ((resumeState?.unfinishedAgentTasks ?? 0) > 0) {
    emit({ type: 'resume', timestamp: new Date().toISOString(), data: { unfinishedAgentTasks: resumeState.unfinishedAgentTasks, lastCheckpointId: resumeState.lastCheckpointId } });
    const restored = rm.resume();
    emit({ type: 'resume', timestamp: new Date().toISOString(), data: { recovered: restored.recovered, lastCheckpointId: restored.lastCheckpointId } });
  }

  await backend.initialize();
  applyMode(backend);

  // Handle --continue / --resume (JSONL)
  if (continueSession) {
    const sessions = backend.getSessions?.() ?? [];
    if (sessions.length > 0) {
      backend.switchSession(sessions[sessions.length - 1].id);
      debug(`Resumed last session: ${backend.activeSessionId?.slice(0, 8)}`);
    }
  } else if (resumeSessionId) {
    try {
      backend.switchSession(resumeSessionId);
      debug(`Resumed session: ${resumeSessionId.slice(0, 8)}`);
    } catch {
      debug(`Session ${resumeSessionId.slice(0, 8)} not found, creating new`);
    }
  }

  // Read stdin line by line (JSONL)
  const rl = createInterface({ input: process.stdin });

  for await (const line of rl) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    let input: NonInteractiveInput;
    try {
      input = JSON.parse(trimmed) as NonInteractiveInput;
    } catch {
      emit({ type: 'error', timestamp: new Date().toISOString(), data: { error: 'Invalid JSON input', input: trimmed.slice(0, 100) } });
      continue;
    }

    if (!input.message) {
      emit({ type: 'error', timestamp: new Date().toISOString(), data: { error: 'Missing "message" field in input' } });
      continue;
    }

    let retryCount = 0;
    while (retryCount < MAX_RETRIES) {
      try {
        await processOne(backend, input, maxTurns);
        break;
      } catch (err) {
        retryCount++;
        const msg = err instanceof Error ? err.message : String(err);
        if (retryCount < MAX_RETRIES) {
          debug(`Retry ${retryCount}/${MAX_RETRIES}: ${msg}`);
          await new Promise(r => setTimeout(r, 1000 * retryCount));
        } else {
          emit({ type: 'error', timestamp: new Date().toISOString(), data: { error: msg, retry: retryCount, fatal: true } });
          process.exitCode = 1;
        }
      }
    }
  }

  rm.cleanup();
  process.exit(process.exitCode ?? 0);
}

// ── Help ─────────────────────────────────────────────────────

function printHelp(): void {
  process.stderr.write(`Nexus AI — Non-interactive mode

Usage:
  nexus -p "message" [flags]              One-shot query
  echo '{"message":"..."}' | NEXUS_NON_INTERACTIVE=1 nexus   JSONL pipe mode

Flags (CC parity):
  -p, --print <message>      One-shot message to process (non-interactive)
  --output-format <fmt>      Output format: text, json, stream-json (default: stream-json)
  --max-turns <N>            Maximum tool-use turns before aborting
  --continue                 Resume the most recent session
  --resume <session-id>      Resume a specific session by ID
  --max-budget-usd <N>       Maximum cost in USD before aborting
  --verbose                  Enable debug logging to stderr

Environment:
  NEXUS_NON_INTERACTIVE=1    Force non-interactive mode (JSONL stdin pipe)

Exit codes: 0 = success, 1 = error
`);
}

// ── Main dispatch ───────────────────────────────────────────

async function main(): Promise<void> {
  if (flags['print'] === undefined && (process.argv.includes('--help') || process.argv.includes('-h'))) {
    printHelp();
    process.exit(0);
  }

  debug(`Output format: ${outputFormat}, max-turns: ${maxTurns || 'unlimited'}, verbose: ${verbose}`);

  if (oneShotMessage) {
    await runOneShot();
  } else {
    await runJsonlPipe();
  }
}

main().catch((err) => {
  emit({ type: 'error', timestamp: new Date().toISOString(), data: { error: `Fatal: ${err instanceof Error ? err.message : String(err)}` } });
  process.exit(1);
});
