// IDE Integration — local IPC server for editor plugins
// Phase 13.1: VS Code / JetBrains plugins communicate via stdin/stdout JSON-RPC
// or a local TCP socket. Sends selected code or context to the desktop app.

import { createServer, type Server, type Socket } from 'node:net';
import { join } from 'node:path';
import { existsSync, mkdirSync, unlinkSync, writeFileSync, readFileSync } from 'node:fs';

export interface IdeMessage {
  type: 'send-code' | 'send-selection' | 'open-file' | 'run-command' | 'get-context';
  payload: string;
  /** Source editor info. */
  source?: string;
  /** File path the code came from. */
  filePath?: string;
  /** Language of the code block. */
  language?: string;
  /** Line range selected (if applicable). */
  lineRange?: { start: number; end: number };
}

export interface IdeResponse {
  success: boolean;
  result?: string;
  error?: string;
}

export type IdeMessageHandler = (message: IdeMessage) => Promise<string | null>;

const SOCKET_DIR = (() => {
  // Use runtime dir on Linux, tmp on others
  if (process.platform === 'linux') {
    const runtimeDir = process.env.XDG_RUNTIME_DIR ?? join(process.env.HOME ?? '/tmp', '.nexus');
    return runtimeDir;
  }
  return join(process.env.HOME ?? '/tmp', '.nexus');
})();

const SOCKET_PATH = join(SOCKET_DIR, 'nexus-ide.sock');
const PORT_PATH = join(SOCKET_DIR, 'nexus-ide.port');

export class IdeIntegration {
  private server: Server | null = null;
  private handler: IdeMessageHandler | null = null;
  private connections: Set<Socket> = new Set();

  /** Start the IDE integration server. Uses TCP on port fallback for Windows, Unix socket on Linux/macOS. */
  async start(handler: IdeMessageHandler, port?: number): Promise<{ socketPath?: string; port?: number }> {
    this.handler = handler;

    // Ensure socket directory exists
    if (!existsSync(SOCKET_DIR)) {
      mkdirSync(SOCKET_DIR, { recursive: true });
    }

    if (process.platform === 'win32') {
      return this.startTcp(port ?? 29612);
    }
    return this.startUnixSocket();
  }

  private startUnixSocket(): Promise<{ socketPath: string }> {
    return new Promise((resolve, reject) => {
      // Clean up stale socket
      if (existsSync(SOCKET_PATH)) {
        try { unlinkSync(SOCKET_PATH); } catch { /* ignore */ }
      }

      this.server = createServer((socket) => {
        this.connections.add(socket);
        let buffer = '';

        socket.on('data', async (data: Buffer) => {
          buffer += data.toString();
          const lines = buffer.split('\n');
          buffer = lines.pop() ?? '';

          for (const line of lines) {
            if (!line.trim()) continue;
            try {
              const msg: IdeMessage = JSON.parse(line);
              const result = this.handler ? await this.handler(msg) : null;
              socket.write(JSON.stringify({ success: true, result }) + '\n');
            } catch (err) {
              socket.write(JSON.stringify({
                success: false,
                error: err instanceof Error ? err.message : 'Parse error',
              }) + '\n');
            }
          }
        });

        socket.on('close', () => {
          this.connections.delete(socket);
        });

        socket.on('error', () => {
          this.connections.delete(socket);
        });
      });

      this.server.on('error', reject);

      this.server.listen(SOCKET_PATH, () => {
        // Write port info for IDE plugins to discover
        writeFileSync(PORT_PATH, JSON.stringify({ socketPath: SOCKET_PATH }), 'utf-8');
        resolve({ socketPath: SOCKET_PATH });
      });
    });
  }

  private startTcp(port: number): Promise<{ port: number }> {
    return new Promise((resolve, reject) => {
      this.server = createServer((socket) => {
        this.connections.add(socket);
        let buffer = '';

        socket.on('data', async (data: Buffer) => {
          buffer += data.toString();
          const lines = buffer.split('\n');
          buffer = lines.pop() ?? '';

          for (const line of lines) {
            if (!line.trim()) continue;
            try {
              const msg: IdeMessage = JSON.parse(line);
              const result = this.handler ? await this.handler(msg) : null;
              socket.write(JSON.stringify({ success: true, result }) + '\n');
            } catch (err) {
              socket.write(JSON.stringify({
                success: false,
                error: err instanceof Error ? err.message : 'Parse error',
              }) + '\n');
            }
          }
        });

        socket.on('close', () => this.connections.delete(socket));
        socket.on('error', () => this.connections.delete(socket));
      });

      this.server.on('error', reject);
      this.server.listen(port, '127.0.0.1', () => {
        writeFileSync(PORT_PATH, JSON.stringify({ port }), 'utf-8');
        resolve({ port });
      });
    });
  }

  /** Send a notification back to connected IDEs. */
  broadcast(response: IdeResponse): void {
    const data = JSON.stringify(response) + '\n';
    for (const socket of this.connections) {
      try { socket.write(data); } catch { this.connections.delete(socket); }
    }
  }

  /** Stop the integration server. */
  stop(): void {
    for (const socket of this.connections) {
      try { socket.destroy(); } catch { /* ignore */ }
    }
    this.connections.clear();
    if (this.server) {
      this.server.close();
      this.server = null;
    }
    try { unlinkSync(SOCKET_PATH); } catch { /* ignore */ }
    try { unlinkSync(PORT_PATH); } catch { /* ignore */ }
  }

  /** Convenience: helper to create a VS Code extension message format string. */
  static vscodeMessage(message: string, filePath?: string, selection?: string): string {
    const msg: IdeMessage = {
      type: selection ? 'send-selection' : 'send-code',
      payload: selection ?? message,
      source: 'vscode',
      filePath,
      language: filePath ? IdeIntegration.inferLanguage(filePath) : undefined,
    };
    return JSON.stringify(msg);
  }

  /** Infer language from file extension. */
  static inferLanguage(filePath: string): string {
    const ext = filePath.split('.').pop()?.toLowerCase();
    const map: Record<string, string> = {
      ts: 'typescript', tsx: 'typescriptreact', js: 'javascript', jsx: 'javascriptreact',
      py: 'python', rs: 'rust', go: 'go', java: 'java', rb: 'ruby', php: 'php',
      cs: 'csharp', cpp: 'cpp', c: 'c', swift: 'swift', kt: 'kotlin',
      html: 'html', css: 'css', scss: 'scss', json: 'json', yaml: 'yaml', yml: 'yaml',
      md: 'markdown', sql: 'sql', sh: 'bash', bash: 'bash', zsh: 'bash',
      vue: 'vue', svelte: 'svelte',
    };
    return map[ext ?? ''] ?? 'plaintext';
  }
}
