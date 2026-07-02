import React, { useState } from 'react';
import { useChatStore } from '../../stores/chatStore.js';
import { useProviderStore } from '../../stores/providerStore.js';
import { useUiStore } from '../../stores/uiStore.js';
import { ModelSelector } from './ModelSelector.js';

export const ChatInput: React.FC = () => {
  const [input, setInput] = useState('');
  const isStreaming = useChatStore((s) => s.isStreaming);
  const activeSessionId = useChatStore((s) => s.activeSessionId);
  const addMessage = useChatStore((s) => s.addMessage);
  const setStreaming = useChatStore((s) => s.setStreaming);
  const appendStreamingContent = useChatStore((s) => s.appendStreamingContent);
  const clearStreamingContent = useChatStore((s) => s.clearStreamingContent);
  const providers = useProviderStore((s) => s.providers);
  const activeProviderId = useProviderStore((s) => s.activeProviderId);

  const handleSend = async () => {
    if (!input.trim() || !activeSessionId || isStreaming) return;

    const content = input.trim();
    setInput('');

    // Add user message optimistically
    const userMessage = {
      id: crypto.randomUUID(),
      sessionId: activeSessionId,
      role: 'user' as const,
      content,
      createdAt: new Date().toISOString(),
    };
    addMessage(userMessage);

    // Start streaming
    setStreaming(true);
    clearStreamingContent();

    try {
      const { ipc } = await import('../../lib/ipc.js');
      const unsubscribe = ipc.chat.onStreamEvent((event) => {
        switch (event.type) {
          case 'text-delta':
            appendStreamingContent(event.content);
            break;
          case 'done': {
            const assistantMessage = {
              id: crypto.randomUUID(),
              sessionId: activeSessionId,
              role: 'assistant' as const,
              content: useChatStore.getState().streamingContent,
              tokenUsage: event.usage,
              createdAt: new Date().toISOString(),
            };
            addMessage(assistantMessage);
            clearStreamingContent();
            setStreaming(false);
            unsubscribe();
            break;
          }
          case 'error':
            console.error('Stream error:', event.error);
            setStreaming(false);
            unsubscribe();
            break;
        }
      });

      ipc.chat.stream({
        sessionId: activeSessionId,
        messages: [
          ...useChatStore.getState().messages,
          userMessage,
        ],
        providerId: activeProviderId ?? '',
        modelId: 'gpt-4o',
      });
    } catch (err) {
      console.error('Failed to send message:', err);
      setStreaming(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  return (
    <div className="chat-input-area">
      <ModelSelector />
      <textarea
        className="chat-input"
        value={input}
        onChange={(e) => setInput(e.target.value)}
        onKeyDown={handleKeyDown}
        placeholder="Type a message... (Enter to send, Shift+Enter for new line)"
        rows={2}
        disabled={isStreaming || !activeProviderId}
      />
      <button
        className="chat-send-btn"
        onClick={handleSend}
        disabled={isStreaming || !input.trim() || !activeProviderId}
      >
        {isStreaming ? '...' : 'Send'}
      </button>
    </div>
  );
};
