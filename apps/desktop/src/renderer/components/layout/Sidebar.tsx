import React from 'react';
import { useUiStore } from '../../stores/uiStore.js';

export const Sidebar: React.FC = () => {
  const activePage = useUiStore((s) => s.activePage);
  const setPage = useUiStore((s) => s.setPage);

  return (
    <aside className="sidebar">
      <nav className="sidebar-nav">
        <button
          className={`sidebar-item ${activePage === 'chat' ? 'active' : ''}`}
          onClick={() => setPage('chat')}
        >
          Chat
        </button>
        <button
          className={`sidebar-item ${activePage === 'dashboard' ? 'active' : ''}`}
          onClick={() => setPage('dashboard')}
        >
          Dashboard
        </button>
        <button
          className={`sidebar-item ${activePage === 'diff' ? 'active' : ''}`}
          onClick={() => setPage('diff')}
        >
          Diff
        </button>
        <button
          className={`sidebar-item ${activePage === 'knowledge' ? 'active' : ''}`}
          onClick={() => setPage('knowledge')}
        >
          Knowledge
        </button>
        <button
          className={`sidebar-item ${activePage === 'stream' ? 'active' : ''}`}
          onClick={() => setPage('stream')}
        >
          Stream
        </button>
        <button
          className={`sidebar-item ${activePage === 'settings' ? 'active' : ''}`}
          onClick={() => setPage('settings')}
        >
          Settings
        </button>
      </nav>
    </aside>
  );
};
