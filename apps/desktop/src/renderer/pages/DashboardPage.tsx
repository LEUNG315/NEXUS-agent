import React, { useEffect, useState } from 'react';
import { UsageChart } from '../components/dashboard/UsageChart.js';
import { CostBreakdown } from '../components/dashboard/CostBreakdown.js';
import { ipc } from '../lib/ipc.js';
import type { DashboardStatsResponse } from '@nexus-ai/shared';

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(Math.round(n));
}

function formatPercent(n: number): string {
  return `${(n * 100).toFixed(1)}%`;
}

function trendLabel(ratios: Array<{ date: string; ratio: number }>): string {
  if (ratios.length < 2) return 'stable';
  const last = ratios[ratios.length - 1].ratio;
  const prev = ratios[ratios.length - 2].ratio;
  if (last > prev + 0.05) return 'improving';
  if (last < prev - 0.05) return 'degrading';
  return 'stable';
}

export const DashboardPage: React.FC = () => {
  const [stats, setStats] = useState<DashboardStatsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    async function loadStats() {
      try {
        const result = await ipc.dashboard.stats();
        if (!cancelled) setStats(result);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Failed to load dashboard stats');
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    loadStats();
    return () => { cancelled = true; };
  }, []);

  if (loading) {
    return (
      <div className="dashboard-page">
        <h2>Dashboard</h2>
        <p className="loading-text">Loading...</p>
      </div>
    );
  }

  if (error) {
    return (
      <div className="dashboard-page">
        <h2>Dashboard</h2>
        <p className="error-message">{error}</p>
      </div>
    );
  }

  if (!stats) {
    return (
      <div className="dashboard-page">
        <h2>Dashboard</h2>
        <div className="empty-state">
          <p>No usage data available.</p>
        </div>
      </div>
    );
  }

  const cacheTrend = trendLabel(stats.cacheHitTrend);

  return (
    <div className="dashboard-page">
      <h2>Dashboard</h2>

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

      <div className="dashboard-charts">
        <UsageChart data={stats.dailyUsage} />
        <CostBreakdown data={stats.usageByModel.map((m) => ({ modelId: m.modelId, cost: m.cost }))} />
      </div>

      {stats.cacheHitTrend.length > 0 && (
        <div className="dashboard-section">
          <h3>Cache Hit Rate Trend</h3>
          <div className="chart-container">
            <div className="cache-trend-bars">
              {stats.cacheHitTrend.slice(-14).map((point) => (
                <div key={point.date} className="cache-trend-bar-group">
                  <div className="cache-trend-bar-track">
                    <div
                      className="cache-trend-bar-fill"
                      style={{ height: `${Math.min(point.ratio * 100, 100)}%` }}
                    />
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

      {stats.sessionBreakdown.length > 0 && (
        <div className="dashboard-section">
          <h3>Session Usage</h3>
          <div className="dashboard-table-wrapper">
            <table className="dashboard-table">
              <thead>
                <tr>
                  <th>Session</th>
                  <th>Tokens</th>
                  <th>Messages</th>
                  <th>Cost</th>
                </tr>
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
