import { getDb } from '../Database.js';
import type { UnifiedMessage } from '@nexus-ai/shared';

export class MessageRepository {
  getBySession(sessionId: string): UnifiedMessage[] {
    const rows = getDb()
      .prepare('SELECT * FROM messages WHERE session_id = ? ORDER BY created_at ASC')
      .all(sessionId) as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      ...r,
      toolCalls: r.tool_calls ? JSON.parse(r.tool_calls as string) : undefined,
      toolResult: r.tool_result ? JSON.parse(r.tool_result as string) : undefined,
      citations: r.citations ? JSON.parse(r.citations as string) : undefined,
      tokenUsage: r.token_usage ? JSON.parse(r.token_usage as string) : undefined,
    })) as unknown as UnifiedMessage[];
  }

  add(message: UnifiedMessage): UnifiedMessage {
    getDb()
      .prepare(
        `INSERT INTO messages (id, session_id, role, content, tool_calls, tool_result, citations, token_usage, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        message.id,
        message.sessionId,
        message.role,
        message.content,
        message.toolCalls ? JSON.stringify(message.toolCalls) : null,
        message.toolResult ? JSON.stringify(message.toolResult) : null,
        message.citations ? JSON.stringify(message.citations) : null,
        message.tokenUsage ? JSON.stringify(message.tokenUsage) : null,
        message.createdAt,
      );

    // Update session message count
    getDb()
      .prepare(
        `UPDATE sessions SET message_count = message_count + 1, updated_at = ? WHERE id = ?`,
      )
      .run(new Date().toISOString(), message.sessionId);

    return message;
  }

  addBatch(messages: UnifiedMessage[]): void {
    const insert = getDb().prepare(
      `INSERT INTO messages (id, session_id, role, content, tool_calls, tool_result, citations, token_usage, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const updateSession = getDb().prepare(
      `UPDATE sessions SET message_count = message_count + 1, updated_at = ? WHERE id = ?`,
    );

    const tx = getDb().transaction(() => {
      const now = new Date().toISOString();
      for (const message of messages) {
        insert.run(
          message.id,
          message.sessionId,
          message.role,
          message.content,
          message.toolCalls ? JSON.stringify(message.toolCalls) : null,
          message.toolResult ? JSON.stringify(message.toolResult) : null,
          message.citations ? JSON.stringify(message.citations) : null,
          message.tokenUsage ? JSON.stringify(message.tokenUsage) : null,
          message.createdAt,
        );
        updateSession.run(now, message.sessionId);
      }
    });
    tx();
  }

  deleteBySession(sessionId: string): void {
    getDb().prepare('DELETE FROM messages WHERE session_id = ?').run(sessionId);
  }
}
