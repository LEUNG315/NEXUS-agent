// @ts-nocheck
// OrganizedMemoryStore — CC-style auto-memory system
// Flat topic files with frontmatter. MEMORY.md is a pure index (200-line / 25KB cap).
// Project-scoped: ~/.nexus/projects/<hash>/memory/
// Topic files read on demand by the agent, not auto-injected.
import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync, unlinkSync } from 'node:fs';
import { resolve, basename, relative } from 'node:path';
import { createHash } from 'node:crypto';
import { execSync } from 'node:child_process';

export type MemoryType = 'user' | 'project' | 'feedback' | 'reference';
export type MemoryCategory = MemoryType | 'preference' | 'decision' | 'summary' | 'pattern' | 'bug' | 'insight' | 'error';

export interface MemoryFrontmatter {
  name: string;
  description: string;
  metadata: {
    node_type: 'memory';  // CC: marks this as a memory node
    type: MemoryType;
    category?: MemoryCategory;
    originSessionId?: string;  // CC: which session created this
    expiresAt?: string;
    importance?: number;
    tags?: string[];
    paths?: string[];
    createdAt?: string;
    updatedAt?: string;
    source?: string;
    /** CC: related memory files linked via [[wikilinks]] */
    linkedFiles?: string[];
  };
}

export interface MemoryRecord {
  frontmatter: MemoryFrontmatter;
  body: string;
  filePath: string;
  fileName: string;  // topic file name: "debugging.md"
  hash: string;
}

export interface ConflictDetection {
  existing: MemoryRecord;
  incoming: MemoryRecord;
  conflictType: 'contradiction' | 'duplicate' | 'supersedes';
  resolution: 'keep_existing' | 'replace' | 'merge' | 'ask_user';
}

interface IndexLine {
  title: string;
  file: string;
  description: string;
  category: string;
  importance: number;
}

// ── CC-aligned paths ────────────────────────────
// CC: ~/.claude/projects/<project>/memory/
// Nexus: ~/.nexus/projects/<project>/memory/

function getProjectHash(): string {
  try {
    // Try git remote URL first (stable across clones)
    const remote = execSync('git remote get-url origin 2>/dev/null || echo ""', { encoding: 'utf-8', timeout: 3000 }).trim();
    if (remote) return createHash('sha256').update(remote).digest('hex').slice(0, 16);
  } catch { /* no git */ }
  // Fallback: hash of cwd
  return createHash('sha256').update(process.cwd()).digest('hex').slice(0, 16);
}

function getNexusHome(): string {
  return resolve(process.env.HOME ?? process.env.USERPROFILE ?? '/home', '.nexus');
}

function getProjectMemoryDir(): string {
  const projectHash = getProjectHash();
  return resolve(getNexusHome(), 'projects', projectHash, 'memory');
}

// In-project fallback (for when we want project-relative paths)
const IN_PROJECT_MEMORY_DIR = '.nexus/memory';

const MAX_INDEX_LINES = 200;
const MAX_INDEX_BYTES = 25_000;

export class OrganizedMemoryStore {
  private memoryDir: string;
  private indexPath: string;
  private useGlobalDir: boolean;

  constructor(useGlobalDir = true, basePath?: string) {
    this.useGlobalDir = useGlobalDir && !basePath;
    if (basePath) {
      this.memoryDir = resolve(basePath, IN_PROJECT_MEMORY_DIR);
    } else if (useGlobalDir) {
      this.memoryDir = getProjectMemoryDir();
    } else {
      this.memoryDir = resolve(process.cwd(), IN_PROJECT_MEMORY_DIR);
    }
    this.indexPath = resolve(this.memoryDir, 'MEMORY.md');
    mkdirSync(this.memoryDir, { recursive: true });
  }

  get memoryPath(): string { return this.memoryDir; }

  // ── Topic file operations ──────────────────────

