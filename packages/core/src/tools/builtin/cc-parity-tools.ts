// @ts-nocheck
// CC-parity tools: Projects, Artifact, PushNotification
import type { ToolManifest } from '@nexus-ai/shared';
import { existsSync, readdirSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execSync } from 'node:child_process';

// ── Projects tool ──────────────────────────────

function getProjectsDir(): string {
  return resolve(process.env.HOME ?? '/home', '.nexus', 'projects');
}

export const projectsTool: ToolManifest = {
  definition: {
    name: 'Projects',
    description: 'List available Nexus projects with their memory store sizes.',
    parameters: {
      type: 'object',
      properties: {},
      required: [],
    },
  },
  permission: 'allow',
  handler: async () => {
    const dir = getProjectsDir();
    if (!existsSync(dir)) return { output: 'No projects directory found.' };

    const projects: Array<{ id: string; memoryCount: number; memoryBytes: number }> = [];
    for (const entry of readdirSync(dir)) {
      const projDir = resolve(dir, entry);
      const memDir = resolve(projDir, 'memory');
      let memoryCount = 0;
      let memoryBytes = 0;
      if (existsSync(memDir)) {
        const files = readdirSync(memDir).filter(f => f.endsWith('.md') && f !== 'MEMORY.md');
        memoryCount = files.length;
        for (const f of files) {
          try { memoryBytes += readFileSync(resolve(memDir, f)).length; } catch { /* skip */ }
        }
      }
      projects.push({ id: entry, memoryCount, memoryBytes });
    }

    const lines = projects.map(p =>
      `- ${p.id.slice(0, 12)}... — ${p.memoryCount} memory files (${(p.memoryBytes / 1024).toFixed(1)} KB)`
    );
    return { output: `Projects (${projects.length}):\n${lines.join('\n')}` };
  },
};

// ── Artifact tool ──────────────────────────────

function getArtifactsDir(): string {
  const dir = resolve(process.cwd(), '.nexus', 'artifacts');
  mkdirSync(dir, { recursive: true });
  return dir;
}

export const artifactTool: ToolManifest = {
  definition: {
    name: 'Artifact',
    description: 'Create a structured artifact (markdown, code, diagram) that persists across the session.',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Short title for the artifact' },
        content: { type: 'string', description: 'The artifact content (markdown, code, etc.)' },
        language: { type: 'string', description: 'Language for syntax highlighting (markdown, typescript, python, etc.)' },
      },
      required: ['title', 'content'],
    },
  },
  permission: 'allow',
  handler: async (args: Record<string, unknown>) => {
    const title = (args.title as string) ?? 'artifact';
    const content = (args.content as string) ?? '';
    const language = (args.language as string) ?? 'markdown';
    const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    const fileName = `${slug}.${language === 'markdown' ? 'md' : language}`;
    const filePath = resolve(getArtifactsDir(), fileName);
    writeFileSync(filePath, content, 'utf-8');

    return {
      output: `<artifact title="${title}" language="${language}" path="${fileName}">\n${content.slice(0, 4000)}\n</artifact>`,
    };
  },
};

// ── PushNotification tool ───────────────────────

export const pushNotificationTool: ToolManifest = {
  definition: {
    name: 'PushNotification',
    description: 'Send a desktop notification to the user (for long-running task completion alerts).',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Notification title' },
        body: { type: 'string', description: 'Notification body text' },
        urgency: { type: 'string', description: 'low, normal, or critical' },
      },
      required: ['title', 'body'],
    },
  },
  permission: 'allow',
  handler: async (args: Record<string, unknown>) => {
    const title = (args.title as string) ?? 'Nexus';
    const body = (args.body as string) ?? '';
    const urgency = (args.urgency as string) ?? 'normal';

    try {
      if (process.platform === 'linux') {
        execSync(`notify-send "${title}" "${body}" -u ${urgency}`, { timeout: 3000 });
      } else if (process.platform === 'darwin') {
        execSync(`osascript -e 'display notification "${body}" with title "${title}"'`, { timeout: 3000 });
      } else if (process.platform === 'win32') {
        execSync(`powershell -Command "New-BurntToastNotification -Text '${title}', '${body}'"`, { timeout: 3000 });
      } else {
        return { output: `[Notification] ${title}: ${body}` };
      }
      return { output: `Notification sent: "${title}"` };
    } catch {
      return { output: `[Notification] ${title}: ${body} (displayed in terminal — notify-send not available)` };
    }
  },
};
