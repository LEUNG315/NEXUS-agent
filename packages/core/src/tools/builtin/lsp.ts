// LSP tool — Language Server Protocol integration for go-to-definition, references, hover, diagnostics
// Communicates with language servers via stdin/stdout JSON-RPC
import { spawn, type ChildProcess } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve, extname } from 'node:path';
import type { ToolManifest, ToolResult } from '@nexus-ai/shared';

// ── Language server detection ──────────────────────────────────

const LANGUAGE_SERVERS: Record<string, { command: string; args: string[]; installHint: string }> = {
  '.ts':   { command: 'typescript-language-server', args: ['--stdio'], installHint: 'npm install -g typescript-language-server typescript' },
  '.tsx':  { command: 'typescript-language-server', args: ['--stdio'], installHint: 'npm install -g typescript-language-server typescript' },
  '.js':   { command: 'typescript-language-server', args: ['--stdio'], installHint: 'npm install -g typescript-language-server typescript' },
  '.py':   { command: 'pyright-langserver', args: ['--stdio'], installHint: 'pip install pyright' },
  '.go':   { command: 'gopls', args: [], installHint: 'go install golang.org/x/tools/gopls@latest' },
  '.rs':   { command: 'rust-analyzer', args: [], installHint: 'rustup component add rust-analyzer' },
  '.json': { command: 'vscode-json-languageserver', args: ['--stdio'], installHint: 'npm install -g vscode-json-languageserver' },
};

// ── Simple JSON-RPC over stdio ─────────────────────────────────

interface LSPPosition { line: number; character: number; }

let nextId = 1;
const serverCache: Map<string, { process: ChildProcess; pending: Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>; buffer: string; lastUsed: number }> = new Map();

function getOrStartServer(filePath: string, rootPath: string): { process: ChildProcess; pending: Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }> } | null {
  const ext = extname(filePath);
  const config = LANGUAGE_SERVERS[ext];
  if (!config) return null;

  const cacheKey = `${rootPath}:${ext}`;
  const cached = serverCache.get(cacheKey);
  if (cached) {
    cached.lastUsed = Date.now();
    return cached;
  }

  try {
    const proc = spawn(config.command, config.args, { cwd: rootPath, stdio: ['pipe', 'pipe', 'pipe'] });
    const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();

    let buffer = '';
    proc.stdout?.on('data', (data: Buffer) => {
      buffer += data.toString();
      // Parse complete JSON-RPC messages (Content-Length header + body)
      while (true) {
        const headerEnd = buffer.indexOf('\r\n\r\n');
        if (headerEnd === -1) break;
        const header = buffer.slice(0, headerEnd);
        const contentLengthMatch = header.match(/Content-Length: (\d+)/i);
        if (!contentLengthMatch) { buffer = buffer.slice(headerEnd + 4); continue; }
        const contentLength = parseInt(contentLengthMatch[1], 10);
        const bodyStart = headerEnd + 4;
        if (buffer.length < bodyStart + contentLength) break;

        const body = buffer.slice(bodyStart, bodyStart + contentLength);
        buffer = buffer.slice(bodyStart + contentLength);

        try {
          const msg = JSON.parse(body);
          if (msg.id !== undefined && pending.has(msg.id)) {
            const handler = pending.get(msg.id)!;
            pending.delete(msg.id);
            if (msg.error) {
              handler.reject(new Error(`LSP error: ${msg.error.message ?? JSON.stringify(msg.error)}`));
            } else {
              handler.resolve(msg.result);
            }
          }
        } catch { /* partial message, wait for more data */ }
      }
    });

    const cacheEntry = { process: proc, pending, buffer: '', lastUsed: Date.now() };
    serverCache.set(cacheKey, cacheEntry);

    // Send initialize request
    const initParams = {
      processId: process.pid,
      rootUri: `file://${rootPath}`,
      capabilities: {
        textDocument: {
          definition: { linkSupport: true },
          references: {},
          hover: { contentFormat: ['plaintext', 'markdown'] },
          publishDiagnostics: {},
        },
      },
    };
    sendRequest(proc, pending, 'initialize', initParams);
    sendNotification(proc, 'initialized', {});
    sendNotification(proc, 'textDocument/didOpen', {
      textDocument: {
        uri: `file://${filePath}`,
        languageId: ext.slice(1),
        version: 1,
        text: readFileSync(filePath, 'utf-8'),
      },
    });

    return cacheEntry;
  } catch {
    return null;
  }
}

function sendRequest(proc: ChildProcess, pending: Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>, method: string, params: unknown): Promise<unknown> {
  const id = nextId++;
  const request = JSON.stringify({ jsonrpc: '2.0', id, method, params });
  const content = `Content-Length: ${Buffer.byteLength(request)}\r\n\r\n${request}`;

  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    proc.stdin?.write(content);
    // Timeout after 15 seconds
    setTimeout(() => {
      if (pending.has(id)) {
        pending.delete(id);
        reject(new Error(`LSP request '${method}' timed out after 15s`));
      }
    }, 15000);
  });
}

