import React, { useState, useMemo } from 'react';
import { useChatStore } from '../../stores/chatStore.js';
import { useUiStore } from '../../stores/uiStore.js';
import { ipc } from '../../lib/ipc.js';

export const SessionPanel: React.FC = () => {
  const sessions = useChatStore((s) => s.sessions);
  const activeSessionId = useChatStore((s) => s.activeSessionId);
  const setActiveSession = useChatStore((s) => s.setActiveSession);
  const setSessions = useChatStore((s) => s.setSessions);
  const setMessages = useChatStore((s) => s.setMessages);
  const setActiveModal = useUiStore((s) => s.setActiveModal);
  const [searchQuery, setSearchQuery] = useState('');

  const filteredSessions = useMemo(() => {
    if (!searchQuery.trim()) return sessions;
    const q = searchQuery.toLowerCase();
    return sessions.filter((s) => s.title.toLowerCase().includes(q));
  }, [sessions, searchQuery]);

  const handleNewSession = () => {
    setActiveModal('new-session');
  };

  const handleSelectSession = async (id: string) => {
    setActiveSession(id);
    try {
      const msgs = await ipc.session.getMessages(id);
      setMessages(msgs);
    } catch (err) {
      console.error('Failed to load messages:', err);
    }
  };

  const handleDeleteSession = async (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    try {
      await ipc.session.delete(id);
      setSessions(sessions.filter((s) => s.id !== id));
      if (activeSessionId === id) {
        setActiveSession('');
        setMessages([]);
      }
    } catch (err) {
      console.error('Failed to delete session:', err);
    }
  };

  const handleForkSession = async (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    try {
      const msgs = await ipc.session.getMessages(id);
      const original = sessions.find((s) => s.id === id);
      const forked = await ipc.session.create({
        id: '',
        title: `${original?.title || 'Session'} (fork)`,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        messageCount: msgs.length,
        modelId: original?.modelId || '',
        providerId: original?.providerId || '',
      });
      setSessions([forked, ...sessions]);
    } catch (err) {
      console.error('Failed to fork session:', err);
    }
  };

  const handleResumeSession = async (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    await handleSelectSession(id);
  };

  return (
    <div className="session-panel">
      <div className="session-panel-header">
        <span>Sessions</span>
        <button className="btn-icon" onClick={handleNewSession} title="New Session">
          +
        </button>
      </div>

      <div className="session-search">
        <input
          type="text"
          placeholder="Search sessions..."
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
        />
      </div>

      <div className="session-panel-items">
        {filteredSessions.length === 0 && (
          <p className="session-empty">
            {searchQuery ? 'No matching sessions.' : 'No sessions yet.'}
          </p>
        )}
        {filteredSessions.map((session) => (
          <button
            key={session.id}
            className={`session-item ${session.id === activeSessionId ? 'active' : ''}`}
            onClick={() => handleSelectSession(session.id)}
          >
            <div className="session-item-group">
              <span className="session-title">{session.title}</span>
              <span className="session-meta">{session.messageCount} msgs</span>
            </div>
            <div className="session-item-actions">
              <span
                className="session-item-action"
                title="Resume"
                onClick={(e) => handleResumeSession(e, session.id)}
              >
                &#9654;
              </span>
              <span
                className="session-item-action"
                title="Fork"
                onClick={(e) => handleForkSession(e, session.id)}
              >
                &#10697;
              </span>
              <span
                className="session-item-action delete"
                title="Delete"
                onClick={(e) => handleDeleteSession(e, session.id)}
              >
                &#10005;
              </span>
            </div>
          </button>
        ))}
      </div>

      <div className="session-panel-footer">
        {sessions.length} session{sessions.length !== 1 ? 's' : ''}
      </div>
    </div>
  );
};
