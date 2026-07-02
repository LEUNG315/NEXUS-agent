import React from 'react';
import { Sidebar } from './components/layout/Sidebar.js';
import { MainPanel } from './components/layout/MainPanel.js';
import { TitleBar } from './components/layout/TitleBar.js';
import { StatusBar } from './components/layout/StatusBar.js';
import { ErrorBoundary } from './components/ErrorBoundary.js';
import { useUiStore } from './stores/uiStore.js';

export const App: React.FC = () => {
  const activePage = useUiStore((s) => s.activePage);

  return (
    <div className="app-shell">
      <TitleBar />
      <div className="app-body">
        <Sidebar />
        <ErrorBoundary>
          <MainPanel page={activePage} />
        </ErrorBoundary>
      </div>
      <StatusBar />
    </div>
  );
};
