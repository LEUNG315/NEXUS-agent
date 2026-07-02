// Build script — compiles TypeScript then packages with Electron Forge
import { execSync } from 'node:child_process';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');

console.log('Building TypeScript...');
execSync('npx tsc -b', { cwd: root, stdio: 'inherit' });

console.log('Packaging with Electron Forge...');
const desktopDir = join(root, 'apps', 'desktop');
execSync('npm run make', { cwd: desktopDir, stdio: 'inherit' });

console.log('Build complete.');
