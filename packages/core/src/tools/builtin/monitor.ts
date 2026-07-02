import { spawn } from 'node:child_process';
import type { ToolManifest, ToolResult } from '@nexus-ai/shared';

const MONITOR_TIMEOUT_MS = 30_000;

export const monitorTool: ToolManifest = {
  definition: {
    name: 'Monitor',
    description:
      'Monitors background command output line by line. Spawns a shell command, collects stdout and stderr, and returns the full output (capped at 10,000 characters). Times out after 30 seconds.',
    parameters: {
      type: 'object',
      properties: {
        command: {
          type: 'string',
          description: 'The shell command to monitor.',
        },
        cwd: {
          type: 'string',
          description: 'Working directory for the command. Defaults to the current process working directory.',
        },
      },
      required: ['command'],
    },
    requiresConfirmation: false,
    timeout: MONITOR_TIMEOUT_MS,
  },
  permission: 'allow',
  handler: async (args: Record<string, unknown>): Promise<ToolResult> => {
    const command = String(args.command ?? '');

    if (!command) {
      return {
        toolCallId: '',
        output: '',
        error: 'Missing required argument: command',
      };
    }

    const cwd = (args.cwd as string) || process.cwd();

    return new Promise((resolve) => {
      const child = spawn(command, [], { shell: true, cwd });

      let output = '';
      child.stdout?.on('data', (data: Buffer) => {
        output += data.toString();
      });
      child.stderr?.on('data', (data: Buffer) => {
        output += data.toString();
      });

      const timeout = setTimeout(() => {
        child.kill();
        resolve({
          toolCallId: '',
          output: JSON.stringify({
            error: 'Monitor timed out after 30s',
            output: output.slice(0, 10000),
          }),
        });
      }, MONITOR_TIMEOUT_MS);

      child.on('close', (code: number | null) => {
        clearTimeout(timeout);
        resolve({
          toolCallId: '',
          output: JSON.stringify({
            exitCode: code,
            output: output.slice(0, 10000),
          }),
        });
      });

      child.on('error', (err: Error) => {
        clearTimeout(timeout);
        resolve({
          toolCallId: '',
          output: JSON.stringify({ error: err.message }),
        });
      });
    });
  },
};
