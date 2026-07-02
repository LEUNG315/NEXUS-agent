// Dev script — rebuilds native modules for Electron, then launches Electron Forge
import { execSync, spawn } from 'node:child_process';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');

// Rebuild better-sqlite3 for Electron's Node version
console.log('[dev] Rebuilding native modules for Electron...');
try {
  execSync('npx electron-rebuild -f -w better-sqlite3', {
    cwd: root,
    stdio: 'inherit',
  });
} catch {
  console.error('[dev] Rebuild failed — continuing anyway');
}

// Launch Electron Forge
const desktopDir = join(root, 'apps', 'desktop');
const child = spawn('npm', ['run', 'start'], {
  cwd: desktopDir,
  stdio: 'inherit',
  shell: true,
});

child.on('exit', (code) => {
  process.exit(code ?? 1);
});
