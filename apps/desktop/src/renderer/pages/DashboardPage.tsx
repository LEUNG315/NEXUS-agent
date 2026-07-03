// DashboardPage — enhanced with Phase 13 evolution + memory tier cards
import React, { useEffect, useState } from 'react';
import { UsageChart } from '../components/dashboard/UsageChart.js';
import { CostBreakdown } from '../components/dashboard/CostBreakdown.js';
import { ipc } from '../lib/ipc.js';
import type { DashboardStatsResponse, EvolutionStatsResponse, MemoryTierStatsResponse } from '@nexus-ai/shared';

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(Math.round(n));
}

function formatPercent(n: number): string { return `${(n * 100).toFixed(1)}%`; }
function formatBytes(n: number): string {
  if (n >= 1_048_576) return `${(n / 1_048_576).toFixed(1)}MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(0)}KB`;
  return `${n}B`;
}

function trendLabel(ratios: Array<{ date: string; ratio: number }>): string {
  if (ratios.length < 2) return 'stable';
  const last = ratios[ratios.length - 1].ratio;
  const prev = ratios[ratios.length - 2].ratio;
  if (last > prev + 0.05) return 'improving';
  if (last < prev - 0.05) return 'degrading';
  return 'stable';
}

const TIER_COLORS: Record<string, string> = {
  L1: '#4fc3f7', L2: '#66bb6a', L3: '#ffb74d', L4: '#ce93d8',
};

