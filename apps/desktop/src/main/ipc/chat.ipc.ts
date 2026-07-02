import { BrowserWindow, ipcMain, MessageChannelMain } from 'electron';
import { IPC_CHANNELS } from '@nexus-ai/shared';
import type { ChatRequest } from '@nexus-ai/shared';
import type { HarnessEngine } from '@nexus-ai/core';

let engine: HarnessEngine | null = null;
let providers: import('@nexus-ai/shared').ProviderConnection[] = [];
let apiKeyGetter: (providerId: string) => string = () => '';

export function setEngine(e: HarnessEngine): void {
  engine = e;
}

export function setProviders(p: typeof providers): void {
  providers = p;
}

export function setApiKeyGetter(fn: (providerId: string) => string): void {
  apiKeyGetter = fn;
}

export function registerChatIpc(): void {
  ipcMain.on(IPC_CHANNELS.CHAT_STREAM, (event, request: ChatRequest) => {
    if (!engine) {
      event.sender.send(IPC_CHANNELS.CHAT_STREAM, {
        type: 'error',
        error: { code: 'ENGINE_NO_PROVIDERS', message: 'Engine not initialized' },
      });
      return;
    }

    const sender = event.sender;
    // Use MessageChannelMain for bidirectional streaming
    const { port1, port2 } = new MessageChannelMain();

    // Send port2 to renderer
    sender.postMessage('chat:stream-port', null, [port2]);

    // Process stream on port1
    (async () => {
      try {
        for await (const event of engine!.processStream(request, providers, apiKeyGetter)) {
          port1.postMessage(event);
          if (event.type === 'done' || event.type === 'error') break;
        }
      } catch (err) {
        port1.postMessage({
          type: 'error',
          error: {
            code: 'UNKNOWN',
            message: err instanceof Error ? err.message : String(err),
          },
        });
      } finally {
        port1.close();
      }
    })();
  });

  ipcMain.on(IPC_CHANNELS.CHAT_STOP, () => {
    // Signal stop — the AbortController integration comes in Phase 2
  });
}
