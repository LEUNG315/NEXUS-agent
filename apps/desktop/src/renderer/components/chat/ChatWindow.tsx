import React from 'react';
import { useChatStore } from '../../stores/chatStore.js';
import { useUiStore } from '../../stores/uiStore.js';
import { ChatInput } from './ChatInput.js';
import { MessageBubble } from './MessageBubble.js';
import { StreamingText } from './StreamingText.js';

export const ChatWindow: React.FC = () => {
  const messages = useChatStore((s) => s.messages);
  const isStreaming = useChatStore((s) => s.isStreaming);
  const streamingContent = useChatStore((s) => s.streamingContent);
  const activeSessionId = useChatStore((s) => s.activeSessionId);
  const setActiveModal = useUiStore((s) => s.setActiveModal);

  if (!activeSessionId) {
    return (
      <div className="chat-window empty">
        <div className="empty-state">
          <h2>Welcome to Portable AI</h2>
          <p>Create a new session or select one from the sidebar to start chatting.</p>
          <button
            className="btn-primary"
            onClick={() => setActiveModal('new-session')}
          >
            New Session
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="chat-window">
      <div className="chat-messages" id="chat-messages">
        {messages.length === 0 && !isStreaming && (
          <div className="empty-state">
            <p>Send a message to start the conversation.</p>
          </div>
        )}
        {messages.map((msg) => (
          <MessageBubble key={msg.id} message={msg} />
        ))}
        {isStreaming && streamingContent && (
          <div className="message-bubble assistant">
            <StreamingText content={streamingContent} />
          </div>
        )}
        {isStreaming && !streamingContent && (
          <div className="message-bubble assistant">
            <span className="loading-dots">Thinking</span>
          </div>
        )}
      </div>
      <ChatInput />
    </div>
  );
};
