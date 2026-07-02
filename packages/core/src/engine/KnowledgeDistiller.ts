// KnowledgeDistiller — extracts structured knowledge from conversations
// Three categories: subject knowledge, workflow patterns, tool usage experience.
// Stored in .nexus/knowledge/ as markdown files with frontmatter.
import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { createHash } from 'node:crypto';

export type KnowledgeCategory = 'subject' | 'workflow' | 'tool';

export interface KnowledgeEntry {
  id: string;
  category: KnowledgeCategory;
  title: string;
  content: string;
  source: string;       // which pattern triggered extraction
  confidence: number;   // 0-1
  extractedAt: string;
  sessionId?: string;
}

interface KnowledgeFrontmatter {
  id: string;
  category: KnowledgeCategory;
  title: string;
  confidence: number;
  extractedAt: string;
  sessionId?: string;
}

// ── Extraction patterns ─────────────────────────

const SUBJECT_PATTERNS = [
  // Core concept definitions
  { re: /\b(the (?:key|main|core|fundamental) (?:idea|concept|principle|insight) (?:is|behind)\b[^.]{10,200}\.)/gi, confidence: 0.8 },
  { re: /\b(it (?:turns out|appears|seems) that\b[^.]{10,200}\.)/gi, confidence: 0.7 },
  { re: /\b(a (?:better|more accurate|correct) (?:way|approach) (?:to|of) \w+[^.]{10,200}\.)/gi, confidence: 0.75 },
  // Technical explanations
  { re: /\b((?:the reason|this is because|this happens because|the cause of)\b[^.]{10,200}\.)/gi, confidence: 0.7 },
  { re: /\b((?:in (?:essence|short|other words|summary)|essentially)\b[^.]{10,200}\.)/gi, confidence: 0.65 },
];

