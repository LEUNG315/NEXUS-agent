import type { ToolManifest, ToolResult } from '@nexus-ai/shared';

export const agentTool: ToolManifest = {
  definition: {
    name: 'agent',
    description:
      'Launch a sub-agent to handle complex tasks. Available types: explore (codebase search), executor (implementation), code-reviewer (review code), plan (design plans), debugger (debug issues), general-purpose (any task).',
    parameters: {
      type: 'object',
      properties: {
        type: {
          type: 'string',
          enum: ['explore', 'executor', 'code-reviewer', 'plan', 'debugger', 'general-purpose'],
          description: 'The type of agent to spawn',
        },
        prompt: { type: 'string', description: 'The task for the agent' },
        model: { type: 'string', description: 'Optional model override' },
        runInBackground: { type: 'boolean', description: 'Run in background' },
      },
      required: ['type', 'prompt'],
    },
    requiresConfirmation: false,
    timeout: 300000,
  },
  permission: 'allow',
  handler: async (_args: Record<string, unknown>): Promise<ToolResult> => {
    // The agent tool is handled at a higher level by AgentManager.spawn()
    // When invoked as a tool, the caller collects the full output.
    // The HarnessEngine will call AgentManager through the backend layer.
    return {
      toolCallId: '',
      output: JSON.stringify({
        note: 'Agent tool invoked. Full agent output will be streamed separately.',
        type: _args.type,
        prompt: _args.prompt,
        runInBackground: _args.runInBackground ?? false,
      }),
    };
  },
};
