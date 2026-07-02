import React from 'react';
import type { ToolCall, ToolResult } from '@nexus-ai/shared';

interface ToolCallCardProps {
  toolCall: ToolCall;
  result?: ToolResult;
}

export const ToolCallCard: React.FC<ToolCallCardProps> = ({ toolCall, result }) => {
  return (
    <div className="tool-call-card">
      <div className="tool-call-header">
        Tool: {toolCall.name}
      </div>
      {result ? (
        <div className="tool-call-result">
          {result.error ? (
            <span className="error-message">Error: {result.error}</span>
          ) : (
            <span>{result.output.slice(0, 500)}{result.output.length > 500 ? '...' : ''}</span>
          )}
        </div>
      ) : (
        <div className="tool-call-header">Running...</div>
      )}
    </div>
  );
};
