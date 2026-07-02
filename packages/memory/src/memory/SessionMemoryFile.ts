// SessionMemoryFile — CC L3: real-time session memory maintained as structured Markdown
// Updated on context assembly; injected with zero API calls
import { existsSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const SESSION_MEMORY_DIR = resolve(process.cwd(), '.nexus', 'session-memory');

export interface SessionMemory {
  status: string;
  decisions: string[];
  questions: string[];
  nextSteps: string[];
  lastUpdated: string;
}

export function getSessionMemoryPath(sessionId: string): string {
  return resolve(SESSION_MEMORY_DIR, `${sessionId}.md`);
}

export function readSessionMemory(sessionId: string): SessionMemory | null {
  const path = getSessionMemoryPath(sessionId);
  if (!existsSync(path)) return null;
  try {
    const content = readFileSync(path, 'utf-8');
    return parseSessionMemory(content);
  } catch {
    return null;
  }
}

export function writeSessionMemory(sessionId: string, memory: SessionMemory): void {
  mkdirSync(SESSION_MEMORY_DIR, { recursive: true });
  const path = getSessionMemoryPath(sessionId);
  const content = formatSessionMemory(memory);
  writeFileSync(path, content, 'utf-8');
}

/** Quick update of a single field without full read/modify/write. */
export function updateSessionMemoryField(sessionId: string, field: keyof SessionMemory, value: string): void {
  let mem = readSessionMemory(sessionId);
  if (!mem) {
    mem = { status: '', decisions: [], questions: [], nextSteps: [], lastUpdated: new Date().toISOString() };
  }
  mem.lastUpdated = new Date().toISOString();
  if (field === 'status') {
    mem.status = value;
  } else if (Array.isArray(mem[field])) {
    (mem[field] as string[]).push(value);
    // Keep lists bounded
    if (mem[field].length > 20) mem[field].shift();
  }
  writeSessionMemory(sessionId, mem);
}

/** Get session memory injection string for context assembly. Zero API calls. */
export function getSessionMemoryContext(sessionId: string): string | null {
  const mem = readSessionMemory(sessionId);
  if (!mem) return null;

  const parts: string[] = ['<session_memory>'];
  if (mem.status) parts.push(`## Current Status\n${mem.status}`);
  if (mem.decisions.length > 0) parts.push(`## Key Decisions\n${mem.decisions.map(d => `- ${d}`).join('\n')}`);
  if (mem.questions.length > 0) parts.push(`## Open Questions\n${mem.questions.map(q => `- ${q}`).join('\n')}`);
  if (mem.nextSteps.length > 0) parts.push(`## Next Steps\n${mem.nextSteps.map(s => `- ${s}`).join('\n')}`);
  parts.push('</session_memory>');
  return parts.join('\n\n');
}

function formatSessionMemory(mem: SessionMemory): string {
  const lines: string[] = [];
  lines.push('## Current Status');
  lines.push(mem.status || '(none)');
  lines.push(`<!-- last updated: ${mem.lastUpdated} -->`);
  if (mem.decisions.length > 0) {
    lines.push('', '## Key Decisions');
    for (const d of mem.decisions) lines.push(`- ${d}`);
  }
  if (mem.questions.length > 0) {
    lines.push('', '## Open Questions');
    for (const q of mem.questions) lines.push(`- ${q}`);
  }
  if (mem.nextSteps.length > 0) {
    lines.push('', '## Next Steps');
    for (const s of mem.nextSteps) lines.push(`- ${s}`);
  }
  return lines.join('\n') + '\n';
}

function parseSessionMemory(content: string): SessionMemory {
  const mem: SessionMemory = { status: '', decisions: [], questions: [], nextSteps: [], lastUpdated: '' };
  let section: string | null = null;

  for (const line of content.split('\n')) {
    if (line.startsWith('## Current Status')) { section = 'status'; continue; }
    if (line.startsWith('## Key Decisions')) { section = 'decisions'; continue; }
    if (line.startsWith('## Open Questions')) { section = 'questions'; continue; }
    if (line.startsWith('## Next Steps')) { section = 'nextSteps'; continue; }
    if (line.startsWith('<!-- last updated:')) {
      mem.lastUpdated = line.replace(/<!-- last updated:\s*/, '').replace(/\s*-->/, '').trim();
      continue;
    }

    if (section === 'status' && line.trim() && !line.startsWith('<!--')) {
      if (!mem.status) mem.status = line.trim();
    }
    if (section && (section === 'decisions' || section === 'questions' || section === 'nextSteps')) {
      const match = line.match(/^-\s+(.+)/);
      if (match) (mem[section] as string[]).push(match[1]);
    }
  }
  return mem;
}
