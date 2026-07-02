import { globalShortcut, BrowserWindow, app } from 'electron';

export function registerShortcuts(mainWindow: BrowserWindow): void {
  const toggleModifier = process.platform === 'darwin' ? 'Cmd' : 'Ctrl';

  // Ctrl+Space or Cmd+Space to toggle window visibility
  globalShortcut.register(`${toggleModifier}+Space`, () => {
    if (mainWindow.isVisible() && mainWindow.isFocused()) {
      mainWindow.hide();
    } else {
      mainWindow.show();
      mainWindow.focus();
    }
  });

  // Ctrl+Shift+I or Cmd+Shift+I for devtools (only when not packaged)
  if (!app.isPackaged || process.env.NODE_ENV === 'development') {
    globalShortcut.register(`${toggleModifier}+Shift+I`, () => {
      mainWindow.webContents.toggleDevTools();
    });
  }

  // Ctrl+Shift+L or Cmd+Shift+L to toggle sidebar
  globalShortcut.register(`${toggleModifier}+Shift+L`, () => {
    mainWindow.webContents.send('toggle-sidebar');
  });

  // Ctrl+Shift+N or Cmd+Shift+N for new session
  globalShortcut.register(`${toggleModifier}+Shift+N`, () => {
    mainWindow.webContents.send('new-session');
  });
}

export function unregisterShortcuts(): void {
  globalShortcut.unregisterAll();
}
