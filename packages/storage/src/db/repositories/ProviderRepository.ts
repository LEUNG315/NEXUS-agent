import { getDb } from '../Database.js';
import type { ProviderConnection, ProviderType } from '@nexus-ai/shared';

export class ProviderRepository {
  list(): ProviderConnection[] {
    const rows = getDb()
      .prepare('SELECT * FROM provider_connections ORDER BY created_at ASC')
      .all() as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      ...r,
      enabled: Boolean(r.enabled),
      models: JSON.parse(r.models as string),
    })) as unknown as ProviderConnection[];
  }

  getById(id: string): ProviderConnection | undefined {
    const row = getDb()
      .prepare('SELECT * FROM provider_connections WHERE id = ?')
      .get(id) as Record<string, unknown> | undefined;

    if (!row) return undefined;
    return {
      ...row,
      enabled: Boolean(row.enabled),
      models: JSON.parse(row.models as string),
    } as unknown as ProviderConnection;
  }

  getByType(type: ProviderType): ProviderConnection[] {
    const rows = getDb()
      .prepare('SELECT * FROM provider_connections WHERE type = ? ORDER BY created_at ASC')
      .all(type) as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      ...r,
      enabled: Boolean(r.enabled),
      models: JSON.parse(r.models as string),
    })) as unknown as ProviderConnection[];
  }

  create(config: ProviderConnection): ProviderConnection {
    getDb()
      .prepare(
        `INSERT INTO provider_connections (id, name, type, base_url, enabled, models, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        config.id,
        config.name,
        config.type,
        config.baseUrl,
        config.enabled ? 1 : 0,
        JSON.stringify(config.models),
        config.createdAt,
        config.updatedAt,
      );
    return config;
  }

  update(config: ProviderConnection): ProviderConnection | undefined {
    const existing = this.getById(config.id);
    if (!existing) return undefined;

    getDb()
      .prepare(
        `UPDATE provider_connections SET name = ?, type = ?, base_url = ?, enabled = ?, models = ?, updated_at = ?
       WHERE id = ?`,
      )
      .run(
        config.name,
        config.type,
        config.baseUrl,
        config.enabled ? 1 : 0,
        JSON.stringify(config.models),
        config.updatedAt,
        config.id,
      );
    return config;
  }

  delete(id: string): boolean {
    const result = getDb()
      .prepare('DELETE FROM provider_connections WHERE id = ?')
      .run(id);
    return result.changes > 0;
  }
}
