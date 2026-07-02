import { randomUUID } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { MCPServerConfig, MCPTool } from '@nexus-ai/shared';

// ── Transport types ──────────────────────────────────────────

type TransportType = 'stdio' | 'sse' | 'ws' | 'shttp';

interface TransportConfig {
  type: TransportType;
  command?: string;
  args?: string[];
  url?: string;
  env?: Record<string, string>;
}

interface ServerProcess {
  config: MCPServerConfig;
  transport: TransportConfig;
  process: ChildProcess | null;
  tools: MCPTool[];
  buffer: string;
  pendingResolve?: (value: string) => void;
  // SSE/WS state
  sseAbortController?: AbortController;
  wsSocket?: unknown; // WebSocket instance (typed loosely for Node.js compatibility)
  connected: boolean;
  reconnectAttempts: number;
  reconnectTimer?: ReturnType<typeof setTimeout>;
}

const SERVERS_FILE = resolve(process.cwd(), '.nexus', 'mcp', 'servers.json');
const MAX_RECONNECT_ATTEMPTS = 5;
const RECONNECT_BASE_DELAY_MS = 1000;
const HEALTH_CHECK_INTERVAL_MS = 30_000; // 30s ping

// ── Helpers ──────────────────────────────────────────────────

function parseTransport(commandOrUrl: string, args?: string[]): TransportConfig {
  // If it starts with http://, https://, or ws://, treat as network transport
  if (commandOrUrl.startsWith('http://') || commandOrUrl.startsWith('https://')) {
    return { type: 'shttp', url: commandOrUrl };
  }
  if (commandOrUrl.startsWith('ws://') || commandOrUrl.startsWith('wss://')) {
    return { type: 'ws', url: commandOrUrl };
  }
  // Check for SSE indicator (URL-like but treated as SSE)
  if (commandOrUrl.startsWith('sse://')) {
    return { type: 'sse', url: commandOrUrl.replace('sse://', 'https://') };
  }
  // Default: stdio process
  return { type: 'stdio', command: commandOrUrl, args };
}

// ── MCPClient ────────────────────────────────────────────────

export class MCPClient {
  private servers = new Map<string, ServerProcess>();
  private nextId = 1;
  private healthCheckTimer?: ReturnType<typeof setInterval>;

  // ── Health check system ──────────────────────────────────────

  /** Start periodic health checks for all connected servers. */
  startHealthChecks(): void {
    if (this.healthCheckTimer) return;
    this.healthCheckTimer = setInterval(() => {
      for (const [id, info] of this.servers) {
        if (info.connected) {
          this.pingServer(id).catch(() => {
            info.connected = false;
          });
        }
      }
    }, HEALTH_CHECK_INTERVAL_MS);
    // Unref so the timer doesn't prevent process exit
    if (this.healthCheckTimer.unref) this.healthCheckTimer.unref();
  }

  stopHealthChecks(): void {
    if (this.healthCheckTimer) {
      clearInterval(this.healthCheckTimer);
      this.healthCheckTimer = undefined;
    }
  }

  /** Ping a server to check if it's still alive. */
  private async pingServer(serverId: string): Promise<boolean> {
    const info = this.servers.get(serverId);
    if (!info || !info.connected) {
      return false;
    }
    try {
      await this.sendJsonRpc(serverId, 'ping', {});
      return true;
    } catch {
      info.connected = false;
      info.reconnectAttempts++;
      this.maybeReconnect(serverId);
      return false;
    }
  }

  /** Get health status for all servers. */
  getServersHealth(): Array<{ id: string; name: string; connected: boolean; reconnectAttempts: number }> {
    return [...this.servers.entries()].map(([id, info]) => ({
      id,
      name: info.config.name ?? id,
      connected: info.connected,
      reconnectAttempts: info.reconnectAttempts,
    }));
  }

  async loadConfigs(): Promise<MCPServerConfig[]> {
    try {
      const data = await readFile(SERVERS_FILE, 'utf-8');
      return JSON.parse(data) as MCPServerConfig[];
    } catch {
      return [];
    }
  }

  private async saveConfigs(): Promise<void> {
    const dir = resolve(process.cwd(), '.nexus', 'mcp');
    await mkdir(dir, { recursive: true });
    const configs = Array.from(this.servers.values()).map((s) => s.config);
    await writeFile(SERVERS_FILE, JSON.stringify(configs, null, 2), 'utf-8');
  }

  // ── Add server with transport auto-detection ──────────────