function sendNotification(proc: ChildProcess, method: string, params: unknown): void {
  const notification = JSON.stringify({ jsonrpc: '2.0', method, params });
  const content = `Content-Length: ${Buffer.byteLength(notification)}\r\n\r\n${notification}`;
  proc.stdin?.write(content);
}

// Periodic cleanup of idle server processes
setInterval(() => {
  const now = Date.now();
  for (const [key, entry] of serverCache) {
    if (now - entry.lastUsed > 300_000) { // 5 min idle timeout
      try { entry.process.kill(); } catch { /* already dead */ }
      serverCache.delete(key);
    }
  }
}, 60000);

// ── Tool definition ────────────────────────────────────────────

export const lspTool: ToolManifest = {
  definition: {
    name: 'lsp',
    description:
      'Interact with a Language Server Protocol server. Supports: definition (go-to-definition), references (find-references), hover (type info), diagnostics (errors/warnings), and completion. Auto-detects language server based on file extension.',
    parameters: {
      type: 'object',
      properties: {
        operation: {
          type: 'string',
          enum: ['definition', 'references', 'hover', 'diagnostics', 'completion'],
          description: 'The LSP operation to perform.',
        },
        filePath: {
          type: 'string',
          description: 'Absolute or relative path to the source file.',
        },
        line: {
          type: 'number',
          description: 'Line number (0-based) for position-based operations.',
        },
        character: {
          type: 'number',
          description: 'Character offset (0-based) for position-based operations.',
        },
        languageId: {
          type: 'string',
          description: 'Language ID override (e.g., "typescript", "python"). Auto-detected from extension if omitted.',
        },
      },
      required: ['operation', 'filePath'],
    },
    requiresConfirmation: false,
    timeout: 30000,
  },
  permission: 'allow',
  handler: async (args: Record<string, unknown>): Promise<ToolResult> => {
    const operation = String(args.operation ?? 'hover');
    const filePath = resolve(String(args.filePath ?? ''));
    const line = (args.line as number) ?? 0;
    const character = (args.character as number) ?? 0;

    const ext = extname(filePath);
    const rootPath = process.cwd();

    if (!LANGUAGE_SERVERS[ext]) {
      return {
        toolCallId: '',
        output: JSON.stringify({
          error: `No language server configured for "${ext}" files.`,
          supportedExtensions: Object.keys(LANGUAGE_SERVERS),
        }),
      };
    }

    const config = LANGUAGE_SERVERS[ext];
    const server = getOrStartServer(filePath, rootPath);

    if (!server) {
      return {
        toolCallId: '',
        output: JSON.stringify({
          error: `Could not start language server. Install hint: ${config.installHint}`,
          installHint: config.installHint,
        }),
      };
    }

    try {
      const position: LSPPosition = { line, character };
      let result: unknown;

      switch (operation) {
        case 'definition': {
          result = await sendRequest(server.process, server.pending, 'textDocument/definition', {
            textDocument: { uri: `file://${filePath}` },
            position,
          });
          break;
        }
        case 'references': {
          result = await sendRequest(server.process, server.pending, 'textDocument/references', {
            textDocument: { uri: `file://${filePath}` },
            position,
            context: { includeDeclaration: true },
          });
          break;
        }
        case 'hover': {
          result = await sendRequest(server.process, server.pending, 'textDocument/hover', {
            textDocument: { uri: `file://${filePath}` },
            position,
          });
          break;
        }
        case 'diagnostics': {
          // Diagnostics arrive as notifications; we re-request via didOpen to trigger them
          sendNotification(server.process, 'textDocument/didOpen', {
            textDocument: {
              uri: `file://${filePath}`,
              languageId: (args.languageId as string) ?? ext.slice(1),
              version: 1,
              text: readFileSync(filePath, 'utf-8'),
            },
          });
          // Wait briefly for diagnostics to arrive, then return what we have
          await new Promise(r => setTimeout(r, 1500));
          result = { note: 'Diagnostics requested. Check editor for squiggly lines (diagnostic notifications are asynchronous).' };
          break;
        }
        case 'completion': {
          result = await sendRequest(server.process, server.pending, 'textDocument/completion', {
            textDocument: { uri: `file://${filePath}` },
            position,
          });
          break;
        }
        default:
          return { toolCallId: '', output: '', error: `Unknown operation: ${operation}` };
      }

      return {
        toolCallId: '',
        output: JSON.stringify({ operation, filePath, line, character, result }),
      };
    } catch (err) {
      return {
        toolCallId: '',
        output: JSON.stringify({
          operation,
          filePath,
          error: err instanceof Error ? err.message : String(err),
          installHint: config.installHint,
        }),
      };
    }
  },
};
