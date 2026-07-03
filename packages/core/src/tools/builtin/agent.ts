import type { ToolManifest, ToolResult } from '@nexus-ai/shared';

export const agentTool: ToolManifest = {
  definition: {
    name: 'Agent',
    description:
      'Launch a sub-agent to handle complex tasks. Available types: explore, executor, code-reviewer, plan, debugger, general-purpose, security-reviewer, verifier, tracer, analyst, architect, critic, scientist, designer, writer, git-master, test-engineer, code-simplifier, qa-tester, document-specialist, claude-code-guide, coordinator, fork, bash, research-planner, experiment-operator, result-analyst, numerical-analyst, reproducibility-auditor.',
    parameters: {
      type: 'object',
      properties: {
        description: { type: 'string', description: 'A short (3-5 word) description of the task' },
        prompt: { type: 'string', description: 'The task for the agent to perform' },
        subagent_type: { type: 'string', description: 'The type of specialized agent to use for this task' },
        model: { type: 'string', description: 'Optional model override (sonnet, opus, haiku, fable)' },
        run_in_background: { type: 'boolean', description: 'Set to true to run this agent in the background' },
        isolation: { type: 'string', enum: ['worktree', 'remote'], description: 'Isolation mode for the agent' },
      },
      required: ['description', 'prompt'],
    },
    requiresConfirmation: false,
    timeout: 600_000,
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
