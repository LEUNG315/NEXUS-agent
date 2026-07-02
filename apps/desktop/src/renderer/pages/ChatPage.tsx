import React from 'react';
import { SessionPanel } from '../components/chat/SessionPanel.js';
import { ChatWindow } from '../components/chat/ChatWindow.js';

export const ChatPage: React.FC = () => {
  return (
    <div className="chat-page">
      <SessionPanel />
      <ChatWindow />
    </div>
  );
};
