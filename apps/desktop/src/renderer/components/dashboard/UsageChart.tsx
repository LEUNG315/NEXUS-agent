import React, { useRef, useEffect } from 'react';

interface UsageChartProps {
  data: Array<{ date: string; tokens: number }>;
}

export const UsageChart: React.FC<UsageChartProps> = ({ data }) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || data.length === 0) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    canvas.width = rect.width * dpr;
    canvas.height = rect.height * dpr;
    ctx.scale(dpr, dpr);

    const width = rect.width;
    const height = rect.height;
    const padding = { top: 16, right: 16, bottom: 32, left: 48 };
    const chartWidth = width - padding.left - padding.right;
    const chartHeight = height - padding.top - padding.bottom;

    const maxTokens = Math.max(...data.map((d) => d.tokens), 1);

    // Clear
    ctx.clearRect(0, 0, width, height);

    // Background
    ctx.fillStyle = '#1a1a2e';
    ctx.fillRect(0, 0, width, height);

    // Grid lines
    ctx.strokeStyle = '#2a2a4a';
    ctx.lineWidth = 0.5;
    const gridLines = 4;
    for (let i = 0; i <= gridLines; i++) {
      const y = padding.top + (chartHeight / gridLines) * i;
      ctx.beginPath();
      ctx.moveTo(padding.left, y);
      ctx.lineTo(width - padding.right, y);
      ctx.stroke();

      // Y-axis labels
      const val = Math.round(maxTokens - (maxTokens / gridLines) * i);
      ctx.fillStyle = '#a0a0b0';
      ctx.font = '11px sans-serif';
      ctx.textAlign = 'right';
      ctx.fillText(formatNumber(val), padding.left - 8, y + 4);
    }

    // Bars
    const barCount = data.length;
    const barGap = Math.min(12, chartWidth / barCount * 0.3);
    const barWidth = Math.max(4, (chartWidth - barGap * (barCount - 1)) / barCount);

    data.forEach((d, i) => {
      const x = padding.left + i * (barWidth + barGap);
      const barHeight = (d.tokens / maxTokens) * chartHeight;
      const y = padding.top + chartHeight - barHeight;

      // Bar
      ctx.fillStyle = '#4fc3f7';
      ctx.fillRect(x, y, barWidth, barHeight);

      // X-axis label (abbreviated date)
      const dateLabel = formatDateLabel(d.date);
      ctx.fillStyle = '#a0a0b0';
      ctx.font = '10px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(dateLabel, x + barWidth / 2, padding.top + chartHeight + 16);
    });
  }, [data]);

  if (data.length === 0) {
    return (
      <div className="chart-container">
        <h4>Daily Token Usage</h4>
        <div className="empty-state">
          <p>No usage data yet.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="chart-container">
      <h4>Daily Token Usage</h4>
      <canvas
        ref={canvasRef}
        className="usage-chart-canvas"
        style={{ width: '100%', height: '240px' }}
      />
    </div>
  );
};

function formatNumber(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(Math.round(n));
}

function formatDateLabel(dateStr: string): string {
  // Show MM/DD
  const parts = dateStr.split('-');
  if (parts.length === 3) return `${parts[1]}/${parts[2]}`;
  return dateStr.length > 5 ? dateStr.slice(5) : dateStr;
}
