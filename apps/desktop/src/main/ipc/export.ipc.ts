import { ipcMain, dialog, BrowserWindow } from 'electron';
import { writeFileSync } from 'fs';
import { IPC_CHANNELS } from '@nexus-ai/shared';
import { MessageRepository, SessionRepository } from '@nexus-ai/storage';

let sessionRepo: SessionRepository | null = null;
let messageRepo: MessageRepository | null = null;

export function setExportRepositories(session: SessionRepository, message: MessageRepository): void {
  sessionRepo = session;
  messageRepo = message;
}

export function registerExportIpc(): void {
  ipcMain.handle(
    IPC_CHANNELS.EXPORT_SESSION,
    async (_event, sessionId: string): Promise<{ success: boolean; path?: string }> => {
      if (!sessionRepo || !messageRepo) {
        throw new Error('Storage not initialized');
      }

      const session = sessionRepo.getById(sessionId);
      if (!session) throw new Error('Session not found');

      const messages = messageRepo.getBySession(sessionId);

      const win = BrowserWindow.getFocusedWindow();
      if (!win) throw new Error('No active window');

      const result = await dialog.showSaveDialog(win, {
        title: 'Export Session',
        defaultPath: `session-${session.title.replace(/[^a-zA-Z0-9]/g, '_')}.md`,
        filters: [
          { name: 'Markdown', extensions: ['md'] },
          { name: 'JSON', extensions: ['json'] },
        ],
      });

      if (result.canceled || !result.filePath) {
        return { success: false };
      }

      const isJson = result.filePath.endsWith('.json');
      const content = isJson
        ? JSON.stringify({ session, messages }, null, 2)
        : formatAsMarkdown(session, messages);

      writeFileSync(result.filePath, content, 'utf-8');
      return { success: true, path: result.filePath };
    },
  );
}

function formatAsMarkdown(
  session: ReturnType<SessionRepository['getById']>,
  messages: ReturnType<MessageRepository['getBySession']>,
): string {
  const lines: string[] = [
    `# ${session?.title ?? 'Session Export'}`,
    '',
    `- **Model:** ${session?.modelId}`,
    `- **Messages:** ${session?.messageCount}`,
    `- **Exported:** ${new Date().toISOString()}`,
    '',
    '---',
    '',
  ];

  for (const msg of messages) {
    lines.push(`### ${msg.role === 'user' ? 'You' : msg.role === 'assistant' ? 'Assistant' : msg.role}`);
    lines.push('');
    lines.push(msg.content);
    lines.push('');
  }

  return lines.join('\n');
}
