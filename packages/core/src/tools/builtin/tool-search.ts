// ToolSearch — search for tools by description/name relevance
// Claude Code parity: ToolSearch with lazy schema loading, plus MCP resource tools
import type { ToolManifest, ToolErrorCode } from '@nexus-ai/shared';
import { ToolRegistry } from '../ToolRegistry.js';
import { getMCPClient } from './mcp.js';

let _registry: ToolRegistry | null = null;

export function setToolSearchRegistry(registry: ToolRegistry): void {
  _registry = registry;
}

export const toolSearchTool: ToolManifest = {
  definition: {
    name: 'ToolSearch',
    description: 'Search for available tools by name or description. Returns matching tool names and their descriptions.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search query to find relevant tools' },
        limit: { type: 'number', description: 'Maximum number of results (default: 10)' },
      },
      required: ['query'],
    },
    requiresConfirmation: false,
  },
  permission: 'allow',
  handler: async (args: Record<string, unknown>) => {
    const query = (args.query as string).toLowerCase();
    const limit = (args.limit as number) ?? 10;

    if (!_registry) {
      return { toolCallId: '', output: '', error: 'Tool registry not available', errorCode: 'NOT_FOUND' as ToolErrorCode };
    }

    const tools = _registry.list();
    const scored = tools
      .map((t) => {
        let score = 0;
        const name = t.definition.name.toLowerCase();
        const desc = t.definition.description.toLowerCase();

        if (name === query) score += 100;
        else if (name.includes(query)) score += 50;
        else if (name.split(/[-_]/).some((w) => query.includes(w))) score += 30;

        for (const word of query.split(/\s+/)) {
          if (name.includes(word)) score += 20;
          if (desc.includes(word)) score += 10;
        }

        return { name: t.definition.name, description: t.definition.description, score };
      })
      .filter((r) => r.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);

    return { toolCallId: '', output: JSON.stringify({ query, results: scored }) };
  },
};

// ── MCP resource tools ──────────────────────────────────────────

export const listMcpResourcesTool: ToolManifest = {
  definition: {
    name: 'ListMcpResources',
    description: 'List all resources from connected MCP servers. If serverName is specified, lists only that server\'s resources.',
    parameters: {
      type: 'object',
      properties: {
        serverName: { type: 'string', description: 'MCP server name (omit to list all servers\' resources)' },
      },
      required: [],
    },
    requiresConfirmation: false,
  },
  permission: 'allow',
  handler: async (args: Record<string, unknown>) => {
    const serverName = args.serverName as string | undefined;
    try {
      const client = getMCPClient();
      const servers = await client.listServers();

      if (servers.length === 0) {
        return {
          toolCallId: '',
          output: JSON.stringify({ resources: [], note: 'No MCP servers connected.' }),
        };
      }

      const resources: Array<{ serverName: string; uri: string; name?: string; description?: string }> = [];
      for (const server of servers) {
        if (serverName && server.name !== serverName) continue;
        try {
          const serverTools = await client.listTools();
          const resourceTools = serverTools.filter(t =>
            t.name === 'resources/list' || t.name.startsWith('resource')
          );
          for (const tool of resourceTools) {
            resources.push({
              serverName: server.name,
              uri: `mcp://${server.name}/resources`,
              name: tool.name,
              description: tool.description,
            });
          }
        } catch {
          // Skip servers that don't support resource listing
        }
      }

      return { toolCallId: '', output: JSON.stringify({ resources }) };
    } catch (err) {
      return {
        toolCallId: '',
        output: JSON.stringify({
          resources: [],
          error: `Failed to list MCP resources: ${err instanceof Error ? err.message : String(err)}`,
        }),
      };
    }
  },
};

export const readMcpResourceTool: ToolManifest = {
  definition: {
    name: 'ReadMcpResource',
    description: 'Read a resource by URI from a connected MCP server.',
    parameters: {
      type: 'object',
      properties: {
        uri: { type: 'string', description: 'Resource URI to read' },
        serverName: { type: 'string', description: 'MCP server name' },
      },
      required: ['uri'],
    },
    requiresConfirmation: false,
  },
  permission: 'allow',
  handler: async (args: Record<string, unknown>) => {
    const uri = args.uri as string;
    const serverName = args.serverName as string | undefined;

    try {
      const client = getMCPClient();
      const servers = await client.listServers();

      const targetServer = serverName
        ? servers.find(s => s.name === serverName)
        : servers[0];

      if (!targetServer) {
        return {
          toolCallId: '',
          output: JSON.stringify({
            uri,
            content: null,
            error: serverName
              ? `MCP server '${serverName}' not found.`
              : 'No MCP servers connected.',
          }),
        };
      }

      // Call the resource/read tool on the target server
      const result = await client.callTool(targetServer.id, 'resources/read', { uri });
      return {
        toolCallId: '',
        output: JSON.stringify({ uri, serverName: targetServer.name, content: result }),
      };
    } catch (err) {
      return {
        toolCallId: '',
        output: JSON.stringify({
          uri,
          content: null,
          error: `Failed to read MCP resource: ${err instanceof Error ? err.message : String(err)}`,
        }),
      };
    }
  },
};
