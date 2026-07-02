import { getDb } from '../Database.js';
import type { ChatSession } from '@nexus-ai/shared';

export class SessionRepository {
  list(): ChatSession[] {
    return getDb()
      .prepare('SELECT * FROM sessions ORDER BY updated_at DESC')
      .all() as ChatSession[];
  }

  getById(id: string): ChatSession | undefined {
    return getDb()
      .prepare('SELECT * FROM sessions WHERE id = ?')
      .get(id) as ChatSession | undefined;
  }

  create(session: ChatSession): ChatSession {
    getDb()
      .prepare(
        `INSERT INTO sessions (id, title, provider_id, model_id, message_count, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        session.id,
        session.title,
        session.providerId,
        session.modelId,
        session.messageCount,
        session.createdAt,
        session.updatedAt,
      );
    return session;
  }

  update(id: string, updates: Partial<ChatSession>): ChatSession | undefined {
    const existing = this.getById(id);
    if (!existing) return undefined;

    const updated = { ...existing, ...updates };
    getDb()
      .prepare(
        `UPDATE sessions SET title = ?, provider_id = ?, model_id = ?, message_count = ?, updated_at = ?
       WHERE id = ?`,
      )
      .run(
        updated.title,
        updated.providerId,
        updated.modelId,
        updated.messageCount,
        updated.updatedAt,
        id,
      );
    return updated;
  }

  delete(id: string): boolean {
    const result = getDb().prepare('DELETE FROM sessions WHERE id = ?').run(id);
    return result.changes > 0;
  }
}
