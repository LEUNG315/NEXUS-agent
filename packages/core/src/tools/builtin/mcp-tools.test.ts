import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  getMCPClient,
  setMCPClient,
  mcpAddServerTool,
  mcpListServersTool,
  mcpListToolsTool,
  mcpCallTool,
} from './mcp.js';
import { MCPClient } from '../../mcp/MCPClient.js';

// We always get a fresh singleton for each test, controlled via setMCPClient
vi.mock('../../mcp/MCPClient.js', () => {
  const actual = vi.importActual<typeof import('../../mcp/MCPClient.js')>('../../mcp/MCPClient.js');
  return {
    MCPClient: vi.fn(),
  };
});

function createMockClient() {
  return {
    addServer: vi.fn(),
    listServers: vi.fn(),
    listTools: vi.fn(),
    callTool: vi.fn(),
    startServer: vi.fn(),
    stopServer: vi.fn(),
    getServer: vi.fn(),
    loadConfigs: vi.fn(),
  } as unknown as MCPClient;
}

describe('mcp builtin tools', () => {
  let mockClient: MCPClient;

  beforeEach(() => {
    // Reset the singleton so each test controls its own instance
    vi.resetModules();
    // Re-import to get a fresh module-level clientInstance
    // We use setMCPClient to inject our mock
    mockClient = createMockClient();
    setMCPClient(mockClient);
  });

  // ── getMCPClient / setMCPClient ────────────────────────────

  describe('getMCPClient / setMCPClient', () => {
    it('getMCPClient returns the client set by setMCPClient', () => {
      const client = getMCPClient();
      expect(client).toBe(mockClient);
    });

    it('setMCPClient replaces the singleton', () => {
      const newClient = createMockClient();
      setMCPClient(newClient);
      expect(getMCPClient()).toBe(newClient);
      expect(getMCPClient()).not.toBe(mockClient);
    });
  });

  // ── mcpAddServerTool ────────────────────────────────────────

  describe('mcpAddServerTool', () => {
    it('has expected definition', () => {
      expect(mcpAddServerTool.definition.name).toBe('mcp-add-server');
      expect(mcpAddServerTool.definition.requiresConfirmation).toBe(true);
      expect(mcpAddServerTool.definition.parameters.required).toEqual(['name', 'command']);
    });

    it('calls MCPClient.addServer and returns JSON config', async () => {
      const fakeConfig = { id: 'srv-1', name: 'test-server', command: 'node', args: ['server.js'] };
      (mockClient.addServer as ReturnType<typeof vi.fn>).mockResolvedValue(fakeConfig);

      const result = await mcpAddServerTool.handler({
        name: 'test-server',
        command: 'node',
        args: ['server.js'],
      });

      expect(mockClient.addServer).toHaveBeenCalledWith('test-server', 'node', ['server.js']);
      expect(result.error).toBeUndefined();
      expect(JSON.parse(result.output)).toEqual(fakeConfig);
    });

    it('returns error when name is missing', async () => {
      const result = await mcpAddServerTool.handler({ command: 'node' });
      expect(result.error).toContain('Missing required arguments');
      expect(mockClient.addServer).not.toHaveBeenCalled();
    });

    it('returns error when name is empty string', async () => {
      const result = await mcpAddServerTool.handler({ name: '   ', command: 'node' });
      expect(result.error).toContain('Missing required arguments');
    });

    it('returns error when command is missing', async () => {
      const result = await mcpAddServerTool.handler({ name: 'test' });
      expect(result.error).toContain('Missing required arguments');
    });

    it('handles MCPClient.addServer throwing an error', async () => {
      (mockClient.addServer as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('Connection refused'));

      const result = await mcpAddServerTool.handler({
        name: 'test-server',
        command: 'node',
      });

      expect(result.error).toContain('Failed to add MCP server');
      expect(result.error).toContain('Connection refused');
    });

    it('accepts args as array and converts to strings', async () => {
      (mockClient.addServer as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 'srv-1' });

      await mcpAddServerTool.handler({
        name: 'test',
        command: 'cmd',
        args: ['--port', 8080],
      });

      expect(mockClient.addServer).toHaveBeenCalledWith('test', 'cmd', ['--port', '8080']);
    });
  });

  // ── mcpListServersTool ──────────────────────────────────────

  describe('mcpListServersTool', () => {
    it('has expected definition', () => {
      expect(mcpListServersTool.definition.name).toBe('mcp-list-servers');
      expect(mcpListServersTool.definition.requiresConfirmation).toBe(true);
    });

    it('returns JSON list of servers', async () => {
      const servers = [
        { id: 'srv-1', name: 'server-a', command: 'cmd-a', args: [] },
        { id: 'srv-2', name: 'server-b', command: 'cmd-b', args: [] },
      ];
      (mockClient.listServers as ReturnType<typeof vi.fn>).mockResolvedValue(servers);

      const result = await mcpListServersTool.handler({});

      expect(mockClient.listServers).toHaveBeenCalled();
      expect(JSON.parse(result.output)).toEqual(servers);
    });

    it('handles error from listServers', async () => {
      (mockClient.listServers as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('Not connected'));

      const result = await mcpListServersTool.handler({});

      expect(result.error).toContain('Failed to list MCP servers');
      expect(result.error).toContain('Not connected');
    });
  });

  // ── mcpListToolsTool ────────────────────────────────────────

  describe('mcpListToolsTool', () => {
    it('has expected definition', () => {
      expect(mcpListToolsTool.definition.name).toBe('mcp-list-tools');
      expect(mcpListToolsTool.definition.requiresConfirmation).toBe(true);
    });

    it('returns JSON list of tools from all servers', async () => {
      const tools = [
        { serverId: 'srv-1', serverName: 'a', name: 'tool-a', description: 'desc' },
        { serverId: 'srv-1', serverName: 'a', name: 'tool-b', description: 'desc' },
      ];
      (mockClient.listTools as ReturnType<typeof vi.fn>).mockResolvedValue(tools);

      const result = await mcpListToolsTool.handler({});

      expect(mockClient.listTools).toHaveBeenCalled();
      expect(JSON.parse(result.output)).toEqual(tools);
    });

    it('handles error from listTools', async () => {
      (mockClient.listTools as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('Timeout'));

      const result = await mcpListToolsTool.handler({});

      expect(result.error).toContain('Failed to list MCP tools');
      expect(result.error).toContain('Timeout');
    });
  });

  // ── mcpCallTool ─────────────────────────────────────────────

  describe('mcpCallTool', () => {
    it('has expected definition', () => {
      expect(mcpCallTool.definition.name).toBe('mcp-call');
      expect(mcpCallTool.definition.requiresConfirmation).toBe(true);
      expect(mcpCallTool.definition.parameters.required).toEqual(['serverId', 'toolName']);
    });

    it('calls MCPClient.callTool and returns result', async () => {
      const fakeResult = { data: 'hello' };
      (mockClient.callTool as ReturnType<typeof vi.fn>).mockResolvedValue(fakeResult);

      const result = await mcpCallTool.handler({
        serverId: 'srv-1',
        toolName: 'tool-a',
        args: { key: 'value' },
      });

      expect(mockClient.callTool).toHaveBeenCalledWith('srv-1', 'tool-a', { key: 'value' });
      expect(JSON.parse(result.output)).toEqual(fakeResult);
    });

    it('returns error when serverId is missing', async () => {
      const result = await mcpCallTool.handler({ toolName: 'tool-a' });
      expect(result.error).toContain('Missing required arguments');
      expect(mockClient.callTool).not.toHaveBeenCalled();
    });

    it('returns error when toolName is missing', async () => {
      const result = await mcpCallTool.handler({ serverId: 'srv-1' });
      expect(result.error).toContain('Missing required arguments');
    });

    it('handles MCPClient.callTool error (e.g., server not found)', async () => {
      (mockClient.callTool as ReturnType<typeof vi.fn>).mockRejectedValue(
        new Error('MCP server not found: unknown-srv'),
      );

      const result = await mcpCallTool.handler({
        serverId: 'unknown-srv',
        toolName: 'tool-a',
      });

      expect(result.error).toContain('Failed to call MCP tool');
      expect(result.error).toContain('MCP server not found');
    });

    it('handles non-Error throws from callTool', async () => {
      (mockClient.callTool as ReturnType<typeof vi.fn>).mockRejectedValue('string error');

      const result = await mcpCallTool.handler({
        serverId: 'srv-1',
        toolName: 'tool-a',
      });

      expect(result.error).toContain('Failed to call MCP tool');
      expect(result.error).toContain('string error');
    });

    it('defaults toolArgs to empty object when args is not an object', async () => {
      (mockClient.callTool as ReturnType<typeof vi.fn>).mockResolvedValue({ ok: true });

      // args is an array, which should trigger the fallback to {}
      await mcpCallTool.handler({
        serverId: 'srv-1',
        toolName: 'tool-a',
        args: ['invalid'],
      });

      expect(mockClient.callTool).toHaveBeenCalledWith('srv-1', 'tool-a', {});
    });
  });
});
