import React, { useEffect, useRef } from 'react';

interface StreamingTextProps {
  content: string;
}

export const StreamingText: React.FC<StreamingTextProps> = ({ content }) => {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // Auto-scroll to bottom as content streams in
    const container = document.getElementById('chat-messages');
    if (container) {
      container.scrollTop = container.scrollHeight;
    }
  }, [content]);

  return (
    <div className="streaming-text" ref={ref}>
      {content}
      <span className="streaming-cursor">|</span>
    </div>
  );
};
