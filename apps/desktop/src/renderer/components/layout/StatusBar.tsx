import React from 'react';

export const StatusBar: React.FC = () => {
  // In a real implementation, this would subscribe to usage store
  return (
    <footer className="status-bar">
      <span className="status-item">Portable AI v0.1.0</span>
      <span className="status-item">Sessions: --</span>
      <span className="status-item">Tokens: 0</span>
      <span className="status-item">Cost: $0.00</span>
    </footer>
  );
};