  /** Create or update a topic file. Updates MEMORY.md index automatically. */
  writeTopic(topicName: string, frontmatter: MemoryFrontmatter, body: string): MemoryRecord {
    const fileName = topicName.endsWith('.md') ? topicName : `${topicName}.md`;
    const filePath = resolve(this.memoryDir, fileName);
    const normalizedBody = body.trim();
    const hash = createHash('sha256').update(normalizedBody).digest('hex').slice(0, 12);
    const now = new Date().toISOString();

    const fm: MemoryFrontmatter = {
      ...frontmatter,
      metadata: {
        node_type: 'memory',
        ...frontmatter.metadata,
        createdAt: frontmatter.metadata.createdAt ?? now,
        updatedAt: now,
      },
    };

    writeFileSync(filePath, this.serializeFile(fm, normalizedBody), 'utf-8');

    const record: MemoryRecord = { frontmatter: fm, body: normalizedBody, filePath, fileName, hash };
    this.updateIndex(record);
    return record;
  }

  /** Read a topic file on demand. */
  readTopic(topicName: string): MemoryRecord | null {
    const fileName = topicName.endsWith('.md') ? topicName : `${topicName}.md`;
    const filePath = resolve(this.memoryDir, fileName);
    if (!existsSync(filePath)) return null;
    try { return this.parseFile(filePath); } catch { return null; }
  }

  /** Read a topic file by slug (frontmatter name). */
  getBySlug(slug: string): MemoryRecord | null {
    const index = this.readIndex();
    const entry = index.find(e => e.title === slug);
    if (entry) return this.readTopic(entry.file);
    // Fallback: scan all topic files
    for (const topic of this.listTopics()) {
      if (topic.frontmatter.name === slug) return topic;
    }
    return null;
  }

  /** List all topic files (excluding MEMORY.md). */
  listTopics(): MemoryRecord[] {
    const records: MemoryRecord[] = [];
    if (!existsSync(this.memoryDir)) return records;
    for (const entry of readdirSync(this.memoryDir)) {
      if (entry === 'MEMORY.md' || !entry.endsWith('.md')) continue;
      try {
        const record = this.parseFile(resolve(this.memoryDir, entry));
        if (record) records.push(record);
      } catch { /* skip */ }
    }
    return records;
  }

  /** List topics filtered by type. */
  listByType(type: MemoryType): MemoryRecord[] {
    return this.listTopics().filter(r => r.frontmatter.metadata.type === type);
  }

  /** List topics filtered by category. */
  listByCategory(category: MemoryCategory): MemoryRecord[] {
    return this.listTopics().filter(r =>
      r.frontmatter.metadata.category === category ||
      r.frontmatter.metadata.type === category
    );
  }

  /** Delete a topic file and remove from index. */
  deleteTopic(topicName: string): boolean {
    const fileName = topicName.endsWith('.md') ? topicName : `${topicName}.md`;
    const filePath = resolve(this.memoryDir, fileName);
    if (!existsSync(filePath)) {
      // Try by slug
      const record = this.getBySlug(topicName);
      if (!record) return false;
      unlinkSync(record.filePath);
      this.removeFromIndex(record.frontmatter.name);
      return true;
    }
    // Read record before deleting
    let record: MemoryRecord | null = null;
    try { record = this.parseFile(filePath); } catch { /* will delete anyway */ }
    unlinkSync(filePath);
    if (record) this.removeFromIndex(record.frontmatter.name);
    else this.removeFromIndex(fileName.replace('.md', ''));
    return true;
  }

  // ── Upsert with conflict detection ────────────

  upsert(topicName: string, frontmatter: MemoryFrontmatter, body: string): { record: MemoryRecord; conflict?: ConflictDetection } {
    const existing = this.readTopic(topicName) ?? this.getBySlug(frontmatter.name);
    const normalized = body.trim();

    if (existing) {
      const conflict = this.detectConflict(existing, frontmatter, normalized);
      if (conflict) {
        if (conflict.resolution === 'keep_existing') return { record: existing, conflict };
        if (conflict.resolution === 'replace') {
          return { record: this.writeTopic(topicName, frontmatter, body), conflict };
        }
        if (conflict.resolution === 'merge') {
          const mergedBody = `${existing.body}\n\n<!-- CONFLICT: review needed -->\n\n${normalized}`;
          const mergedFm = {
            ...frontmatter,
            metadata: { ...frontmatter.metadata, tags: [...(frontmatter.metadata.tags ?? []), 'needs-review'] },
          };
          return { record: this.writeTopic(topicName, mergedFm, mergedBody), conflict };
        }
        if (conflict.resolution === 'ask_user') return { record: existing, conflict };
      }
    }

    return { record: this.writeTopic(topicName, frontmatter, normalized) };
  }

