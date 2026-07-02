import { getDb } from '../Database.js';

export interface UsageEntry {
  id: string;
  sessionId: string;
  providerId: string;
  modelId: string;
  inputTokens: number;
  outputTokens: number;
  cost: number;
  createdAt: string;
}

export class UsageRepository {
  log(entry: UsageEntry): UsageEntry {
    getDb()
      .prepare(
        `INSERT INTO usage_log (id, session_id, provider_id, model_id, input_tokens, output_tokens, cost, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        entry.id,
        entry.sessionId,
        entry.providerId,
        entry.modelId,
        entry.inputTokens,
        entry.outputTokens,
        entry.cost,
        entry.createdAt,
      );
    return entry;
  }

  getSessionUsage(sessionId: string): { totalTokens: number; totalCost: number } {
    const row = getDb()
      .prepare(
        `SELECT COALESCE(SUM(input_tokens + output_tokens), 0) AS total_tokens,
                COALESCE(SUM(cost), 0) AS total_cost
         FROM usage_log WHERE session_id = ?`,
      )
      .get(sessionId) as { total_tokens: number; total_cost: number };

    return { totalTokens: row.total_tokens, totalCost: row.total_cost };
  }

  getTotalUsage(): { totalTokens: number; totalCost: number } {
    const row = getDb()
      .prepare(
        `SELECT COALESCE(SUM(input_tokens + output_tokens), 0) AS total_tokens,
                COALESCE(SUM(cost), 0) AS total_cost
         FROM usage_log`,
      )
      .get() as { total_tokens: number; total_cost: number };

    return { totalTokens: row.total_tokens, totalCost: row.total_cost };
  }

  getUsageByModel(): Array<{ modelId: string; tokens: number; cost: number }> {
    return getDb()
      .prepare(
        `SELECT model_id AS modelId,
                COALESCE(SUM(input_tokens + output_tokens), 0) AS tokens,
                COALESCE(SUM(cost), 0) AS cost
         FROM usage_log
         GROUP BY model_id
         ORDER BY cost DESC`,
      )
      .all() as Array<{ modelId: string; tokens: number; cost: number }>;
  }

  getDailyUsage(days: number = 30): Array<{ date: string; tokens: number }> {
    return getDb()
      .prepare(
        `SELECT date(created_at) AS date,
                COALESCE(SUM(input_tokens + output_tokens), 0) AS tokens
         FROM usage_log
         WHERE created_at >= date('now', ?)
         GROUP BY date(created_at)
         ORDER BY date ASC`,
      )
      .all(`-${days} days`) as Array<{ date: string; tokens: number }>;
  }

  getRequestCount(): number {
    const row = getDb()
      .prepare('SELECT COUNT(*) AS count FROM usage_log')
      .get() as { count: number };
    return row.count;
  }

  getActiveSessions(): number {
    const row = getDb()
      .prepare('SELECT COUNT(DISTINCT session_id) AS count FROM usage_log')
      .get() as { count: number };
    return row.count;
  }

  getCacheHitRatio(): number {
    const row = getDb()
      .prepare(
        `SELECT COALESCE(SUM(cache_read_tokens), 0) AS cache_read,
                COALESCE(SUM(input_tokens + output_tokens + cache_read_tokens), 0) AS total
         FROM usage_log`,
      )
      .get() as { cache_read: number; total: number };
    if (row.total === 0) return 0;
    return row.cache_read / row.total;
  }

  getCacheHitTrend(days: number = 14): Array<{ date: string; ratio: number }> {
    const rows = getDb()
      .prepare(
        `SELECT date(created_at) AS date,
                COALESCE(SUM(cache_read_tokens), 0) AS cache_read,
                COALESCE(SUM(input_tokens + output_tokens + cache_read_tokens), 0) AS total
         FROM usage_log
         WHERE created_at >= date('now', ?)
         GROUP BY date(created_at)
         ORDER BY date ASC`,
      )
      .all(`-${days} days`) as Array<{ date: string; cache_read: number; total: number }>;
    return rows.map((r) => ({
      date: r.date,
      ratio: r.total > 0 ? r.cache_read / r.total : 0,
    }));
  }
}
