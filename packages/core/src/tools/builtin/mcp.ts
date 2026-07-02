import type { ToolManifest, ToolResult } from '@nexus-ai/shared';
import { MCPClient } from '../../mcp/MCPClient.js';
import { getAuditLogger } from '../../security/AuditLogger.js';

let clientInstance: MCPClient | null = null;

export function getMCPClient(): MCPClient {
  if (!clientInstance) {
    clientInstance = new MCPClient();
  }
  return clientInstance;
}

export function setMCPClient(client: MCPClient): void {
  clientInstance = client;
}

export const mcpAddServerTool: ToolManifest = {
  definition: {
    name: 'mcp-add-server',
    description: 'Add a new MCP server configuration. Supports stdio (command+args) and HTTP (url) transports.',
    parameters: {
      type: 'object',
      properties: {
        name: {
          type: 'string',
          description: 'A name for the MCP server.',
        },
        command: {
          type: 'string',
          description: 'The command to start the MCP server process (stdio), or an HTTP URL.',
        },
        args: {
          type: 'array',
          description: 'Array of arguments for the command.',
        },
        transport: {
          type: 'string',
          description: 'Transport type: "stdio" (default) or "http".',
        },
      },
      required: ['name', 'command'],
    },
    requiresConfirmation: true,
  },
  permission: 'ask-user',
  handler: async (args: Record<string, unknown>): Promise<ToolResult> => {
    const name = String(args.name ?? '').trim();
    const command = String(args.command ?? '').trim();

    if (!name || !command) {
      return {
        toolCallId: '',
        output: '',
        error: 'Missing required arguments: name, command are required.',
        errorCode: 'INVALID_ARGS',
      };
    }

    const cmdArgs: string[] = Array.isArray(args.args) ? args.args.map(String) : [];
    const transport = String(args.transport ?? '').toLowerCase();

    try {
      const client = getMCPClient();

      // If transport is explicitly http, use the HTTP config object path
      if (transport === 'http' || command.startsWith('http://') || command.startsWith('https://')) {
        const config = await client.addServer(name, {
          transport: 'http',
          baseUrl: command,
        });
        return { toolCallId: '', output: JSON.stringify({ server: name, transport: 'http', url: command, config }) };
      }

      const config = await client.addServer(name, command, cmdArgs);
      return { toolCallId: '', output: JSON.stringify(config) };
    } catch (err) {
      return {
        toolCallId: '',
        output: '',
        error: `Failed to add MCP server: ${err instanceof Error ? err.message : String(err)}`,
        errorCode: 'EXECUTION_FAILED',
      };
    }
  },
};

export const mcpListServersTool: ToolManifest = {
  definition: {
    name: 'mcp-list-servers',
    description: 'List all configured MCP servers.',
    parameters: {
      type: 'object',
      properties: {},
      required: [],
    },
    requiresConfirmation: true,
  },
  permission: 'ask-user',
  handler: async (_args: Record<string, unknown>): Promise<ToolResult> => {
    try {
      const client = getMCPClient();
      const servers = await client.listServers();

      return {
        toolCallId: '',
        output: JSON.stringify(servers),
      };
    } catch (err) {
      return {
        toolCallId: '',
        output: '',
        error: `Failed to list MCP servers: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  },
};

export const mcpListToolsTool: ToolManifest = {
  definition: {
    name: 'mcp-list-tools',
    description: 'List all tools exposed by all connected MCP servers.',
    parameters: {
      type: 'object',
      properties: {},
      required: [],
    },
    requiresConfirmation: true,
  },
  permission: 'ask-user',
  handler: async (_args: Record<string, unknown>): Promise<ToolResult> => {
    try {
      const client = getMCPClient();
      const tools = await client.listTools();

      return {
        toolCallId: '',
        output: JSON.stringify(tools),
      };
    } catch (err) {
      return {
        toolCallId: '',
        output: '',
        error: `Failed to list MCP tools: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  },
};

export const mcpCallTool: ToolManifest = {
  definition: {
    name: 'mcp-call',
    description: 'Call a tool on a connected MCP server.',
    parameters: {
      type: 'object',
      properties: {
        serverId: {
          type: 'string',
          description: 'The ID of the MCP server.',
        },
        toolName: {
          type: 'string',
          description: 'The name of the tool to call.',
        },
        args: {
          type: 'object',
          description: 'Arguments to pass to the tool.',
        },
      },
      required: ['serverId', 'toolName'],
    },
    requiresConfirmation: true,
  },
  permission: 'ask-user',
  handler: async (args: Record<string, unknown>): Promise<ToolResult> => {
    const serverId = String(args.serverId ?? '').trim();
    const toolName = String(args.toolName ?? '').trim();

    if (!serverId || !toolName) {
      return {
        toolCallId: '',
        output: '',
        error: 'Missing required arguments: serverId, toolName are required.',
      };
    }

    const toolArgs: Record<string, unknown> =
      args.args !== null && typeof args.args === 'object' && !Array.isArray(args.args)
        ? args.args as Record<string, unknown>
        : {};

    try {
      const client = getMCPClient();
      const startMs = Date.now();
      const result = await client.callTool(serverId, toolName, toolArgs);
      const elapsedMs = Date.now() - startMs;

      // Audit log the MCP tool call
      getAuditLogger().logToolCall(
        'mcp:' + toolName,
        toolArgs,
        JSON.stringify(result),
        'allow',
        undefined,
        undefined,
        elapsedMs,
      );

      return {
        toolCallId: '',
        output: JSON.stringify(result),
      };
    } catch (err) {
      const elapsedMs = 0; // approximate, call failed

      getAuditLogger().logToolCall(
        'mcp:' + toolName,
        toolArgs,
        '',
        'deny',
        undefined,
        undefined,
        elapsedMs,
      );

      return {
        toolCallId: '',
        output: '',
        error: `Failed to call MCP tool: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  },
};

// ── HTTP Streamable Transport (13.4) ─────────────────────────

export const mcpAddHttpServerTool: ToolManifest = {
  definition: {
    name: 'mcp-add-http-server',
    description: 'Add an MCP server via Streamable HTTP transport. The server MUST expose GET /.well-known/oauth-protected-resource for discovery.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Name for this MCP server' },
        url: { type: 'string', description: 'Base URL of the MCP HTTP server (e.g. https://mcp.example.com)' },
        transport: { type: 'string', description: 'Transport type (default: http)' },
      },
      required: ['name', 'url'],
    },
    requiresConfirmation: true,
    timeout: 15_000,
  },
  permission: 'ask-user',
  handler: async (args: Record<string, unknown>) => {
    const name = String(args.name ?? '');
    const url = String(args.url ?? '');
    if (!name || !url) return { toolCallId: '', output: '', error: 'Missing name or url', errorCode: 'INVALID_ARGS' };

    // Discover server capabilities via .well-known endpoint
    try {
      const discoveryUrl = url.replace(/\/$/, '') + '/.well-known/oauth-protected-resource';
      const resp = await fetch(discoveryUrl);
      const metadata = resp.ok ? await resp.json().catch(() => ({})) : {};

      const client = getMCPClient();
      const config = await client.addServer(name, {
        transport: 'http',
        baseUrl: url,
        metadata: metadata as Record<string, unknown>,
      });

      return { toolCallId: '', output: JSON.stringify({ server: name, transport: 'http', url, discovery: metadata, config }) };
    } catch (err) {
      return { toolCallId: '', output: '', error: `Failed to add HTTP MCP server: ${err instanceof Error ? err.message : String(err)}`, errorCode: 'EXECUTION_FAILED' };
    }
  },
};