  async addServer(
    name: string,
    commandOrUrlOrConfig: string | { transport: 'http'; baseUrl: string; metadata?: Record<string, unknown> },
    args?: string[],
    env?: Record<string, string>,
  ): Promise<MCPServerConfig> {
    // HTTP transport config object
    if (typeof commandOrUrlOrConfig === 'object') {
      const httpConfig = commandOrUrlOrConfig;
      const config: MCPServerConfig = {
        id: randomUUID(),
        name,
        command: httpConfig.baseUrl,
        args: [],
        env: {},
        enabled: true,
        createdAt: new Date().toISOString(),
        metadata: httpConfig.metadata,
      };

      const procInfo: ServerProcess = {
        config,
        transport: { type: 'shttp', url: httpConfig.baseUrl },
        process: null,
        tools: [],
        buffer: '',
        connected: false,
        reconnectAttempts: 0,
      };

      this.servers.set(config.id, procInfo);
      await this.saveConfigs();
      return config;
    }

    // String-based transport (auto-detect)
    const commandOrUrl = commandOrUrlOrConfig as string;
    const isHttp = commandOrUrl.startsWith('http://') || commandOrUrl.startsWith('https://');
    const transport = isHttp
      ? { type: 'shttp' as const, url: commandOrUrl }
      : { type: 'stdio' as const, command: commandOrUrl, args: args ?? [] };

    const config: MCPServerConfig = {
      id: randomUUID(),
      name,
      command: transport.type === 'stdio' ? transport.command! : commandOrUrl,
      args: transport.type === 'stdio' ? (transport.args ?? []) : [],
      env: transport.type === 'stdio' ? (env ?? {}) : {},
      enabled: true,
      createdAt: new Date().toISOString(),
    };

    const procInfo: ServerProcess = {
      config,
      transport,
      process: null,
      tools: [],
      buffer: '',
      connected: false,
      reconnectAttempts: 0,
    };

    this.servers.set(config.id, procInfo);
    await this.saveConfigs();
    return config;
  }

  // ── Start server (dispatched by transport type) ───────────

  async startServer(id: string): Promise<MCPServerConfig> {
    const info = this.servers.get(id);
    if (!info) throw new Error(`MCP server not found: ${id}`);

    switch (info.transport.type) {
      case 'stdio': return this.startStdioServer(info, id);
      case 'sse': return this.startSseServer(info, id);
      case 'ws': return this.startWsServer(info, id);
      case 'shttp': return this.startShttpServer(info, id);
      default: throw new Error(`Unknown transport: ${info.transport.type}`);
    }
  }

  // ── Stdio transport ──────────────────────────────────────

