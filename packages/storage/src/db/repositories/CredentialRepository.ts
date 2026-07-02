import { getDb } from '../Database.js';
import type { ApiKeyCredential } from '@nexus-ai/shared';

export class CredentialRepository {
  listByConnection(connectionId: string): ApiKeyCredential[] {
    const rows = getDb()
      .prepare('SELECT * FROM api_credentials WHERE connection_id = ? ORDER BY created_at ASC')
      .all(connectionId) as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      id: r.id as string,
      connectionId: r.connection_id as string,
      label: r.label as string,
      createdAt: r.created_at as string,
    })) as ApiKeyCredential[];
  }

  listAll(): ApiKeyCredential[] {
    const rows = getDb()
      .prepare('SELECT * FROM api_credentials ORDER BY created_at ASC')
      .all() as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      id: r.id as string,
      connectionId: r.connection_id as string,
      label: r.label as string,
      createdAt: r.created_at as string,
    })) as ApiKeyCredential[];
  }

  create(credential: ApiKeyCredential): ApiKeyCredential {
    getDb()
      .prepare(
        'INSERT INTO api_credentials (id, connection_id, label, created_at) VALUES (?, ?, ?, ?)',
      )
      .run(credential.id, credential.connectionId, credential.label, credential.createdAt);
    return credential;
  }

  getById(id: string): ApiKeyCredential | undefined {
    const row = getDb()
      .prepare('SELECT * FROM api_credentials WHERE id = ?')
      .get(id) as Record<string, unknown> | undefined;

    if (!row) return undefined;
    return {
      id: row.id as string,
      connectionId: row.connection_id as string,
      label: row.label as string,
      createdAt: row.created_at as string,
    };
  }

  delete(id: string): boolean {
    const result = getDb()
      .prepare('DELETE FROM api_credentials WHERE id = ?')
      .run(id);
    return result.changes > 0;
  }
}
