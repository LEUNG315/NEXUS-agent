import { ipcMain } from 'electron';
import { IPC_CHANNELS } from '@nexus-ai/shared';
import type { DashboardStatsResponse, EvolutionStatsResponse, MemoryTierStatsResponse } from '@nexus-ai/shared';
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

  // Phase 13: Evolution stats
  ipcMain.handle(
    IPC_CHANNELS.DASHBOARD_EVOLUTION,
    async (): Promise<EvolutionStatsResponse> => {
      try {
        // Lazy-load evolution modules from @nexus-ai/core
        const core = await import('@nexus-ai/core' as any).catch(() => null);
        if (!core) return emptyEvolution();

        const collector = new (core.ExperienceCollector as any)();
        const lessonGen = new (core.LessonGenerator as any)();
        const policy = new (core.PolicyUpdater as any)();
        const toolGen = new (core.ToolGeneration as any)();

        const stats = (collector as any).getStats();
        const lessons = (lessonGen as any).getLessons();
        const activePolicy = (policy as any).getPolicy();
        const generatedTools = (toolGen as any).getGeneratedTools();

        return {
          experienceCount: stats.totalEntries ?? 0,
          lessonCount: lessons.length ?? 0,
          confirmedLessons: lessons.filter((l: any) => l.confirmed).length ?? 0,
          activeRules: activePolicy.summary?.enabledRules ?? 0,
          generatedTools: generatedTools.length ?? 0,
          successRate: stats.successRate ?? 0,
          topTags: stats.byTag ?? [],
          recentLessons: lessons.filter((l: any) => l.confirmed).slice(0, 5).map((l: any) => ({
            condition: l.condition?.slice(0, 100) ?? '',
            recommendation: l.recommendation?.slice(0, 100) ?? '',
            confidence: l.confidence ?? 0,
            createdAt: l.createdAt ?? '',
          })),
        };
      } catch {
        return emptyEvolution();
      }
    },
  );

  // Phase 13: Memory tier stats
  ipcMain.handle(
    IPC_CHANNELS.DASHBOARD_MEMORY,
    async (): Promise<MemoryTierStatsResponse> => {
      try {
        const { existsSync } = await import('node:fs');
        const { resolve } = await import('node:path');
        const cwd = process.cwd();

        const tiers: MemoryTierStatsResponse['tiers'] = [];

        // L1: Working memory — check .nexus/experience/ for recent entries
        const expDir = resolve(cwd, '.nexus', 'experience');
        let l1Count = 0;
        let l1LastHit: string | null = null;
        if (existsSync(expDir)) {
          const { readdirSync, statSync } = await import('node:fs');
          try {
            const files = readdirSync(expDir).filter(f => f.endsWith('.json'));
            l1Count = files.length;
            let latest = 0;
            for (const f of files) {
              const s = statSync(resolve(expDir, f));
              if (s.mtimeMs > latest) { latest = s.mtimeMs; l1LastHit = new Date(latest).toISOString(); }
            }
          } catch { /* ignore */ }
        }
        tiers.push({ tier: 'L1', label: 'Working Memory', entryCount: l1Count, lastHitAt: l1LastHit, hitRate: l1Count > 0 ? 1.0 : 0, storageBytes: l1Count * 2048 });

        // L2: Project memory — .nexus/state/
        const stateDir = resolve(cwd, '.nexus', 'state');
        let l2Count = 0;
        if (existsSync(stateDir)) {
          try {
            const { readdirSync } = await import('node:fs');
            l2Count = readdirSync(stateDir).filter(f => f.endsWith('.json') || f.endsWith('.db')).length;
          } catch { /* ignore */ }
        }
        tiers.push({ tier: 'L2', label: 'Project Memory', entryCount: l2Count, lastHitAt: null, hitRate: l2Count > 0 ? 0.5 : 0, storageBytes: l2Count * 8192 });

        // L3: Experience — .nexus/experience/
        tiers.push({ tier: 'L3', label: 'Experience', entryCount: l1Count, lastHitAt: l1LastHit, hitRate: l1Count > 0 ? 0.3 : 0, storageBytes: l1Count * 4096 });

        // L4: Scientific knowledge — .nexus/knowledge/
        const kbDir = resolve(cwd, '.nexus', 'knowledge');
        let l4Count = 0;
        if (existsSync(kbDir)) {
          try {
            const { readdirSync } = await import('node:fs');
            l4Count = readdirSync(kbDir).filter(f => f.endsWith('.json')).length;
          } catch { /* ignore */ }
        }
        tiers.push({ tier: 'L4', label: 'Scientific Knowledge', entryCount: l4Count, lastHitAt: null, hitRate: l4Count > 0 ? 0.15 : 0, storageBytes: l4Count * 16384 });

        return { tiers };
      } catch {
        return { tiers: [] };
      }
    },
  );
}

function emptyEvolution(): EvolutionStatsResponse {
  return {
    experienceCount: 0,
    lessonCount: 0,
    confirmedLessons: 0,
    activeRules: 0,
    generatedTools: 0,
    successRate: 0,
    topTags: [],
    recentLessons: [],
  };
}