  // ── MEMORY.md index ────────────────────────────

  /** Get the MEMORY.md content for system prompt injection (capped at 200 lines / 25KB). */
  getIndexForPrompt(): string {
    if (!existsSync(this.indexPath)) return '';
    try {
      const raw = readFileSync(this.indexPath, 'utf-8');
      const lines = raw.split('\n');
      // Take first MAX_INDEX_LINES non-empty lines
      const capped = lines.slice(0, MAX_INDEX_LINES);
      let result = capped.join('\n');
      // Enforce byte cap
      if (Buffer.byteLength(result, 'utf-8') > MAX_INDEX_BYTES) {
        // Truncate to fit
        let truncated = '';
        for (const line of capped) {
          const next = truncated ? truncated + '\n' + line : line;
          if (Buffer.byteLength(next, 'utf-8') > MAX_INDEX_BYTES) break;
          truncated = next;
        }
        result = truncated;
      }
      if (lines.length > MAX_INDEX_LINES) {
        result += `\n<!-- +${lines.length - MAX_INDEX_LINES} more lines — read topics on demand -->`;
      }
      return result;
    } catch { return ''; }
  }

  /** Get full context for prompt: MEMORY.md index only (CC pattern). Topic files are read on demand. */
  getContextForPrompt(): string {
    return this.getIndexForPrompt();
  }

  /** Get a specific topic's content for injection (when agent reads it).
   *  Resolves [[wikilinks]] to actual file references. */
  getTopicContext(topicName: string): string | null {
    const record = this.readTopic(topicName);
    if (!record) return null;
    const type = record.frontmatter.metadata.type;

    // Resolve [[wikilinks]] in body
    let body = record.body;
    body = body.replace(/\[\[([^\]]+)\]\]/g, (_match, linkTarget: string) => {
      // Try to find the linked file
      const linked = this.readTopic(linkTarget);
      if (linked) {
        return `[${linked.frontmatter.name}](${linked.fileName})`;
      }
      // Try slug match
      const bySlug = this.getBySlug(linkTarget);
      if (bySlug) {
        return `[${bySlug.frontmatter.name}](${bySlug.fileName})`;
      }
      // Leave as-is (broken link indicator)
      return `[[${linkTarget}]]`;
    });

