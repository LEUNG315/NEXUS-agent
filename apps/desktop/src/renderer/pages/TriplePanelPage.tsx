// TriplePanelPage — real-time streaming view with thought chain + token chart + timer
// Phase 13.3: Three independent panels for monitoring active execution.
//  Panel 1: Streaming thought chain (live text delta)
//  Panel 2: Real-time token usage curve (Canvas-based)
//  Panel 3: Cumulative session timer + model/effort/mode indicators

import React, { useRef, useEffect, useState, useCallback } from 'react';
import { ipc } from '../lib/ipc.js';

interface TokenDataPoint {
  timeSec: number;
  tokens: number;
  cumulativeTokens: number;
}

interface StreamState {
  thoughtChain: string;
  tokenHistory: TokenDataPoint[];
  startTime: number | null;
  isStreaming: boolean;
  modelId: string;
  mode: string;
}

export const TriplePanelPage: React.FC = () => {
  const [state, setState] = useState<StreamState>({
    thoughtChain: '',
    tokenHistory: [],
    startTime: null,
    isStreaming: false,
    modelId: '—',
    mode: '—',
  });
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const chainRef = useRef<HTMLDivElement>(null);
  const timerRef = useRef<number | null>(null);
  const [elapsed, setElapsed] = useState(0);

  // Auto-scroll thought chain
  useEffect(() => {
    if (chainRef.current) {
      chainRef.current.scrollTop = chainRef.current.scrollHeight;
    }
  }, [state.thoughtChain]);

  // Timer
  useEffect(() => {
    if (state.isStreaming && state.startTime) {
      timerRef.current = window.setInterval(() => {
        setElapsed(Date.now() - (state.startTime ?? Date.now()));
      }, 100);
    } else {
      if (timerRef.current) { clearInterval(timerRef.current); timerRef.current = null; }
    }
    return () => { if (timerRef.current) clearInterval(timerRef.current); };
  }, [state.isStreaming, state.startTime]);

  // Token chart drawing
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    canvas.width = rect.width * dpr;
    canvas.height = rect.height * dpr;
    ctx.scale(dpr, dpr);

    const width = rect.width;
    const height = rect.height;
    const padding = { top: 10, right: 10, bottom: 24, left: 48 };

    // Background
    ctx.fillStyle = '#0d1117';
    ctx.fillRect(0, 0, width, height);

    const data = state.tokenHistory;
    if (data.length < 2) {
      ctx.fillStyle = '#a0a0b0';
      ctx.font = '12px monospace';
      ctx.textAlign = 'center';
      ctx.fillText('Waiting for data...', width / 2, height / 2);
      return;
    }

    const chartW = width - padding.left - padding.right;
    const chartH = height - padding.top - padding.bottom;
    const maxTokens = Math.max(...data.map(d => d.cumulativeTokens), 1);
    const maxTime = data[data.length - 1].timeSec;
    const minTime = data[0].timeSec;
    const timeRange = maxTime - minTime || 1;

    // Grid
    ctx.strokeStyle = '#21262d';
    ctx.lineWidth = 0.5;
    for (let i = 0; i <= 4; i++) {
      const y = padding.top + (chartH / 4) * i;
      ctx.beginPath(); ctx.moveTo(padding.left, y); ctx.lineTo(width - padding.right, y); ctx.stroke();
      ctx.fillStyle = '#8b949e';
      ctx.font = '11px monospace';
      ctx.textAlign = 'right';
      ctx.fillText(Math.round(maxTokens - (maxTokens / 4) * i).toString(), padding.left - 6, y + 4);
    }

    // Line chart
    ctx.beginPath();
    ctx.strokeStyle = '#58a6ff';
    ctx.lineWidth = 2;

    data.forEach((d, i) => {
      const x = padding.left + ((d.timeSec - minTime) / timeRange) * chartW;
      const y = padding.top + chartH - (d.cumulativeTokens / maxTokens) * chartH;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // Area fill
    ctx.lineTo(padding.left + chartW, padding.top + chartH);
    ctx.lineTo(padding.left, padding.top + chartH);
    ctx.closePath();
    ctx.fillStyle = 'rgba(88, 166, 255, 0.08)';
    ctx.fill();

    // X-axis labels
    const labelCount = Math.min(5, data.length);
    for (let i = 0; i < labelCount; i++) {
      const idx = Math.floor((i / (labelCount - 1)) * (data.length - 1));
      const d = data[idx];
      const x = padding.left + ((d.timeSec - minTime) / timeRange) * chartW;
      ctx.fillStyle = '#8b949e';
      ctx.font = '10px monospace';
      ctx.textAlign = 'center';
      ctx.fillText(`${d.timeSec.toFixed(1)}s`, x, padding.top + chartH + 16);
    }
  }, [state.tokenHistory]);

  const formatElapsed = (ms: number): string => {
    const sec = Math.floor(ms / 1000);
    const min = Math.floor(sec / 60);
    const hr = Math.floor(min / 60);
    return hr > 0
      ? `${hr}h ${min % 60}m ${sec % 60}s`
      : min > 0
        ? `${min}m ${sec % 60}s`
        : `${sec}s`;
  };

  return (
    <div className="triple-panel-page">
      {/* ── Panel 1: Thought Chain ──────────────────────── */}
      <div className="triple-panel thought-chain-panel">
        <div className="panel-header">
          <h3>Thought Chain</h3>
          <span className="panel-badge">{state.isStreaming ? 'Live' : 'Idle'}</span>
        </div>
        <div className="panel-body thought-chain-body" ref={chainRef}>
          {state.thoughtChain ? (
            <pre className="thought-chain-text">{state.thoughtChain}</pre>
          ) : (
            <p className="empty-state">No active stream. Start a chat to see live thoughts.</p>
          )}
        </div>
      </div>

      {/* ── Panel 2: Token Chart ─────────────────────────── */}
      <div className="triple-panel token-chart-panel">
        <div className="panel-header">
          <h3>Token Usage</h3>
          <span className="panel-stat">
            {state.tokenHistory.length > 0
              ? `${state.tokenHistory[state.tokenHistory.length - 1].cumulativeTokens.toLocaleString()} tokens`
              : '0 tokens'}
          </span>
        </div>
        <div className="panel-body token-chart-body">
          <canvas ref={canvasRef} style={{ width: '100%', height: '100%' }} />
        </div>
      </div>

      {/* ── Panel 3: Session Timer & Info ────────────────── */}
      <div className="triple-panel info-panel">
        <div className="panel-header">
          <h3>Session</h3>
        </div>
        <div className="panel-body info-panel-body">
          <div className="info-row">
            <span className="info-label">Elapsed</span>
            <span className="info-value timer-value">{formatElapsed(elapsed)}</span>
          </div>
          <div className="info-row">
            <span className="info-label">Status</span>
            <span className={`info-value status-badge status-${state.isStreaming ? 'active' : 'idle'}`}>
              {state.isStreaming ? 'Streaming' : 'Idle'}
            </span>
          </div>
          <div className="info-row">
            <span className="info-label">Model</span>
            <span className="info-value">{state.modelId}</span>
          </div>
          <div className="info-row">
            <span className="info-label">Mode</span>
            <span className="info-value">{state.mode}</span>
          </div>
          {state.tokenHistory.length > 0 && (
            <>
              <div className="info-row">
                <span className="info-label">Tokens/s</span>
                <span className="info-value">
                  {state.tokenHistory.length > 1
                    ? (state.tokenHistory[state.tokenHistory.length - 1].cumulativeTokens / Math.max(state.tokenHistory[state.tokenHistory.length - 1].timeSec, 0.1)).toFixed(1)
                    : '—'}
                </span>
              </div>
              <div className="info-row">
                <span className="info-label">Data points</span>
                <span className="info-value">{state.tokenHistory.length}</span>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