export const DashboardPage: React.FC = () => {
  const [stats, setStats] = useState<DashboardStatsResponse | null>(null);
  const [evolution, setEvolution] = useState<EvolutionStatsResponse | null>(null);
  const [memory, setMemory] = useState<MemoryTierStatsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function loadAll() {
      try {
        const [usage, evo, mem] = await Promise.all([
          ipc.dashboard.stats(),
          ipc.dashboard.evolution().catch(() => null as EvolutionStatsResponse | null),
          ipc.dashboard.memory().catch(() => null as MemoryTierStatsResponse | null),
        ]);
        if (!cancelled) { setStats(usage); setEvolution(evo); setMemory(mem); }
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Failed to load');
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    loadAll();
    return () => { cancelled = true; };
  }, []);

  if (loading) return <div className="dashboard-page"><h2>Dashboard</h2><p className="loading-text">Loading...</p></div>;
  if (error) return <div className="dashboard-page"><h2>Dashboard</h2><p className="error-message">{error}</p></div>;
  if (!stats) return <div className="dashboard-page"><h2>Dashboard</h2><div className="empty-state"><p>No usage data available.</p></div></div>;

  const cacheTrend = trendLabel(stats.cacheHitTrend);

  return (
    <div className="dashboard-page">
      <h2>Dashboard</h2>

      {/* ── Usage Stats Grid ─────────────────────────────── */}
      <div className="stats-grid">
        <div className="stat-card">
          <span className="stat-label">Total Tokens</span>
          <span className="stat-value">{formatTokens(stats.totalTokens)}</span>
        </div>
        <div className="stat-card">
          <span className="stat-label">Total Cost</span>
          <span className="stat-value">${stats.totalCost.toFixed(4)}</span>
        </div>
        <div className="stat-card">
          <span className="stat-label">Cache Hit Ratio</span>
          <span className="stat-value">{formatPercent(stats.cacheHitRatio)}</span>
          <span className={`stat-trend trend-${cacheTrend}`}>
            {cacheTrend === 'improving' ? '↑ Improving' : cacheTrend === 'degrading' ? '↓ Degrading' : '→ Stable'}
          </span>
        </div>
        <div className="stat-card">
          <span className="stat-label">Requests</span>
          <span className="stat-value">{stats.requestCount}</span>
        </div>
        <div className="stat-card">
          <span className="stat-label">Active Sessions</span>
          <span className="stat-value">{stats.activeSessions}</span>
        </div>
      </div>

      {/* ── Evolution Stats (Phase 13) ───────────────────── */}
      {evolution && (
        <div className="dashboard-section">
          <h3>🧬 Evolution</h3>
          <div className="stats-grid stats-grid-small">
            <div className="stat-card">
              <span className="stat-label">Experiences</span>
              <span className="stat-value">{evolution.experienceCount}</span>
            </div>
            <div className="stat-card">
              <span className="stat-label">Lessons</span>
              <span className="stat-value">{evolution.lessonCount}<span className="stat-sub"> / {evolution.confirmedLessons} confirmed</span></span>
            </div>
            <div className="stat-card">
              <span className="stat-label">Active Rules</span>
              <span className="stat-value">{evolution.activeRules}</span>
            </div>
            <div className="stat-card">
              <span className="stat-label">Generated Tools</span>
              <span className="stat-value">{evolution.generatedTools}</span>
            </div>
            <div className="stat-card">
              <span className="stat-label">Success Rate</span>
              <span className="stat-value">{evolution.successRate}%</span>
            </div>
          </div>
          {evolution.recentLessons.length > 0 && (
            <div className="dashboard-subsection">
              <h4>Recent Lessons</h4>
              <div className="dashboard-table-wrapper">
                <table className="dashboard-table">
                  <thead>
                    <tr><th>Condition</th><th>Recommendation</th><th>Confidence</th></tr>
                  </thead>
                  <tbody>
                    {evolution.recentLessons.slice(0, 5).map((l, i) => (
                      <tr key={i}>
                        <td>{l.condition.slice(0, 80)}</td>
                        <td>{l.recommendation.slice(0, 100)}</td>
                        <td>{Math.round(l.confidence * 100)}%</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ── Memory Tier Cards (Phase 13) ─────────────────── */}
      {memory && (
        <div className="dashboard-section">
          <h3>🧠 Memory Tiers</h3>
          <div className="stats-grid stats-grid-small">
            {memory.tiers.map((tier) => (
              <div key={tier.tier} className="stat-card" style={{ borderLeft: `3px solid ${TIER_COLORS[tier.tier]}` }}>
                <span className="stat-label">{tier.tier}: {tier.label}</span>
                <span className="stat-value">{tier.entryCount} entries</span>
                <div className="stat-details">
                  <span>Hit rate: {formatPercent(tier.hitRate)}</span>
                  <span> · {formatBytes(tier.storageBytes)}</span>
                  {tier.lastHitAt && (
                    <span className="stat-sub"> · Last hit: {new Date(tier.lastHitAt).toLocaleDateString()}</span>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ── Charts ────────────────────────────────────────── */}
      <div className="dashboard-charts">
        <UsageChart data={stats.dailyUsage} />
        <CostBreakdown data={stats.usageByModel.map((m) => ({ modelId: m.modelId, cost: m.cost }))} />
      </div>

      {/* ── Cache Trend ───────────────────────────────────── */}
      {stats.cacheHitTrend.length > 0 && (
        <div className="dashboard-section">
          <h3>Cache Hit Rate Trend</h3>
          <div className="chart-container">
            <div className="cache-trend-bars">
              {stats.cacheHitTrend.slice(-14).map((point) => (
                <div key={point.date} className="cache-trend-bar-group">
                  <div className="cache-trend-bar-track">
                    <div className="cache-trend-bar-fill" style={{ height: `${Math.min(point.ratio * 100, 100)}%` }} />
                  </div>
                  <span className="cache-trend-bar-label">
                    {new Date(point.date).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* ── Session Breakdown ─────────────────────────────── */}
      {stats.sessionBreakdown.length > 0 && (
        <div className="dashboard-section">
          <h3>Session Usage</h3>
          <div className="dashboard-table-wrapper">
            <table className="dashboard-table">
              <thead>
                <tr><th>Session</th><th>Tokens</th><th>Messages</th><th>Cost</th></tr>
              </thead>
              <tbody>
                {stats.sessionBreakdown.map((s) => (
                  <tr key={s.sessionId}>
                    <td>{s.sessionTitle || s.sessionId.slice(0, 8)}</td>
                    <td>{formatTokens(s.tokens)}</td>
                    <td>{s.messageCount}</td>
                    <td>${s.cost.toFixed(4)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};
