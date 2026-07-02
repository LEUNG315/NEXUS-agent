import { resolve } from 'path';
import { mkdirSync, existsSync } from 'fs';
import { DEFAULTS } from '@nexus-ai/shared';

export class PathResolver {
  private basePath: string;

  constructor(basePath?: string) {
    this.basePath = basePath ?? resolve(process.cwd(), '.nexus', 'data');
  }

  getDbPath(): string {
    return resolve(this.basePath, 'portable-ai.db');
  }

  getVaultPath(): string {
    return resolve(this.basePath, '..', DEFAULTS.CONFIG_DIR, 'vault.enc');
  }

  getKnowledgePath(): string {
    return resolve(this.basePath, DEFAULTS.KNOWLEDGE_DIR);
  }

  getLogsPath(): string {
    return resolve(this.basePath, '..', DEFAULTS.LOGS_DIR);
  }

  getCachePath(): string {
    return resolve(this.basePath, '..', DEFAULTS.CACHE_DIR);
  }

  getWorkspacePath(): string {
    return resolve(this.basePath, '..', DEFAULTS.WORKSPACE_DIR);
  }

  getConfigPath(): string {
    return resolve(this.basePath, '..', DEFAULTS.CONFIG_DIR);
  }

  ensureDirectories(): void {
    const dirs = [
      this.basePath,
      this.getKnowledgePath(),
      this.getLogsPath(),
      this.getCachePath(),
      this.getWorkspacePath(),
      this.getConfigPath(),
    ];

    for (const dir of dirs) {
      if (!existsSync(dir)) {
        mkdirSync(dir, { recursive: true });
      }
    }
  }
}
