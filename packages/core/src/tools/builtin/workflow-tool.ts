// @ts-nocheck
// Workflow tool — CC parity: agent-callable multi-agent orchestration.
// Wraps WorkflowEngine into a ToolManifest so the model can invoke multi-agent workflows.
import type { ToolManifest, ToolResult } from '@nexus-ai/shared';
import { WorkflowEngine } from '../workflow/WorkflowEngine.js';
import type { TokenBudget } from '../workflow/WorkflowEngine.js';

export function createWorkflowTool(getWorkflowEngine: () => WorkflowEngine): ToolManifest {
  return {
    definition: {
      name: 'Workflow',
      description:
        'Execute a multi-agent workflow script. Use to orchestrate parallel sub-agents for large-scale tasks. The script defines phases of work using agent(), parallel(), and pipeline() functions. Use for reviews, audits, migrations, research sweeps, and any task that benefits from parallel decomposition.',
      parameters: {
        type: 'object',
        properties: {
          script: {
            type: 'string',
            description: 'Self-contained workflow script beginning with `export const meta = { name, description, phases }`. Use agent()/parallel()/pipeline()/phase() to define work. Pass arrays/objects as JSON.',
          },
          args: {
            description: 'Optional arguments passed to the script as the `args` global.',
          },
          scriptPath: {
            type: 'string',
            description: 'Path to a workflow script file on disk. Takes precedence over script.',
          },
          description: {
            type: 'string',
            description: 'One-line description of what this workflow does (shown in progress UI).',
          },
        },
        required: ['description'],
      },
      requiresConfirmation: true,
      timeout: 120_000,
    },
    permission: 'ask-user',
    handler: async (args: Record<string, unknown>): Promise<ToolResult> => {
      const engine = getWorkflowEngine();
      const description = (args.description as string) ?? 'Workflow execution';
      const scriptPath = args.scriptPath as string | undefined;
      const script = args.script as string | undefined;
      const workflowArgs = args.args;

      try {
        let result: unknown;
        if (scriptPath) {
          result = await engine.executeFromFile(scriptPath, workflowArgs);
        } else if (script) {
          result = await engine.executeScript(script, workflowArgs);
        } else {
          return { toolCallId: '', output: '', error: 'Either script or scriptPath is required.' };
        }

        return {
          toolCallId: '',
          output: typeof result === 'string' ? result : JSON.stringify(result, null, 2),
        };
      } catch (err) {
        return {
          toolCallId: '',
          output: '',
          error: `Workflow failed: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
    },
  };
}
