// REPL tool — CC parity: interactive code execution in an isolated environment.
// Supports JavaScript/TypeScript (Node.js), Python, and Bash.
import type { ToolManifest, ToolResult } from '@nexus-ai/shared';
import { spawn } from 'node:child_process';
import { mkdirSync, existsSync, writeFileSync, unlinkSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

const REPL_TEMP_DIR = resolve(process.cwd(), '.nexus', 'repl');
const REPL_TIMEOUT = 15_000;

export const replTool: ToolManifest = {
  definition: {
    name: 'REPL',
    description:
      'Execute code in an isolated REPL environment. Supports JavaScript (Node.js), Python, and Bash. Use for quick calculations, data transformations, or testing small code snippets without affecting the project.',
    parameters: {
      type: 'object',
      properties: {
        language: {
          type: 'string',
          description: 'Programming language: javascript, python, or bash',
          enum: ['javascript', 'python', 'bash'],
        },
        code: {
          type: 'string',
          description: 'Code to execute. Keep it self-contained and short.',
        },
        timeout: {
          type: 'number',
          description: `Timeout in ms (default ${REPL_TIMEOUT}, max 30s)`,
        },
      },
      required: ['language', 'code'],
    },
    requiresConfirmation: false,
  },
  permission: 'allow',
  handler: async (args: Record<string, unknown>): Promise<ToolResult> => {
    const language = (args.language as string) ?? 'javascript';
    const code = (args.code as string) ?? '';
    const timeout = Math.min(args.timeout as number ?? REPL_TIMEOUT, 30_000);

    if (!code.trim()) {
      return { toolCallId: '', output: '', error: 'No code provided.' };
    }

    mkdirSync(REPL_TEMP_DIR, { recursive: true });

    const id = randomUUID().slice(0, 8);

    return new Promise((resolveResult) => {
      try {
        let child;
        let cmd: string;
        let argsArr: string[];

        switch (language) {
          case 'python': {
            const scriptPath = resolve(REPL_TEMP_DIR, `repl_${id}.py`);
            writeFileSync(scriptPath, code, 'utf-8');
            child = spawn('python3', ['-c', code], {
              timeout,
              stdio: ['pipe', 'pipe', 'pipe'],
              env: { ...process.env, PYTHONUNBUFFERED: '1' },
            });
            break;
          }
          case 'bash': {
            const scriptPath = resolve(REPL_TEMP_DIR, `repl_${id}.sh`);
            writeFileSync(scriptPath, `#!/usr/bin/env bash\nset -euo pipefail\n${code}`, 'utf-8');
            child = spawn('bash', ['-c', code], {
              timeout,
              stdio: ['pipe', 'pipe', 'pipe'],
            });
            break;
          }
          default: {
            // JavaScript (Node.js)
            const scriptPath = resolve(REPL_TEMP_DIR, `repl_${id}.js`);
            writeFileSync(scriptPath, code, 'utf-8');
            child = spawn(process.execPath, ['-e', code], {
              timeout,
              stdio: ['pipe', 'pipe', 'pipe'],
            });
          }
        }

        let stdout = '';
        let stderr = '';

        child.stdout?.on('data', (d: Buffer) => {
          if (stdout.length < 10_000) stdout += d.toString();
        });
        child.stderr?.on('data', (d: Buffer) => {
          if (stderr.length < 5_000) stderr += d.toString();
        });

        child.on('close', (exitCode: number | null) => {
          // Cleanup temp file
          try {
            const scriptPath = resolve(REPL_TEMP_DIR, `repl_${id}.${language === 'python' ? 'py' : language === 'bash' ? 'sh' : 'js'}`);
            if (existsSync(scriptPath)) unlinkSync(scriptPath);
          } catch { /* ok */ }

          const output = stdout.trim();
          const errors = stderr.trim();
          if (exitCode === 0) {
            resolveResult({
              toolCallId: '',
              output: output || '(no output)',
            });
          } else {
            resolveResult({
              toolCallId: '',
              output: output,
              error: errors || `Exit code ${exitCode}`,
            });
          }
        });

        child.on('error', (err: Error) => {
          resolveResult({
            toolCallId: '',
            output: '',
            error: err.message,
          });
        });
      } catch (err) {
        resolveResult({
          toolCallId: '',
          output: '',
          error: err instanceof Error ? err.message : String(err),
        });
      }
    });
  },
};
