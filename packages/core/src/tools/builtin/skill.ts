import type { ToolManifest, ToolResult } from '@nexus-ai/shared';

let skillInvoker: ((skillId: string, args: Record<string, unknown>) => Promise<string>) | null = null;

export function setSkillInvoker(invoker: (skillId: string, args: Record<string, unknown>) => Promise<string>): void {
  skillInvoker = invoker;
}

export const skillTool: ToolManifest = {
  definition: {
    name: 'Skill',
    description: 'Invoke a skill by name. Skills are specialized capabilities. Use /skills first to see available skills. Common skills: code-review, security-review.',
    parameters: {
      type: 'object',
      properties: {
        skill: {
          type: 'string',
          description: 'The name of the skill to invoke (e.g., "code-review", "security-review").',
        },
        args: {
          type: 'string',
          description: 'Optional arguments to pass to the skill.',
        },
      },
      required: ['skill'],
    },
    requiresConfirmation: true,
    timeout: 15000,
  },
  permission: 'ask-user',
  handler: async (args: Record<string, unknown>): Promise<ToolResult> => {
    const skillId = String(args.skill ?? '');
    if (!skillId) return { toolCallId: '', output: '', error: 'skill is required' };
    if (!skillInvoker) return { toolCallId: '', output: '', error: 'Skill invoker not configured.' };
    try {
      const result = await skillInvoker(skillId, args as Record<string, unknown>);
      return { toolCallId: '', output: result };
    } catch (e: any) {
      return { toolCallId: '', output: '', error: `Skill error: ${e.message}` };
    }
  },
};