    // Extract and store linked files in frontmatter for index tracking
    const linkedFiles: string[] = [];
    for (const match of record.body.matchAll(/\[\[([^\]]+)\]\]/g)) {
      linkedFiles.push(match[1]);
    }
    if (linkedFiles.length > 0) {
      record.frontmatter.metadata.linkedFiles = linkedFiles;
      // Non-blocking update to persist the linkedFiles metadata
      try { this.writeTopic(topicName, record.frontmatter, record.body); } catch { /* ok */ }
    }

    return `<memory_topic name="${record.frontmatter.name}" type="${type}">\n${body.slice(0, 2000)}\n</memory_topic>`;
  }

  /** Get topics relevant to given file paths (paths frontmatter matching). */
  getTopicsForPaths(filePaths: string[]): MemoryRecord[] {
    const all = this.listTopics();
    return all.filter(r => {
      const paths = r.frontmatter.metadata.paths;
      if (!paths || paths.length === 0) return false;
      return filePaths.some(fp => paths.some(p => fp.includes(p) || fp.endsWith(p)));
    });
  }

  // ── Consolidation (local AutoDream) ────────────

  /** Consolidate: merge duplicates, replace stale, remove low-importance. Returns summary. */
  consolidate(): { merged: number; replaced: number; pruned: number; summary: string } {
    const topics = this.listTopics();
    let merged = 0, replaced = 0, pruned = 0;
    const summaryLines: string[] = [];

    // 1. Merge near-duplicate topics (Jaccard > 0.7 on body words)
    const mergedSlugs = new Set<string>();
    for (let i = 0; i < topics.length; i++) {
      if (mergedSlugs.has(topics[i].frontmatter.name)) continue;
      for (let j = i + 1; j < topics.length; j++) {
        if (mergedSlugs.has(topics[j].frontmatter.name)) continue;
        const similarity = this.bodySimilarity(topics[i].body, topics[j].body);
        if (similarity > 0.7) {
          // Keep the higher-importance one, merge content
          const keeper = (topics[i].frontmatter.metadata.importance ?? 0.5) >=
            (topics[j].frontmatter.metadata.importance ?? 0.5) ? topics[i] : topics[j];
          const other = keeper === topics[i] ? topics[j] : topics[i];
          const mergedBody = `${keeper.body}\n\n<!-- merged from ${other.fileName} -->\n${other.body.slice(0, 500)}`;
          const mergedFm = {
            ...keeper.frontmatter,
            metadata: {
              ...keeper.frontmatter.metadata,
              importance: Math.max(keeper.frontmatter.metadata.importance ?? 0.5, other.frontmatter.metadata.importance ?? 0.5),
              tags: [...new Set([...(keeper.frontmatter.metadata.tags ?? []), ...(other.frontmatter.metadata.tags ?? []), 'consolidated'])],
            },
          };
          this.writeTopic(keeper.fileName, mergedFm, mergedBody);
          this.deleteTopic(other.fileName);
          mergedSlugs.add(other.frontmatter.name);
          merged++;
          summaryLines.push(`Merged: "${other.frontmatter.name}" → "${keeper.frontmatter.name}" (${Math.round(similarity * 100)}% similar)`);
        }
      }
    }

    // 2. Replace stale entries (older than 90 days, has newer version on same topic)
    const now = Date.now();
    const ninetyDays = 90 * 24 * 60 * 60 * 1000;
    for (const topic of topics) {
      if (mergedSlugs.has(topic.frontmatter.name)) continue;
      const updatedAt = topic.frontmatter.metadata.updatedAt;
      if (!updatedAt) continue;
      const age = now - new Date(updatedAt).getTime();
      if (age > ninetyDays && (topic.frontmatter.metadata.importance ?? 0.5) < 0.5) {
        this.deleteTopic(topic.fileName);
        replaced++;
        summaryLines.push(`Replaced stale: "${topic.frontmatter.name}" (${Math.round(age / 86400000)}d old, low importance)`);
      }
    }

    // 3. Prune entries below importance threshold
    const remainingAfterMerge = this.listTopics();
    for (const topic of remainingAfterMerge) {
      if ((topic.frontmatter.metadata.importance ?? 0.5) < 0.3) {
        this.deleteTopic(topic.fileName);
        pruned++;
        summaryLines.push(`Pruned low-importance: "${topic.frontmatter.name}" (${topic.frontmatter.metadata.importance ?? 0.5})`);
      }
    }

    return {
      merged, replaced, pruned,
      summary: summaryLines.length > 0 ? summaryLines.join('\n') : 'Nothing to consolidate — store is clean.',
    };
  }

  // ── Export/Import ──────────────────────────────

  exportToJSON(): string {
    const topics = this.listTopics();
    const data = {
      schemaVersion: 1,
      exportedAt: new Date().toISOString(),
      projectHash: getProjectHash(),
      topics: topics.map(t => ({
        fileName: t.fileName,
        frontmatter: t.frontmatter,
        body: t.body,
        hash: t.hash,
      })),
    };
    return JSON.stringify(data, null, 2);
  }

  importFromJSON(json: string): { imported: number; skipped: number } {
    let imported = 0, skipped = 0;
    try {
      const data = JSON.parse(json);
      if (!data.topics || !Array.isArray(data.topics)) return { imported, skipped };
      for (const t of data.topics) {
        const existing = this.readTopic(t.fileName);
        if (existing && existing.hash === t.hash) { skipped++; continue; }
        this.writeTopic(t.fileName, t.frontmatter, t.body);
        imported++;
      }
    } catch { /* invalid JSON */ }
    return { imported, skipped };
  }

  // ── Decay ─────────────────────────────────────

  getActiveTopics(): MemoryRecord[] {
    const now = Date.now();
    return this.listTopics().filter(r => {
      const expiresAt = r.frontmatter.metadata.expiresAt;
      if (!expiresAt) return true;
      return new Date(expiresAt).getTime() > now;
    });
  }

  getDecayedTopics(): MemoryRecord[] {
    const now = Date.now();
    return this.listTopics().filter(r => {
      const expiresAt = r.frontmatter.metadata.expiresAt;
      if (!expiresAt) return false;
      return new Date(expiresAt).getTime() <= now;
    });
  }

  purgeDecayed(): number {
    const decayed = this.getDecayedTopics();
    for (const r of decayed) {
      try { unlinkSync(r.filePath); } catch { /* ok */ }
      this.removeFromIndex(r.frontmatter.name);
    }
    return decayed.length;
  }

  // ── Statistics ────────────────────────────────

  getStats(): { total: number; byType: Record<string, number>; byCategory: Record<string, number> } {
    const topics = this.listTopics();
    const byType: Record<string, number> = {};
    const byCategory: Record<string, number> = {};
    for (const t of topics) {
      const type = t.frontmatter.metadata.type;
      byType[type] = (byType[type] ?? 0) + 1;
      const cat = t.frontmatter.metadata.category ?? type;
      byCategory[cat] = (byCategory[cat] ?? 0) + 1;
    }
    return { total: topics.length, byType, byCategory };
  }

  // ── Private: File parsing ─────────────────────

  private parseFile(filePath: string): MemoryRecord | null {
    const raw = readFileSync(filePath, 'utf-8');
    const parts = raw.split('---\n');
    if (parts.length < 3) return null;
    const fm = this.parseFrontmatter(parts[1]);
    if (!fm) return null;
    const body = parts.slice(2).join('---\n').trim();
    const hash = createHash('sha256').update(body).digest('hex').slice(0, 12);
    const fileName = basename(filePath);
    return { frontmatter: fm, body, filePath, fileName, hash };
  }

  private parseFrontmatter(raw: string): MemoryFrontmatter | null {
    try {
      const data = this.simpleYamlParse(raw);
      if (!data.name) return null;
      return {
        name: data.name as string,
        description: (data.description as string) ?? '',
        metadata: {
          node_type: (data.metadata?.node_type as 'memory') ?? 'memory',
          type: (data.metadata?.type as MemoryType) ?? 'project',
          category: data.metadata?.category as MemoryCategory | undefined,
          originSessionId: data.metadata?.originSessionId as string | undefined,
          expiresAt: data.metadata?.expiresAt as string | undefined,
          importance: data.metadata?.importance as number | undefined,
          tags: data.metadata?.tags as string[] | undefined,
          paths: data.metadata?.paths as string[] | undefined,
          linkedFiles: data.metadata?.linkedFiles as string[] | undefined,
          createdAt: data.metadata?.createdAt as string | undefined,
          updatedAt: data.metadata?.updatedAt as string | undefined,
          source: data.metadata?.source as string | undefined,
        },
      };
    } catch { return null; }
  }

  private serializeFile(fm: MemoryFrontmatter, body: string): string {
    const lines = ['---', `name: ${fm.name}`, `description: ${fm.description}`, 'metadata:', `  node_type: memory`, `  type: ${fm.metadata.type}`];
    if (fm.metadata.originSessionId) lines.push(`  originSessionId: ${fm.metadata.originSessionId}`);
    if (fm.metadata.category) lines.push(`  category: ${fm.metadata.category}`);
    if (fm.metadata.importance !== undefined) lines.push(`  importance: ${fm.metadata.importance}`);
    if (fm.metadata.expiresAt) lines.push(`  expiresAt: ${fm.metadata.expiresAt}`);
    if (fm.metadata.tags?.length) lines.push(`  tags: [${fm.metadata.tags.join(', ')}]`);
    if (fm.metadata.paths?.length) lines.push(`  paths: [${fm.metadata.paths.join(', ')}]`);
    if (fm.metadata.linkedFiles?.length) lines.push(`  linkedFiles: [${fm.metadata.linkedFiles.join(', ')}]`);
    if (fm.metadata.createdAt) lines.push(`  createdAt: ${fm.metadata.createdAt}`);
    if (fm.metadata.updatedAt) lines.push(`  updatedAt: ${fm.metadata.updatedAt}`);
    if (fm.metadata.source) lines.push(`  source: ${fm.metadata.source}`);
    lines.push('---', '', body);
    return lines.join('\n') + '\n';
  }

  // ── Private: MEMORY.md index ──────────────────

  private updateIndex(record: MemoryRecord): void {
    const entries = this.readIndex();
    const idx = entries.findIndex(e => e.title === record.frontmatter.name);
    const entry: IndexLine = {
      title: record.frontmatter.name,
      file: record.fileName,
      description: record.frontmatter.description.slice(0, 120),
      category: record.frontmatter.metadata.category ?? record.frontmatter.metadata.type,
      importance: record.frontmatter.metadata.importance ?? 0.5,
    };
    if (idx >= 0) entries[idx] = entry; else entries.push(entry);
    this.writeIndexFile(entries);
  }

  private removeFromIndex(slug: string): void {
    const entries = this.readIndex().filter(e => e.title !== slug && e.file !== `${slug}.md`);
    this.writeIndexFile(entries);
  }

  private readIndex(): IndexLine[] {
    if (!existsSync(this.indexPath)) return [];
    try {
      const content = readFileSync(this.indexPath, 'utf-8');
      const entries: IndexLine[] = [];
      for (const line of content.split('\n')) {
        // Format: - *** [title](file.md) — description [category]
        // or:     - ** [title](file.md) — description [category]
        // or:     - * [title](file.md) — description [category]
        const match = line.match(/^-\s+(?:\*{1,3}\s+)?\[(.+?)\]\((.+?)\)\s+—\s+(.+?)(?:\s+\[(.+?)\])?\s*$/);
        if (match) {
          const stars = (line.match(/^\s*-\s+(\*{1,3})\s+\[/) ?? [])[1];
          const importance = stars === '***' ? 0.9 : stars === '**' ? 0.7 : 0.5;
          entries.push({ title: match[1], file: match[2], description: match[3], category: match[4] ?? 'project', importance });
        }
      }
      return entries;
    } catch { return []; }
  }

  private writeIndexFile(entries: IndexLine[]): void {
    // Sort: by category priority then importance
    const catOrder: Record<string, number> = { user: 0, feedback: 1, project: 2, preference: 3, decision: 4, insight: 5, pattern: 6, bug: 7, error: 8, reference: 9 };
    entries.sort((a, b) => {
      const aOrd = catOrder[a.category] ?? 5;
      const bOrd = catOrder[b.category] ?? 5;
      if (aOrd !== bOrd) return aOrd - bOrd;
      return b.importance - a.importance;
    });

    const lines = ['# Memory Index', ''];
    for (const e of entries) {
      const stars = e.importance >= 0.9 ? '***' : e.importance >= 0.7 ? '**' : '*';
      lines.push(`- ${stars} [${e.title}](${e.file}) — ${e.description} [${e.category}]`);
    }
    writeFileSync(this.indexPath, lines.join('\n') + '\n', 'utf-8');
  }

  // ── Private: Conflict detection ───────────────

  private detectConflict(existing: MemoryRecord, incoming: MemoryFrontmatter, newBody: string): ConflictDetection | null {
    const newHash = createHash('sha256').update(newBody).digest('hex').slice(0, 12);
    if (existing.hash === newHash) {
      return { existing, incoming: { ...existing, frontmatter: incoming, body: newBody, hash: newHash, fileName: existing.fileName },
        conflictType: 'duplicate', resolution: 'keep_existing' };
    }
    if (this.isContradictory(existing.body, newBody)) {
      return { existing, incoming: { ...existing, frontmatter: incoming, body: newBody, hash: newHash, fileName: existing.fileName },
        conflictType: 'contradiction', resolution: 'ask_user' };
    }
    const incomingImportance = incoming.metadata.importance ?? 0.5;
    const existingImportance = existing.frontmatter.metadata.importance ?? 0.5;
    if (incomingImportance > existingImportance + 0.2) {
      return { existing, incoming: { ...existing, frontmatter: incoming, body: newBody, hash: newHash, fileName: existing.fileName },
        conflictType: 'supersedes', resolution: 'replace' };
    }
    return null;
  }

  private isContradictory(a: string, b: string): boolean {
    const negationMarkers = ['not ', "don't ", "shouldn't ", 'never ', 'avoid ', 'stop ', '禁止', '不要', '不能'];
    const aNeg = negationMarkers.some(m => a.toLowerCase().includes(m));
    const bNeg = negationMarkers.some(m => b.toLowerCase().includes(m));
    if (aNeg !== bNeg) {
      const wordsA = new Set(a.toLowerCase().split(/\s+/).filter(w => w.length > 4));
      const wordsB = new Set(b.toLowerCase().split(/\s+/).filter(w => w.length > 4));
      const intersection = [...wordsA].filter(w => wordsB.has(w)).length;
      const union = new Set([...wordsA, ...wordsB]).size;
      if (union > 0 && intersection / union > 0.3) return true;
    }
    return false;
  }

  private bodySimilarity(a: string, b: string): number {
    const wordsA = new Set(a.toLowerCase().split(/\s+/).filter(w => w.length > 3));
    const wordsB = new Set(b.toLowerCase().split(/\s+/).filter(w => w.length > 3));
    const intersection = [...wordsA].filter(w => wordsB.has(w)).length;
    const union = new Set([...wordsA, ...wordsB]).size;
    return union > 0 ? intersection / union : 0;
  }

  // ── Helpers ───────────────────────────────────

  private simpleYamlParse(raw: string): Record<string, unknown> {
    const result: Record<string, unknown> = {};
    const lines = raw.split('\n');
    let currentKey = '';
    let currentObj: Record<string, unknown> | null = null;

    for (const line of lines) {
      if (!line.trim()) continue;
      const indent = line.search(/\S/);
      if (indent === 0) {
        currentObj = null;
        const colonIdx = line.indexOf(':');
        if (colonIdx === -1) continue;
        currentKey = line.slice(0, colonIdx).trim();
        const value = line.slice(colonIdx + 1).trim();
        if (value) {
          result[currentKey] = this.parseScalar(value);
        } else {
          result[currentKey] = {};
          currentObj = result[currentKey] as Record<string, unknown>;
        }
      } else if (indent === 2 && currentObj !== null) {
        const colonIdx = line.indexOf(':');
        if (colonIdx === -1) continue;
        const key = line.slice(0, colonIdx).trim();
        const value = line.slice(colonIdx + 1).trim();
        currentObj[key] = this.parseScalar(value);
      } else if (indent === 2 && currentKey) {
        const trimmed = line.trim();
        if (trimmed.startsWith('- ')) {
          const arr = result[currentKey] as string[] ?? [];
          arr.push(trimmed.slice(2).trim());
          result[currentKey] = arr;
        }
      }
    }
    return result;
  }

  private parseScalar(value: string): string | number | boolean | string[] {
    if (value === 'true') return true;
    if (value === 'false') return false;
    if (/^-?\d+(\.\d+)?$/.test(value)) return Number(value);
    if (value.startsWith('[') && value.endsWith(']')) {
      return value.slice(1, -1).split(',').map(s => s.trim()).filter(s => s.length > 0);
    }
    return value;
  }
}

// ── Singleton ───────────────────────────────────

let _store: OrganizedMemoryStore | null = null;
export function getOrganizedMemoryStore(): OrganizedMemoryStore {
  if (!_store) _store = new OrganizedMemoryStore(true);
  return _store;
}
export function resetOrganizedMemoryStore(): void { _store = null; }