const WORKFLOW_PATTERNS = [
  { re: /\b((?:always|never|remember to|make sure to|don't forget to) [^.]{15,150}\.)/gi, confidence: 0.8 },
  { re: /\b((?:the (?:workflow|process|pipeline|pattern) (?:is|goes|works like))[^.]{15,150}\.)/gi, confidence: 0.7 },
  { re: /\b((?:first|then|finally)[,;] [^.]{15,150}\.)/gi, confidence: 0.7 },
  { re: /\b((?:before (?:you|we) \w+[,;] (?:make sure|ensure|check|verify))[^.]{15,150}\.)/gi, confidence: 0.75 },
  { re: /\b((?:after (?:you|we) \w+[,;] (?:make sure|ensure|check|verify|run|test))[^.]{15,150}\.)/gi, confidence: 0.75 },
];

const TOOL_PATTERNS = [
  { re: /\b((?:using|use|with) \w+ (?:is|was|can be)? ?(?:much )?(?:faster|better|more efficient|more reliable|simpler|easier)[^.]{15,150}\.)/gi, confidence: 0.7 },
  { re: /\b((?:\w+ (?:is|are) (?:faster|better|more efficient) (?:than|compared to) \w+)[^.]{15,150}\.)/gi, confidence: 0.75 },
  { re: /\b((?:a (?:good|great|useful|handy) (?:tool|library|command|flag|option) (?:for|to|when))[^.]{15,150}\.)/gi, confidence: 0.7 },
  { re: /\b((?:I recommend|I suggest|I'd recommend|I'd suggest) (?:using )?\w+[^.]{15,150}\.)/gi, confidence: 0.8 },
];

const KNOWLEDGE_BASE_DIR = '.nexus/knowledge';
const CATEGORY_DIRS: Record<KnowledgeCategory, string> = {
  subject: 'subject',
  workflow: 'workflows',
  tool: 'tools',
};

export class KnowledgeDistiller {
  private baseDir: string;

  constructor(basePath?: string) {
    this.baseDir = resolve(basePath ?? process.cwd(), KNOWLEDGE_BASE_DIR);
    for (const dir of Object.values(CATEGORY_DIRS)) {
      mkdirSync(join(this.baseDir, dir), { recursive: true });
    }
  }

  /** Extract knowledge entries from assistant response. Pure regex, zero API calls. */
  extract(assistantContent: string, sessionId?: string): KnowledgeEntry[] {
    const entries: KnowledgeEntry[] = [];
    const seen = new Set<string>();

    for (const { re, confidence } of SUBJECT_PATTERNS) {
      for (const match of assistantContent.matchAll(re)) {
        const content = match[1].trim().slice(0, 300);
        const hash = createHash('sha256').update(content).digest('hex').slice(0, 10);
        if (seen.has(hash)) continue;
        seen.add(hash);

        entries.push({
          id: `subject-${hash}`,
          category: 'subject',
          title: this.makeTitle(content, 60),
          content,
          source: 'subject-pattern',
          confidence,
          extractedAt: new Date().toISOString(),
          sessionId,
        });
      }
    }

    for (const { re, confidence } of WORKFLOW_PATTERNS) {
      for (const match of assistantContent.matchAll(re)) {
        const content = match[1].trim().slice(0, 300);
        const hash = createHash('sha256').update(content).digest('hex').slice(0, 10);
        if (seen.has(hash)) continue;
        seen.add(hash);

        entries.push({
          id: `workflow-${hash}`,
          category: 'workflow',
          title: this.makeTitle(content, 60),
          content,
          source: 'workflow-pattern',
          confidence,
          extractedAt: new Date().toISOString(),
          sessionId,
        });
      }
    }

    for (const { re, confidence } of TOOL_PATTERNS) {
      for (const match of assistantContent.matchAll(re)) {
        const content = match[1].trim().slice(0, 300);
        const hash = createHash('sha256').update(content).digest('hex').slice(0, 10);
        if (seen.has(hash)) continue;
        seen.add(hash);

        entries.push({
          id: `tool-${hash}`,
          category: 'tool',
          title: this.makeTitle(content, 60),
          content,
          source: 'tool-pattern',
          confidence,
          extractedAt: new Date().toISOString(),
          sessionId,
        });
      }
    }

    return entries;
  }

  /** Persist extracted entries to knowledge files, deduplicating by content hash. */
  store(entries: KnowledgeEntry[]): number {
    let stored = 0;
    for (const entry of entries) {
      if (this.exists(entry.category, entry.id)) continue;
      this.writeEntry(entry);
      stored++;
    }
    return stored;
  }

  /** Distill and store in one shot. Returns count of new entries stored. */
  distill(assistantContent: string, sessionId?: string): number {
    const entries = this.extract(assistantContent, sessionId);
    return this.store(entries);
  }

  /** List entries in a category. */
  list(category?: KnowledgeCategory): KnowledgeEntry[] {
    const entries: KnowledgeEntry[] = [];
    const dirs = category ? [CATEGORY_DIRS[category]] : Object.values(CATEGORY_DIRS);

    for (const dir of dirs) {
      const dirPath = join(this.baseDir, dir);
      if (!existsSync(dirPath)) continue;
      for (const file of readdirSync(dirPath)) {
        if (!file.endsWith('.md')) continue;
        try {
          const entry = this.readEntry(join(dirPath, file));
          if (entry) entries.push(entry);
        } catch { /* skip */ }
      }
    }

    return entries.sort((a, b) => b.extractedAt.localeCompare(a.extractedAt));
  }

  /** Simple search: grep titles and content. */
  search(query: string, category?: KnowledgeCategory): KnowledgeEntry[] {
    const lower = query.toLowerCase();
    const all = this.list(category);
    return all.filter(e =>
      e.title.toLowerCase().includes(lower) ||
      e.content.toLowerCase().includes(lower)
    );
  }

  /** Build an index of all knowledge for reference. */
  getIndex(): string {
    const lines: string[] = ['# Knowledge Index\n'];
    for (const cat of ['subject', 'workflow', 'tool'] as KnowledgeCategory[]) {
      const entries = this.list(cat);
      if (entries.length === 0) continue;
      lines.push(`\n## ${cat === 'subject' ? 'Subject Knowledge' : cat === 'workflow' ? 'Workflow Patterns' : 'Tool Experience'} (${entries.length} entries)\n`);
      for (const e of entries) {
        lines.push(`- [${e.title}](${CATEGORY_DIRS[cat]}/${e.id}.md) (${Math.round(e.confidence * 100)}%)`);
      }
    }
    return lines.join('\n');
  }

  getStats(): { subject: number; workflow: number; tool: number; total: number } {
    const subject = this.list('subject').length;
    const workflow = this.list('workflow').length;
    const tool = this.list('tool').length;
    return { subject, workflow, tool, total: subject + workflow + tool };
  }

  // ── Private ───────────────────────────────────

  private exists(category: KnowledgeCategory, id: string): boolean {
    const dir = join(this.baseDir, CATEGORY_DIRS[category]);
    return existsSync(join(dir, `${id}.md`));
  }

  private writeEntry(entry: KnowledgeEntry): void {
    const dir = join(this.baseDir, CATEGORY_DIRS[entry.category]);
    mkdirSync(dir, { recursive: true });

    const fm: KnowledgeFrontmatter = {
      id: entry.id,
      category: entry.category,
      title: entry.title,
      confidence: entry.confidence,
      extractedAt: entry.extractedAt,
      sessionId: entry.sessionId,
    };

    const lines = [
      '---',
      `id: ${fm.id}`,
      `category: ${fm.category}`,
      `title: ${fm.title}`,
      `confidence: ${fm.confidence}`,
      `extractedAt: ${fm.extractedAt}`,
    ];
    if (fm.sessionId) lines.push(`sessionId: ${fm.sessionId}`);
    lines.push('---', '', entry.content);

    writeFileSync(join(dir, `${entry.id}.md`), lines.join('\n') + '\n', 'utf-8');
  }

  private readEntry(filePath: string): KnowledgeEntry | null {
    try {
      const raw = readFileSync(filePath, 'utf-8');
      const parts = raw.split('---\n');
      if (parts.length < 3) return null;

      const fm: Record<string, unknown> = {};
      for (const line of parts[1].split('\n')) {
        const colonIdx = line.indexOf(':');
        if (colonIdx === -1) continue;
        const key = line.slice(0, colonIdx).trim();
        const value = line.slice(colonIdx + 1).trim();
        if (value === 'true') fm[key] = true;
        else if (value === 'false') fm[key] = false;
        else if (/^\d+(\.\d+)?$/.test(value)) fm[key] = Number(value);
        else fm[key] = value;
      }

      return {
        id: fm.id as string,
        category: fm.category as KnowledgeCategory,
        title: fm.title as string,
        content: parts.slice(2).join('---\n').trim(),
        source: 'file',
        confidence: fm.confidence as number,
        extractedAt: fm.extractedAt as string,
        sessionId: fm.sessionId as string | undefined,
      };
    } catch { return null; }
  }

  private makeTitle(content: string, maxLen: number): string {
    const sentence = content.split(/[.!?]/)[0].trim();
    if (sentence.length <= maxLen) return sentence;
    return sentence.slice(0, maxLen - 3) + '...';
  }
}

// Singleton
let _distiller: KnowledgeDistiller | null = null;
export function getKnowledgeDistiller(): KnowledgeDistiller {
  if (!_distiller) _distiller = new KnowledgeDistiller();
  return _distiller;
}
export function resetKnowledgeDistiller(): void { _distiller = null; }
