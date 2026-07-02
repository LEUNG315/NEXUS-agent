import { app, BrowserWindow } from 'electron';
import { createMainWindow, getMainWindow } from './windows.js';
import { AppService } from './services/AppService.js';
import { createTray, destroyTray } from './tray.js';
import { registerShortcuts, unregisterShortcuts } from './shortcuts.js';
import { setupAutoUpdater, destroyAutoUpdater } from './updater.js';

let appService: AppService;

app.whenReady().then(async () => {
  appService = new AppService();
  await appService.initialize();

  const mainWindow = createMainWindow();

  // System tray
  createTray(mainWindow);

  // Global shortcuts
  registerShortcuts(mainWindow);

  // Auto-updater (skip in development)
  if (app.isPackaged) {
    setupAutoUpdater(mainWindow);
  }

  // Minimize to tray instead of closing
  mainWindow.on('close', (event) => {
    if (!app.isPackaged) return; // Allow normal close in dev
    event.preventDefault();
    mainWindow.hide();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    const mainWindow = createMainWindow();
    createTray(mainWindow);
    registerShortcuts(mainWindow);
  } else {
    const win = getMainWindow();
    if (win) {
      win.show();
      win.focus();
    }
  }
});

app.on('will-quit', async () => {
  await appService?.shutdown();
  unregisterShortcuts();
  destroyTray();
  destroyAutoUpdater();
});
