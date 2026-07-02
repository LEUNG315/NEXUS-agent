import { ipcMain } from 'electron';
import { IPC_CHANNELS } from '@nexus-ai/shared';
import type { DashboardStatsResponse } from '@nexus-ai/shared';
import { UsageRepository, SessionRepository, MessageRepository } from '@nexus-ai/storage';

let usageRepo: UsageRepository | null = null;
let sessionRepo: SessionRepository | null = null;
let messageRepo: MessageRepository | null = null;

export function setDashboardRepositories(
  usage: UsageRepository,
  session: SessionRepository,
  message: MessageRepository,
): void {
  usageRepo = usage;
  sessionRepo = session;
  messageRepo = message;
}

export function registerDashboardIpc(): void {
  ipcMain.handle(
    IPC_CHANNELS.DASHBOARD_STATS,
    async (): Promise<DashboardStatsResponse> => {
      if (!usageRepo) {
        return {
          totalTokens: 0,
          totalCost: 0,
          requestCount: 0,
          activeSessions: 0,
          cacheHitRatio: 0,
          cacheHitTrend: [],
          usageByModel: [],
          sessionBreakdown: [],
          dailyUsage: [],
        };
      }

      const total = usageRepo.getTotalUsage();
      const usageByModel = usageRepo.getUsageByModel();
      const dailyUsage = usageRepo.getDailyUsage(30);
      const requestCount = usageRepo.getRequestCount();
      const activeSessions = usageRepo.getActiveSessions();
      const cacheHitRatio = usageRepo.getCacheHitRatio();
      const cacheHitTrend = usageRepo.getCacheHitTrend(14);

      // Build session breakdown
      const sessionBreakdown: DashboardStatsResponse['sessionBreakdown'] = [];
      if (sessionRepo) {
        const sessions = sessionRepo.list();
        for (const s of sessions) {
          const sessionUsage = usageRepo.getSessionUsage(s.id);
          const msgCount = s.messageCount ?? 0;
          if (sessionUsage.totalTokens > 0 || msgCount > 0) {
            sessionBreakdown.push({
              sessionId: s.id,
              sessionTitle: s.title,
              tokens: sessionUsage.totalTokens,
              cost: sessionUsage.totalCost,
              messageCount: msgCount,
            });
          }
        }
      }

      return {
        totalTokens: total.totalTokens,
        totalCost: total.totalCost,
        requestCount,
        activeSessions,
        cacheHitRatio,
        cacheHitTrend,
        usageByModel,
        sessionBreakdown,
        dailyUsage,
      };
    },
  );
}
