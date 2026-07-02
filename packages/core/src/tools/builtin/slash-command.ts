import type { ToolManifest, ToolResult } from '@nexus-ai/shared';

let slashHandler: ((cmd: string) => Promise<string>) | null = null;

export function setSlashCommandHandler(handler: (cmd: string) => Promise<string>): void {
  slashHandler = handler;
}

export const slashCommandTool: ToolManifest = {
  definition: {
    name: 'SlashCommand',
    description: 'Invoke a slash command (e.g., /clear, /compact, /context, /diff, /help). Use this when the user asks you to run a specific slash command. Returns the result of the command.',
    parameters: {
      type: 'object',
      properties: {
        command: {
          type: 'string',
          description: 'The full slash command to run, e.g. "/clear" or "/compact save tokens".',
        },
      },
      required: ['command'],
    },
    requiresConfirmation: true,
    timeout: 15000,
  },
  permission: 'ask-user',
  handler: async (args: Record<string, unknown>): Promise<ToolResult> => {
    const command = String(args.command ?? '');
    if (!command) return { toolCallId: '', output: '', error: 'command is required' };
    if (!slashHandler) return { toolCallId: '', output: '', error: 'SlashCommand handler not configured.' };
    try {
      const result = await slashHandler(command);
      return { toolCallId: '', output: result };
    } catch (e: any) {
      return { toolCallId: '', output: '', error: `SlashCommand error: ${e.message}` };
    }
  },
};
