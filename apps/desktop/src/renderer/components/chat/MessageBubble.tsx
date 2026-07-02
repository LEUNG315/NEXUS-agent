import React from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { UnifiedMessage } from '@nexus-ai/shared';

interface MessageBubbleProps {
  message: UnifiedMessage;
}

export const MessageBubble: React.FC<MessageBubbleProps> = ({ message }) => {
  const isUser = message.role === 'user';
  const isSystem = message.role === 'system';

  if (isSystem) return null;

  return (
    <div className={`message-bubble ${message.role}`}>
      <div className="message-role">
        {isUser ? 'You' : 'Assistant'}
      </div>
      <div className="message-content">
        <ReactMarkdown remarkPlugins={[remarkGfm]}>
          {message.content}
        </ReactMarkdown>
      </div>
      {message.tokenUsage && (
        <div className="message-usage">
          {message.tokenUsage.totalTokens} tokens
        </div>
      )}
    </div>
  );
};
