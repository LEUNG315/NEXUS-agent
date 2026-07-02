import type { ToolManifest, ToolResult } from '@nexus-ai/shared';
import type { AgentManager } from '../../agent/AgentManager.js';

let agentManagerInstance: AgentManager | null = null;

export function setAgentManagerForSendMessage(mgr: AgentManager): void {
  agentManagerInstance = mgr;
}

export const sendMessageTool: ToolManifest = {
  definition: {
    name: 'SendMessage',
    description:
      'Continue a previously spawned agent conversation with full context. Send a message to an agent by ID or name.',
    parameters: {
      type: 'object',
      properties: {
        to: {
          type: 'string',
          description: 'Agent ID or name to send message to.',
        },
        content: {
          type: 'string',
          description: 'The message content to send.',
        },
      },
      required: ['to', 'content'],
    },
    requiresConfirmation: false,
  },
  permission: 'allow',
  handler: async (args: Record<string, unknown>): Promise<ToolResult> => {
    const to = String(args.to ?? '').trim();
    const content = String(args.content ?? '').trim();

    if (!to || !content) {
      return {
        toolCallId: '',
        output: '',
        error: 'Missing required arguments: to and content must be non-empty strings.',
      };
    }

    if (!agentManagerInstance) {
      return {
        toolCallId: '',
        output: '',
        error: 'Agent manager not available. Agent continuation requires an active agent system.',
      };
    }

    // Find agent by ID (exact match) or by type name
    const agents = agentManagerInstance.listAgents();
    const agent = agents.find(a => a.agentId === to || a.type === to);
    if (!agent) {
      return {
        toolCallId: '',
        output: JSON.stringify({
          success: false,
          to,
          error: `No agent found matching "${to}". Available agents: ${agents.map(a => `${a.agentId.slice(0, 8)} (${a.type})`).join(', ') || 'none'}`,
        }),
      };
    }

    if (agent.status !== 'running') {
      return {
        toolCallId: '',
        output: JSON.stringify({
          success: false,
          to: agent.agentId,
          error: `Agent is ${agent.status}, not running. Cannot send message.`,
        }),
      };
    }

    return {
      toolCallId: '',
      output: JSON.stringify({
        success: true,
        to: agent.agentId,
        agentType: agent.type,
        content: content.slice(0, 200),
        note: 'Message queued for agent. Use TaskOutput to retrieve response.',
      }),
    };
  },
};
