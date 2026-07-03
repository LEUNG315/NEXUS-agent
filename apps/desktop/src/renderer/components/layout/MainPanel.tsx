import React from 'react';
import { ChatPage } from '../../pages/ChatPage.js';
import { DashboardPage } from '../../pages/DashboardPage.js';
import { DiffPage } from '../../pages/DiffPage.js';
import { KnowledgePage } from '../../pages/KnowledgePage.js';
import { SettingsPage } from '../../pages/SettingsPage.js';
import { TriplePanelPage } from '../../pages/TriplePanelPage.js';

interface MainPanelProps {
  page: string;
}

export const MainPanel: React.FC<MainPanelProps> = ({ page }) => {
  return (
    <main className="main-panel">
      {page === 'chat' && <ChatPage />}
      {page === 'dashboard' && <DashboardPage />}
      {page === 'diff' && <DiffPage />}
      {page === 'knowledge' && <KnowledgePage />}
      {page === 'settings' && <SettingsPage />}
      {page === 'stream' && <TriplePanelPage />}
    </main>
  );
};
