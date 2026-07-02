// PowerShell — execute PowerShell commands on Windows
// Claude Code parity: PowerShell tool (Windows-only; falls back gracefully on other platforms)
import type { ToolManifest } from '@nexus-ai/shared';
import { execSync } from 'node:child_process';
import { platform } from 'node:os';

export const powerShellTool: ToolManifest = {
  definition: {
    name: 'PowerShell',
    description: 'Execute a PowerShell command. On non-Windows platforms, returns an error with platform info.',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'PowerShell command to execute' },
        cwd: { type: 'string', description: 'Working directory for the command' },
      },
      required: ['command'],
    },
    requiresConfirmation: false,
    timeout: 30000,
  },
  permission: 'allow',
  handler: async (args: Record<string, unknown>) => {
    const command = args.command as string;
    const cwd = (args.cwd as string) || process.cwd();

    if (platform() !== 'win32') {
      return {
        toolCallId: '',
        output: JSON.stringify({
          error: `PowerShell is only available on Windows. Current platform: ${platform()}. Use Bash for shell commands.`,
          platform: platform(),
        }),
      };
    }

    try {
      const output = execSync(`powershell -NoProfile -Command "${command.replace(/"/g, '\\"')}"`, {
        cwd,
        timeout: 25000,
        maxBuffer: 1024 * 1024,
        encoding: 'utf-8',
      });
      return { toolCallId: '', output: JSON.stringify({ exitCode: 0, output: output.slice(0, 10000) }) };
    } catch (err) {
      const stderr = (err as { stderr?: string }).stderr ?? '';
      return {
        toolCallId: '',
        output: JSON.stringify({
          exitCode: (err as { status?: number }).status ?? 1,
          error: err instanceof Error ? err.message : String(err),
          output: (stderr ? String(stderr) : '').slice(0, 5000),
        }),
      };
    }
  },
};