  private async startStdioServer(info: ServerProcess, id: string): Promise<MCPServerConfig> {
    const { config, transport } = info;
    const env: Record<string, string> = {};

    for (const [key, value] of Object.entries(process.env)) {
      if (value !== undefined) env[key] = value;
    }
    if (transport.env) {
      for (const [key, value] of Object.entries(transport.env)) {
        if (value !== undefined) env[key] = value;
      }
    }

    const child = spawn(transport.command!, transport.args ?? [], {
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    info.process = child;
    info.buffer = '';
    info.connected = true;

    child.stdout.on('data', (data: Buffer) => {
      info.buffer += data.toString();
      const lines = info.buffer.split('\n');
      info.buffer = lines.pop() ?? '';

      for (const line of lines) {
        if (line.trim()) {
          try {
            JSON.parse(line);
            if (info.pendingResolve) {
              info.pendingResolve(line);
              info.pendingResolve = undefined;
            }
          } catch {
            info.buffer = line + '\n' + info.buffer;
          }
        }
      }
    });

    child.stderr.on('data', (_data: Buffer) => {
      // Log stderr for debugging
    });

    child.on('error', (err) => {
      info.connected = false;
      throw new Error(`MCP server process error for "${config.name}": ${err.message}`);
    });

    child.on('exit', () => {
      info.connected = false;
      this.maybeReconnect(id);
    });

    await this.initializeMCP(id, info);
    return config;
  }

  // ── SSE transport ────────────────────────────────────────

  private async startSseServer(info: ServerProcess, id: string): Promise<MCPServerConfig> {
    const url = info.transport.url!;
    info.connected = true;

    // SSE: connect via HTTP, read event stream
    const doConnect = async () => {
      const controller = new AbortController();
      info.sseAbortController = controller;

      try {
        // Start SSE connection — POST to establish, get event stream back
        const response = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Accept': 'text/event-stream',
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            method: 'initialize',
            params: {
              protocolVersion: '0.1.0',
              capabilities: {},
              clientInfo: { name: 'nexus-ai', version: '0.1.0' },
            },
            id: this.nextId++,
          }),
          signal: controller.signal,
        });

        if (!response.ok || !response.body) {
          throw new Error(`SSE connection failed: ${response.status}`);
        }

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let eventBuffer = '';

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;

          eventBuffer += decoder.decode(value, { stream: true });
          const lines = eventBuffer.split('\n');
          eventBuffer = lines.pop() ?? '';

          for (const line of lines) {
            if (line.startsWith('data: ')) {
              const data = line.slice(6);
              try {
                JSON.parse(data);
                if (info.pendingResolve) {
                  info.pendingResolve(data);
                  info.pendingResolve = undefined;
                }
              } catch {
                // Non-JSON SSE data, ignore
              }
            }
          }
        }
      } catch (err) {
        if ((err as Error).name !== 'AbortError') {
          info.connected = false;
          this.maybeReconnect(id);
        }
      }
    };

    // Start SSE in background
    doConnect().catch(() => {});
    await new Promise(r => setTimeout(r, 500)); // Wait for initial connection

    // SSE sends responses asynchronously — we send requests via a separate POST endpoint
    info.connected = true;
    return info.config;
  }

  // ── WebSocket transport ──────────────────────────────────

  private async startWsServer(info: ServerProcess, id: string): Promise<MCPServerConfig> {
    const url = info.transport.url!;
    info.connected = true;

    // Use dynamic import to avoid bundling ws for Node.js
    try {
      const { WebSocket } = await import('ws');
      const ws = new WebSocket(url) as unknown as {
        on: (event: string, cb: (...args: unknown[]) => void) => void;
        send: (data: string) => void;
        close: () => void;
        readyState: number;
      };

      info.wsSocket = ws;

      ws.on('open', () => {
        info.connected = true;
        info.reconnectAttempts = 0;
      });

      ws.on('message', (data: unknown) => {
        const msg = typeof data === 'string' ? data : Buffer.isBuffer(data) ? data.toString() : String(data);
        try {
          JSON.parse(msg);
          if (info.pendingResolve) {
            info.pendingResolve(msg);
            info.pendingResolve = undefined;
          }
        } catch {
          // Ignore non-JSON messages
        }
      });

      ws.on('close', () => {
        info.connected = false;
        this.maybeReconnect(id);
      });

      ws.on('error', () => {
        info.connected = false;
      });

      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('WebSocket connection timeout')), 10_000);
        ws.on('open', () => {
          clearTimeout(timeout);
          resolve();
        });
      });

      await this.initializeMCP(id, info);
      return info.config;
    } catch {
      throw new Error('WebSocket transport requires the "ws" package. Install with: npm install ws');
    }
  }

  // ── SHTTP (Streaming HTTP) transport ─────────────────────

  private async startShttpServer(info: ServerProcess, id: string): Promise<MCPServerConfig> {
    const url = info.transport.url!;
    info.connected = true;

    try {
      await this.initializeMCP(id, info);
    } catch (err) {
      info.connected = false;
      throw err;
    }

    return info.config;
  }

  // ── MCP initialization handshake ──────────────────────────

  private async initializeMCP(id: string, info: ServerProcess): Promise<void> {
    const initResult = await this.sendJsonRpc(id, 'initialize', {
      protocolVersion: '0.1.0',
      capabilities: {},
      clientInfo: { name: 'nexus-ai', version: '0.1.0' },
    });

    const toolsResult = await this.sendJsonRpc(id, 'tools/list', {});

    if (toolsResult && typeof toolsResult === 'object' && 'tools' in toolsResult) {
      const tools = (toolsResult as { tools: Array<{ name: string; description: string; inputSchema: Record<string, unknown> }> }).tools;
      info.tools = tools.map((t) => ({
        serverId: id,
        serverName: info.config.name,
        name: t.name,
        description: t.description ?? '',
        inputSchema: t.inputSchema ?? {},
      }));
    }
  }

  // ── Reconnection logic ────────────────────────────────────

  private maybeReconnect(id: string): void {
    const info = this.servers.get(id);
    if (!info || info.reconnectAttempts >= MAX_RECONNECT_ATTEMPTS) return;

    info.reconnectAttempts++;
    const delay = RECONNECT_BASE_DELAY_MS * Math.pow(2, info.reconnectAttempts - 1) + Math.random() * 1000;

    info.reconnectTimer = setTimeout(async () => {
      try {
        await this.startServer(id);
        info.reconnectAttempts = 0;
      } catch {
        this.maybeReconnect(id);
      }
    }, delay);
  }

  // ── Stop server ───────────────────────────────────────────

  async stopServer(id: string): Promise<void> {
    const info = this.servers.get(id);
    if (!info) throw new Error(`MCP server not found: ${id}`);

    // Cancel reconnect timer
    if (info.reconnectTimer) {
      clearTimeout(info.reconnectTimer);
      info.reconnectTimer = undefined;
    }

    // Stop by transport type
    switch (info.transport.type) {
      case 'stdio':
        if (info.process) info.process.kill();
        break;
      case 'sse':
        if (info.sseAbortController) info.sseAbortController.abort();
        break;
      case 'ws':
        if (info.wsSocket) (info.wsSocket as { close: () => void }).close();
        break;
    }

    info.tools = [];
    info.connected = false;
  }

  // ── List servers / tools ──────────────────────────────────

  async listServers(): Promise<MCPServerConfig[]> {
    return Array.from(this.servers.values()).map((s) => s.config);
  }

  /** Get health/status for all MCP servers. */
  getServerStatus(): Array<{ name: string; connected: boolean; toolCount: number; reconnectAttempts: number; transport: string }> {
    return Array.from(this.servers.values()).map(s => ({
      name: s.config.name,
      connected: s.connected,
      toolCount: s.tools.length,
      reconnectAttempts: s.reconnectAttempts,
      transport: s.transport.type,
    }));
  }

  async listTools(): Promise<MCPTool[]> {
    const allTools: MCPTool[] = [];
    for (const info of this.servers.values()) {
      allTools.push(...info.tools);
    }
    return allTools;
  }

  // ── Call tool ─────────────────────────────────────────────

  async callTool(serverId: string, toolName: string, args: Record<string, unknown>): Promise<unknown> {
    const info = this.servers.get(serverId);
    if (!info) throw new Error(`MCP server not found: ${serverId}`);
    if (!info.connected) throw new Error(`MCP server not connected: ${info.config.name}`);

    const result = await this.sendJsonRpc(serverId, 'tools/call', {
      name: toolName,
      arguments: args,
    });

    return result;
  }

  getServer(id: string): MCPServerConfig | undefined {
    return this.servers.get(id)?.config;
  }

  // ── JSON-RPC send (transport-aware) ──────────────────────

  private sendJsonRpc(serverId: string, method: string, params: Record<string, unknown>): Promise<unknown> {
    const info = this.servers.get(serverId);
    if (!info) return Promise.reject(new Error(`MCP server not found: ${serverId}`));

    const jsonRpcId = this.nextId++;
    const request = JSON.stringify({ jsonrpc: '2.0', id: jsonRpcId, method, params });

    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        info.pendingResolve = undefined;
        reject(new Error(`MCP request timed out for method "${method}" on server "${info.config.name}"`));
      }, 30_000);

      info.pendingResolve = (response: string) => {
        clearTimeout(timeout);
        try {
          const parsed = JSON.parse(response);
          if (parsed.error) {
            reject(new Error(`MCP error: ${parsed.error.message ?? JSON.stringify(parsed.error)}`));
          } else {
            resolve(parsed.result);
          }
        } catch (err) {
          reject(new Error(`Failed to parse MCP response: ${err instanceof Error ? err.message : String(err)}`));
        }
      };

      // Send via appropriate transport
      switch (info.transport.type) {
        case 'stdio':
          if (info.process?.stdin) {
            info.process.stdin.write(request + '\n');
          }
          break;
        case 'ws':
          if (info.wsSocket) {
            (info.wsSocket as { send: (data: string) => void }).send(request);
          }
          break;
        case 'sse':
        case 'shttp':
          // Send via HTTP POST to the URL endpoint
          this.sendHttpRpc(info, request).then(resolve).catch(reject);
          // Clear the pending resolve since we're not using the event-based callback
          info.pendingResolve = undefined;
          clearTimeout(timeout);
          break;
      }
    });
  }

  private async sendHttpRpc(info: ServerProcess, request: string): Promise<unknown> {
    const url = info.transport.url!;
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: request,
    });

    if (!response.ok) {
      throw new Error(`HTTP MCP request failed: ${response.status}`);
    }

    const data = await response.json() as Record<string, unknown>;
    if (data.error) {
      throw new Error(`MCP error: ${(data.error as { message?: string }).message ?? JSON.stringify(data.error)}`);
    }
    return data.result;
  }
}
