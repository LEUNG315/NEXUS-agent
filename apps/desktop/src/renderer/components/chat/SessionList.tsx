import React from 'react';
import { useChatStore } from '../../stores/chatStore.js';
import { useUiStore } from '../../stores/uiStore.js';

export const SessionList: React.FC = () => {
  const sessions = useChatStore((s) => s.sessions);
  const activeSessionId = useChatStore((s) => s.activeSessionId);
  const setActiveSession = useChatStore((s) => s.setActiveSession);
  const setActiveModal = useUiStore((s) => s.setActiveModal);

  const handleNewSession = () => {
    setActiveModal('new-session');
  };

  return (
    <div className="session-list">
      <div className="session-list-header">
        <span>Sessions</span>
        <button className="btn-icon" onClick={handleNewSession} title="New Session">
          +
        </button>
      </div>
      <div className="session-list-items">
        {sessions.length === 0 && (
          <p className="session-empty">No sessions yet.</p>
        )}
        {sessions.map((session) => (
          <button
            key={session.id}
            className={`session-item ${session.id === activeSessionId ? 'active' : ''}`}
            onClick={() => setActiveSession(session.id)}
          >
            <span className="session-title">{session.title}</span>
            <span className="session-meta">{session.messageCount} msgs</span>
          </button>
        ))}
      </div>
    </div>
  );
};
