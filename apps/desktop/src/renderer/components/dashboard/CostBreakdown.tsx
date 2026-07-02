import React from 'react';

interface CostBreakdownProps {
  data: Array<{ modelId: string; cost: number }>;
}

export const CostBreakdown: React.FC<CostBreakdownProps> = ({ data }) => {
  if (data.length === 0) {
    return (
      <div className="chart-container">
        <h4>Cost by Model</h4>
        <div className="empty-state">
          <p>No cost data yet.</p>
        </div>
      </div>
    );
  }

  const maxCost = Math.max(...data.map((d) => d.cost), 0.0001);

  return (
    <div className="chart-container">
      <h4>Cost by Model</h4>
      <div className="cost-breakdown-bars">
        {data.map((item) => {
          const pct = (item.cost / maxCost) * 100;
          return (
            <div key={item.modelId} className="cost-bar-row">
              <span className="cost-bar-label">{item.modelId}</span>
              <div className="cost-bar-track">
                <div
                  className="cost-bar-fill"
                  style={{ width: `${pct}%` }}
                />
              </div>
              <span className="cost-bar-value">${item.cost.toFixed(4)}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
};
