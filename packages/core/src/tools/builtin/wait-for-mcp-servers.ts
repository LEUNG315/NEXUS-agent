import type { ToolManifest, ToolResult } from '@nexus-ai/shared';
import { getMCPClient } from './mcp.js';

export const waitForMcpServersTool: ToolManifest = {
  definition: {
    name: 'wait-for-mcp-servers',
    description:
      'Wait for one or more MCP servers to be connected and ready. Polls every 500ms until all servers are available or a timeout is reached (default 30s).',
    parameters: {
      type: 'object',
      properties: {
        timeout: {
          type: 'number',
          description: 'Maximum time to wait in milliseconds (default: 30000).',
        },
        serverNames: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional list of server names to wait for. If omitted, waits for at least one server to connect.',
        },
      },
      required: [],
    },
    requiresConfirmation: false,
    timeout: 60000,
  },
  permission: 'allow',
  handler: async (args: Record<string, unknown>): Promise<ToolResult> => {
    const timeoutMs = (args.timeout as number) ?? 30000;
    const serverNames = Array.isArray(args.serverNames) ? args.serverNames.map(String) : undefined;

    const client = getMCPClient();
    const startTime = Date.now();
    const pollInterval = 500;

    while (Date.now() - startTime < timeoutMs) {
      try {
        const servers = await client.listServers();
        const connectedNames = servers.filter(s => s.enabled !== false).map(s => s.name);

        if (serverNames && serverNames.length > 0) {
          const allReady = serverNames.every(name => connectedNames.includes(name));
          if (allReady) {
            return {
              toolCallId: '',
              output: JSON.stringify({
                success: true,
                connected: connectedNames,
                waited: Date.now() - startTime,
              }),
            };
          }
        } else if (connectedNames.length > 0) {
          return {
            toolCallId: '',
            output: JSON.stringify({
              success: true,
              connected: connectedNames,
              waited: Date.now() - startTime,
            }),
          };
        }
      } catch {
        // Servers not yet available, keep polling
      }

      await new Promise(resolve => setTimeout(resolve, pollInterval));
    }

    return {
      toolCallId: '',
      output: JSON.stringify({
        success: false,
        error: `Timed out after ${timeoutMs}ms waiting for MCP servers.`,
        expectedServers: serverNames ?? 'any',
      }),
    };
  },
};
