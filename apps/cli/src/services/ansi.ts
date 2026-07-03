// ANSI output helpers for inline TUI mode
//
// Two output modes:
//  1. Direct stderr (default) — used BEFORE Ink.render() when log-update isn't active.
//  2. Console mode (via console.log) — used DURING streaming when Ink's patchConsole
//     intercepts console.log, writes to stderr, and properly tracks log-update line count.
//
// CRITICAL: Never write directly to stderr while Ink's log-update is active.
// log-update uses ansiEscapes.eraseLines(N) which moves cursor up N lines and clears.
// Direct stderr writes push the cursor down without updating log-update's line count,
// causing the footer to render in the wrong position and breaking scrollback.
//
// Colors match THEMES.dark from app.tsx.

import { SyntaxHighlighter } from './highlight.js';

// ── Output target ─────────────────────────────────────────────────

/** Direct write to stderr (used before Ink.render()). */
let _consoleMode = false;

/** Switch to console.log mode for Ink compatibility during streaming. */
export function setConsoleMode(on: boolean): void {
  _consoleMode = on;
}

export function writeOut(s: string): void {
  if (_consoleMode) {
    // console.log is intercepted by Ink's patchConsole, which properly
    // manages log-update line count so the footer stays anchored at the bottom.
    // Strip trailing newlines since console.log adds its own.
    console.log(s.replace(/\n+$/, ''));
  } else {
    process.stderr.write(s);
  }
}

// ── ANSI escape codes (dynamic — synced from TUI theme) ─────

const ANSI_RESET = '\x1b[0m';
const ANSI_BOLD = '\x1b[1m';
const ANSI_DIM = '\x1b[2m';

function hex(n: number): string {
  return `\x1b[38;2;${(n >> 16) & 0xff};${(n >> 8) & 0xff};${n & 0xff}m`;
}

// ── Theme-aware color state ───────────────────────────────────

type AnsiPalette = {
  accent: number; cyan: number; dim: number; green: number;
  yellow: number; red: number; white: number; magenta: number; blue: number;
};

let _palette: AnsiPalette = {
  accent: 0x00bcd4, cyan: 0x00bcd4, dim: 0x4a6e78, green: 0x4dceb0,
  yellow: 0xffb74d, red: 0xff6e6e, white: 0xecf6f6, magenta: 0x4ab8c8, blue: 0x5ec8f0,
};

/** Update ANSI color palette at runtime (called when theme/mode changes). */
export function setAnsiPalette(p: Partial<AnsiPalette>): void {
  Object.assign(_palette, p);
}

// Dynamic getters
function getAccent() { return _palette.accent; }
function getCyan()   { return _palette.cyan; }
function getDim()    { return _palette.dim; }
function getGreen()  { return _palette.green; }
function getYellow() { return _palette.yellow; }
function getRed()    { return _palette.red; }
function getWhite()  { return _palette.white; }
function getMagenta(){ return _palette.magenta; }
function getBlue()   { return _palette.blue; }

const C_ACCENT = () => hex(_palette.accent);
const C_CYAN   = () => hex(_palette.cyan);
const C_DIM    = () => hex(_palette.dim);
const C_GREEN  = () => hex(_palette.green);
const C_YELLOW = () => hex(_palette.yellow);
const C_RED    = () => hex(_palette.red);
const C_WHITE  = () => hex(_palette.white);

// ── Text wrapper helpers ──────────────────────────────────────────

export function dim(text: string): string { return ANSI_DIM + text + ANSI_RESET; }
export function bold(text: string): string { return ANSI_BOLD + text + ANSI_RESET; }
export function cyan(text: string): string { return C_CYAN() + text + ANSI_RESET; }
export function green(text: string): string { return C_GREEN() + text + ANSI_RESET; }
export function red(text: string): string { return C_RED() + text + ANSI_RESET; }
export function yellow(text: string): string { return C_YELLOW() + text + ANSI_RESET; }
export function accent(text: string): string { return C_ACCENT() + text + ANSI_RESET; }
export function white(text: string): string { return C_WHITE() + text + ANSI_RESET; }
export function reset(): string { return ANSI_RESET; }

function colorText(text: string, ansi: string): string {
  return ansi + text + ANSI_RESET;
}

// ── Terminal width ────────────────────────────────────────────────

function termWidth(): number {
  return process.stdout.columns || 80;
}

// ── Output helpers ────────────────────────────────────────────────

export function writeDivider(char?: string, width?: number): void {
  const w = width ?? termWidth();
  const c = char ?? '─';
  writeOut(dim(c.repeat(Math.min(w, 200))) + '\n');
}

export function writeSeparator(): void {
  writeOut(dim('╌'.repeat(Math.min(termWidth(), 80))) + '\n\n');
}

export function writeRoleLabel(role: 'user' | 'assistant'): void {
  if (role === 'user') {
    writeOut(cyan('▸ You') + '\n');
  } else {
    writeOut(accent('◂ Assistant') + '\n');
  }
}

export function writeToolBanner(name: string, status: 'running' | 'done' | 'error'): void {
  const statusIcon = status === 'running' ? yellow(' ⟳')
    : status === 'done' ? green(' ✓')
    : red(' ✗');
  writeOut(`  ${yellow('⚙')} ${name}${statusIcon}\n`);
}

export function writeCostLine(totalTokens: number, cost: number, breakdown?: { inputTokens: number; outputTokens: number; cacheRead?: number; elapsedMs?: number }): void {
  if (breakdown) {
    const fmtK = (n: number) => n >= 1000 ? `${(n / 1000).toFixed(1)}K` : String(n);
    const parts = [`↑${fmtK(breakdown.inputTokens)} ↓${breakdown.outputTokens}`];
    if (breakdown.cacheRead && breakdown.cacheRead > 0) {
      const totalInput = breakdown.inputTokens + breakdown.cacheRead;
      const pct = Math.round((breakdown.cacheRead / totalInput) * 100);
      parts.push(`cache ${breakdown.cacheRead.toLocaleString()}t (${pct}%)`);
    }
    parts.push(`$${cost.toFixed(4)}`);
    if (breakdown.elapsedMs !== undefined && breakdown.elapsedMs >= 100) {
      const sec = Math.round(breakdown.elapsedMs / 100) / 10;
      parts.push(`${sec}s`);
    }
    writeOut(dim(`  ${parts.join(' · ')}`) + '\n');
  } else {
    writeOut(dim(`  ${totalTokens.toLocaleString()}t · $${cost.toFixed(4)}`) + '\n');
  }
}

/** Live cost line — overwrites in place during streaming via \r.
 *  Throttled: only when consoleMode is active, and at most every 200ms. */
export function writeLiveCostLine(inputTokens: number, outputChars: number, cost: number, elapsedMs: number): void {
  if (!_consoleMode) return;
  const now = Date.now();
  if ((writeLiveCostLine as any)._last && now - (writeLiveCostLine as any)._last < 200) return;
  (writeLiveCostLine as any)._last = now;
  const fmtK = (n: number) => n >= 1000 ? `${(n / 1000).toFixed(1)}K` : String(n);
  const outEst = outputChars > 200 ? Math.round(outputChars / 3.5) : outputChars; // rough char→token estimate
  const sec = Math.round(elapsedMs / 100) / 10;
  process.stderr.write(dim(`  ↑${fmtK(inputTokens)} ↓${outEst} · $${cost.toFixed(4)} · ${sec}s`) + '\r');
}

/** Thinking line: writes with \r to overwrite. MUST use direct stderr to avoid newlines. */
export function writeThinkingLine(content: string): void {
  const lines = content.split('\n');
  const last = lines[lines.length - 1] ?? content;
  if (last.trim()) {
    process.stderr.write(dim(`  [思考] ${last.slice(0, 120)}`) + '\r');
  }
}

/** Write a tool output summary line after tool completion. */
export function writeToolOutput(toolName: string, output: string | undefined, error: string | undefined): void {
  if (error) {
    writeOut(red(`  ✗ ${toolName}: ${error.slice(0, 120)}`) + '\n');
  } else if (output) {
    let summary: string;
    // Try to show meaningful content, not raw JSON
    try {
      const parsed = JSON.parse(output);
      if (parsed && typeof parsed === 'object') {
        if (Array.isArray(parsed.results) && parsed.results.length > 0) {
          summary = `${parsed.results.length} results`;
          const first = parsed.results[0];
          if (first?.title) summary += `: ${String(first.title).slice(0, 80)}`;
        } else if (parsed.query) {
          summary = `query="${String(parsed.query).slice(0, 60)}"`;
        } else if (parsed.chart || parsed.data) {
          summary = `data received (${output.length.toLocaleString()} chars)`;
        } else {
          summary = output.replace(/\n/g, ' ').slice(0, 120).trim();
        }
      } else {
        summary = output.replace(/\n/g, ' ').slice(0, 120).trim();
      }
    } catch {
      summary = output.replace(/\n/g, ' ').slice(0, 120).trim();
    }
    writeOut(dim(`  │ ${summary}`) + '\n');
  }
}

/** Write a list of modified files (from tool execution). */
export function writeFileChanges(files: string[]): void {
  if (files.length === 0) return;
  const list = files.slice(0, 5).join(', ');
  const more = files.length > 5 ? ` +${files.length - 5} more` : '';
  writeOut(dim(`  📄 ${list}${more}`) + '\n');
}

export function writeError(text: string): void {
  writeOut('\n' + red(`ERROR: ${text}`) + '\n');
}

export function writeSysMsg(text: string): void {
  writeOut(dim(text) + '\n');
}

export function writeApprovalPrompt(toolName: string, toolArgs: Record<string, unknown>): void {
  writeOut('\n' + yellow(`APPROVAL REQUIRED: ${toolName}`) + '\n');
  writeOut(dim(`  Args: ${JSON.stringify(toolArgs).slice(0, 100)}`) + '\n');
  writeOut(green('  [A]llow') + dim(' · ') + red('[D]eny') + dim(' · ') + cyan('[Y]es always') + '\n');
}

/** Write a streaming activity indicator to stderr so it stays visible as output scrolls. */
export function writeStreamStatus(doneTokens?: number, cost?: number): void {
  if (doneTokens !== undefined && doneTokens > 0) {
    writeOut(dim(`  ● ${doneTokens.toLocaleString()} tokens · $${(cost ?? 0).toFixed(4)}`) + '\n');
  } else {
    writeOut(dim('  ● streaming') + '\n');
  }
}

// ── Banner ────────────────────────────────────────────────────────

/** Generate a 6-stop gradient from a base accent color (light→dark). */
function makeGradient(base: number): string[] {
  const r = (base >> 16) & 0xff, g = (base >> 8) & 0xff, b = base & 0xff;
  return [
    hex((Math.min(255, r + 40) << 16) | (Math.min(255, g + 40) << 8) | Math.min(255, b + 40)),
    hex((Math.min(255, r + 20) << 16) | (Math.min(255, g + 20) << 8) | Math.min(255, b + 20)),
    hex(base),
    hex((Math.max(0, r - 20) << 16) | (Math.max(0, g - 20) << 8) | Math.max(0, b - 20)),
    hex((Math.max(0, r - 45) << 16) | (Math.max(0, g - 45) << 8) | Math.max(0, b - 45)),
    hex((Math.max(0, r - 70) << 16) | (Math.max(0, g - 70) << 8) | Math.max(0, b - 70)),
  ];
}

export function writeBanner(): void {
  const grad = makeGradient(getAccent());
  const lines = [
    '███╗   ██╗███████╗██╗  ██╗██╗   ██╗███████╗',
    '████╗  ██║██╔════╝╚██╗██╔╝██║   ██║██╔════╝',
    '██╔██╗ ██║█████╗   ╚███╔╝ ██║   ██║███████╗',
    '██║╚██╗██║██╔══╝   ██╔██╗ ██║   ██║╚════██║',
    '██║ ╚████║███████╗██╔╝ ██╗╚██████╔╝███████║',
    '╚═╝  ╚═══╝╚══════╝╚═╝  ╚═╝ ╚═════╝ ╚══════╝',
  ];
  for (let i = 0; i < lines.length; i++) {
    process.stderr.write(colorText(lines[i], grad[i] ?? C_ACCENT()) + '\n');
  }
  process.stderr.write(dim('Nexus AI — Terminal-native software engineering agent') + '\n');
}

// ── Markdown rendering ────────────────────────────────────────────

let _highlighter: SyntaxHighlighter | undefined;

function getHighlighter(): SyntaxHighlighter {
  if (!_highlighter) _highlighter = new SyntaxHighlighter();
  return _highlighter;
}

// ── Inline formatting ───────────────────────────────────────────────

/**
 * Apply inline markdown formatting to a single line.
 * - **bold** → ANSI bold
 * - *italic* → ANSI dim (italic fallback)
 * - `code` → cyan foreground
 * - ~~strikethrough~~ → ANSI strikethrough
 */
function applyInlineFormatting(line: string): string {
  // Bold: **text**
  let result = line.replace(/\*\*(.+?)\*\*/g, (_, text) => bold(text));
  // Italic: *text* (single asterisk, not adjacent to other asterisks)
  result = result.replace(/(?<!\*)\*(?!\*)(.+?)(?<!\*)\*(?!\*)/g, (_, text) => dim(text));
  // Inline code: `text`
  result = result.replace(/`([^`]+)`/g, (_, text) => cyan(text));
  // Strikethrough: ~~text~~
  result = result.replace(/~~(.+?)~~/g, (_, text) => '\x1b[9m' + text + '\x1b[0m');
  return result;
}

// ── Table rendering ─────────────────────────────────────────────────

/**
 * Render a group of pipe-syntax markdown table lines with ANSI formatting.
 * Columns are padded to equal width. Header row is bold+white, separator is dim,
 * and numeric columns are right-aligned. Falls back to raw text if the table
 * is wider than the terminal.
 */
function renderTable(lines: string[]): void {
  if (lines.length < 2) {
    for (const line of lines) writeOut(line + '\n');
    return;
  }

  // Parse each line into cells (strip leading/trailing | and split)
  const parsed: string[][] = lines.map((line) => {
    const trimmed = line.trim();
    const cells = trimmed.split('|').slice(1, -1);
    return cells.map((c) => c.trim());
  });

  // Find separator row (cells like :---, ---, :---:)
  let sepIdx = -1;
  for (let i = 0; i < parsed.length; i++) {
    const row = parsed[i]!;
    if (row.length > 0 && row.every((cell) => /^:?-{3,}:?$/.test(cell))) {
      sepIdx = i;
      break;
    }
  }

  if (sepIdx === -1) {
    for (const line of lines) writeOut(line + '\n');
    return;
  }

  const numCols = Math.max(...parsed.map((r) => r.length), 1);

  // Calculate column widths (exclude separator row)
  const colWidths: number[] = new Array(numCols).fill(3);
  for (let i = 0; i < parsed.length; i++) {
    if (i === sepIdx) continue;
    const row = parsed[i]!;
    for (let j = 0; j < numCols; j++) {
      const cellLen = (row[j] ?? '').length;
      colWidths[j] = Math.max(colWidths[j]!, cellLen);
    }
  }

  // Determine numeric columns (all non-empty cells in column match /^[\d.,]+$/)
  const numericCols: boolean[] = new Array(numCols).fill(true);
  for (let j = 0; j < numCols; j++) {
    let hasContent = false;
    for (let i = 0; i < parsed.length; i++) {
      if (i === sepIdx) continue;
      const cell = parsed[i]![j] ?? '';
      if (cell !== '') {
        hasContent = true;
        if (!/^[\d.,]+$/.test(cell)) {
          numericCols[j] = false;
          break;
        }
      }
    }
    if (!hasContent) numericCols[j] = false;
  }

  // Check if table fits terminal width
  const totalWidth = colWidths.reduce((a, b) => a + b, 0) + numCols * 3 + 1;
  if (totalWidth > termWidth()) {
    for (const line of lines) writeOut(line + '\n');
    return;
  }

  // Render rows
  for (let i = 0; i < parsed.length; i++) {
    const row = parsed[i]!;
    const cells = row.map((cell, j) => {
      const w = colWidths[j] ?? 3;
      if (i < sepIdx) {
        // Header row: bold + white, left-align text, right-align numeric
        return bold(white(numericCols[j] ? cell.padStart(w) : cell.padEnd(w)));
      } else if (i === sepIdx) {
        // Separator row: dim dashes
        const align = row[j] ?? '';
        const left = align.startsWith(':');
        const right = align.endsWith(':');
        const dashes = '─'.repeat(w);
        return dim(left && right ? ':' + dashes.slice(1, -1) + ':' : left ? ':' + dashes.slice(1) : right ? dashes.slice(0, -1) + ':' : dashes);
      } else {
        // Data row: left-align text, right-align numeric (no inline formatting to avoid ANSI padding issues)
        return numericCols[j] ? cell.padStart(w) : cell.padEnd(w);
      }
    });
    writeOut('| ' + cells.join(' | ') + ' |\n');
  }
}


// ── Markdown rendering ────────────────────────────────────────────

/**
 * Render a unified diff with +/- coloring. Delegates to SyntaxHighlighter.renderDiff().
 */
export function writeDiff(diffText: string, highlighter?: SyntaxHighlighter): void {
  const hl = highlighter ?? getHighlighter();
  const lines = hl.renderDiff(diffText);
  writeOut(dim('┌─ diff '.padEnd(Math.min(termWidth(), 60), '─')) + '\n');
  for (const line of lines) {
    writeOut(line + '\n');
  }
  writeOut(dim('└' + '─'.repeat(Math.min(termWidth() - 1, 59))) + '\n');
}

/**
 * Render markdown text to ANSI-colored terminal output.
 * Handles: tables, headers (h1/h2/h3), lists (bullet/numbered/checklist),
 * horizontal rules, blockquotes, code blocks, and inline formatting.
 * Auto-detects diff content and uses writeDiff for rendering.
 */
export function writeMarkdown(content: string, highlighter?: SyntaxHighlighter): void {
  if (!content) return;

  // Auto-detect unified diff (starts with diff --git or has @@ hunk headers)
  if (content.includes('\n@@ ') && (content.includes('\n--- ') || content.includes('\n+++ ') || content.includes('diff --git'))) {
    writeDiff(content, highlighter);
    return;
  }

  const hl = highlighter ?? getHighlighter();
  const lines = content.split('\n');
  let inCode = false;
  let codeBuf = '';
  let codeLang = '';
  let tableBuf: string[] = [];
  let prevBlank = false;

  function flushTable(): void {
    if (tableBuf.length > 0) {
      renderTable(tableBuf);
      tableBuf = [];
    }
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;

    // Code fence handling
    if (line.startsWith('```')) {
      flushTable();
      if (!inCode) {
        inCode = true;
        codeLang = line.slice(3).trim();
        codeBuf = '';
      } else {
        inCode = false;
        // Render code block with clean style (no box decorations)
        const code = codeBuf.trimEnd();
        if (code) {
          const highlightedLines = hl.highlight(code, codeLang || undefined);
          for (const hlLine of highlightedLines) {
            writeOut(dim('  │ ') + hlLine + '\n');
          }
        }
        codeBuf = '';
        codeLang = '';
      }
      prevBlank = false;
      continue;
    }

    if (inCode) {
      codeBuf += line + '\n';
      continue;
    }

    // Table detection: collect consecutive pipe lines
    const trimmedLine = line.trim();
    if (/^\|.+\|$/.test(trimmedLine)) {
      tableBuf.push(line);
      // Peek ahead: if next line is NOT a pipe line, flush
      const nextLine = (i + 1 < lines.length) ? (lines[i + 1] ?? '') : '';
      if (!/^\|.+\|$/.test(nextLine.trim())) {
        flushTable();
        prevBlank = false;
      }
      continue;
    }

    // Empty line
    if (!trimmedLine) {
      writeOut('\n');
      prevBlank = true;
      continue;
    }

    // Headers
    if (line.startsWith('# ')) {
      const text = line.slice(2).trim();
      if (!prevBlank) writeOut('\n');
      writeOut(bold(white(text)) + '\n');
      prevBlank = false;
    } else if (line.startsWith('## ')) {
      const text = line.slice(3).trim();
      if (!prevBlank) writeOut('\n');
      writeOut(bold(white(text)) + '\n');
      prevBlank = false;
    } else if (line.startsWith('### ')) {
      const text = line.slice(4).trim();
      if (!prevBlank) writeOut('\n');
      writeOut(bold(text) + '\n');
      prevBlank = false;

    // Lists
    } else if (/^[\s]*-\s+\[ \]\s/.test(line)) {
      const text = line.replace(/^[\s]*-\s+\[ \]\s/, '');
      writeOut('  ' + dim('- [ ]') + ' ' + applyInlineFormatting(text) + '\n');
      prevBlank = false;
    } else if (/^[\s]*-\s+\[x\]\s/i.test(line)) {
      const text = line.replace(/^[\s]*-\s+\[[xX]\]\s/, '');
      writeOut('  ' + dim('- [x]') + ' ' + applyInlineFormatting(text) + '\n');
      prevBlank = false;
    } else if (/^[\s]*[-*+]\s/.test(line)) {
      const indent = line.match(/^(\s*)/)?.[1]?.length ?? 0;
      const text = line.replace(/^[\s]*[-*+]\s/, '');
      writeOut(' '.repeat(indent + 2) + dim('-') + ' ' + applyInlineFormatting(text) + '\n');
      prevBlank = false;
    } else if (/^[\s]*\d+[.)]\s/.test(line)) {
      const indent = line.match(/^(\s*)/)?.[1]?.length ?? 0;
      const numMatch = line.match(/^[\s]*(\d+)[.)]\s/);
      const num = numMatch?.[1] ?? '';
      const text = line.replace(/^[\s]*\d+[.)]\s/, '');
      writeOut(' '.repeat(indent + 2) + dim(num + '.') + ' ' + applyInlineFormatting(text) + '\n');
      prevBlank = false;

    // Horizontal rule
    } else if (/^[-*_]{3,}\s*$/.test(trimmedLine)) {
      writeOut(dim('─'.repeat(Math.min(termWidth(), 200))) + '\n');
      prevBlank = false;

    // Blockquote
    } else if (line.startsWith('> ')) {
      writeOut(dim('  ' + applyInlineFormatting(line)) + '\n');
      prevBlank = false;

    // Regular text with inline formatting
    } else {
      writeOut(applyInlineFormatting(line) + '\n');
      prevBlank = false;
    }
  }

  // Flush any remaining table at end of input
  flushTable();

  // Unclosed code block — flush with subtle border
  if (inCode && codeBuf.trim()) {
    codeBuf.trimEnd().split('\n').forEach((codeLine: string) => {
      writeOut(dim('  │ ') + codeLine + '\n');
    });
  }
}

// ── Panel output helpers ──────────────────────────────────────────

export interface HelpSection {
  title: string;
  items: Array<{ key: string; desc: string }>;
}

export function writeHelp(sections: HelpSection[]): void {
  writeDivider();
  writeOut(bold('Nexus Commands') + '\n\n');
  for (const section of sections) {
    writeOut(white(section.title) + '\n');
    for (const item of section.items) {
      writeOut(`  ${cyan(item.key.padEnd(24))} ${dim(item.desc)}\n`);
    }
    writeOut('\n');
  }
  writeOut(dim('Tab=complete  ↑↓=history  ←→=cursor  Esc=cancel') + '\n');
  writeDivider();
}

export function writeList(title: string, items: Array<{ id: string; line: string; sub: string }>): void {
  writeDivider();
  writeOut(bold(title + ` (${items.length})`) + '\n');
  writeOut(dim('─'.repeat(60)) + '\n');
  if (items.length === 0) {
    writeOut(dim('  (empty)') + '\n');
  } else {
    for (const item of items) {
      writeOut(`  ${white(item.line)}` + dim(`  ${item.sub}`) + '\n');
    }
  }
  writeDivider();
}

export function writeStats(stats: any): void {
  writeDivider();
  writeOut(bold('Usage Statistics') + '\n');
  writeOut(dim('─'.repeat(40)) + '\n');
  if (stats.total) {
    writeOut(`  Total cost:     ${white(`$${stats.total.totalCost?.toFixed(4) ?? '0.0000'}`)}\n`);
    writeOut(`  Total tokens:   ${white(stats.total.totalTokens?.toLocaleString() ?? '0')}\n`);
    if (stats.total.cacheReadTokens && stats.total.cacheReadTokens > 0) {
      const cacheReadK = Math.round(stats.total.cacheReadTokens / 100) / 10;
      const totalInput = (stats.total.totalTokens ?? 0) + (stats.total.cacheReadTokens ?? 0);
      const hitPct = totalInput > 0 ? Math.round((stats.total.cacheReadTokens / totalInput) * 100) : 0;
      writeOut(`  Cache saved:    ${white(`${stats.total.cacheReadTokens.toLocaleString()} tokens (${hitPct}%)`)}\n`);
    }
    writeOut(`  Requests:       ${white(String(stats.requests ?? 0))}\n`);
    writeOut(`  Sessions:       ${white(String(stats.activeSessions ?? 0))}\n`);
  }
  writeDivider();
}

/** Write a session history dump (for resume/switch). */
export function writeResumeBanner(sessionTitle: string, messageCount: number): void {
  writeDivider('═');
  writeOut(dim(`Resumed: ${sessionTitle} (${messageCount} messages)`) + '\n');
}

/** Write a compaction notice when context was auto-compacted during streaming. */
export function writeCompactionNotice(result: { level: string; preTokens: number; postTokens: number; compactCount: number }): void {
  const pct = result.preTokens > 0 ? Math.round((1 - result.postTokens / result.preTokens) * 100) : 0;
  writeOut(dim(`  ⟳ Compacted: ${result.preTokens.toLocaleString()}→${result.postTokens.toLocaleString()} tokens (${pct}% reduction, L: ${result.level})`) + '\n');
}

// ── Context grid ───────────────────────────────────────────────────

export interface ContextBreakdown {
  systemPromptTokens: number;
  messageTokens: number;
  toolTokens: number;
  otherTokens: number;
  totalTokens: number;
  contextWindow: number;
  cacheReadTokens: number;
  msgCount: number;
  toolCount: number;
  /** Phase 21: cache hit ratio diagnostics */
  cacheDiagnostics?: {
    currentRatio: number;
    windowAvg: number;
    trend: 'improving' | 'degrading' | 'stable';
    lowHitWarning: boolean;
    prefixStable: boolean;
  };
}

/** Colored ASCII grid visualizing context window usage distribution. */
export function writeContextGrid(b: ContextBreakdown): void {
  const w = Math.min(termWidth(), 80);
  const barW = w - 14; // room for label + padding

  writeDivider();
  writeOut(bold('Context Window Usage') + '\n');
  writeOut(dim('─'.repeat(w)) + '\n');

  const categories: Array<{ label: string; tokens: number; color: (s: string) => string }> = [
    { label: 'System', tokens: b.systemPromptTokens, color: accent },
    { label: 'Messages', tokens: b.messageTokens, color: green },
    { label: 'Tools', tokens: b.toolTokens, color: yellow },
    { label: 'Other', tokens: b.otherTokens, color: cyan },
  ];

  const used = b.totalTokens;
  const free = Math.max(0, b.contextWindow - used);
  const maxW = b.contextWindow;

  for (const cat of categories) {
    const pct = maxW > 0 ? Math.min(100, Math.round((cat.tokens / maxW) * 100)) : 0;
    const blocks = maxW > 0 ? Math.max(0, Math.min(barW, Math.round((cat.tokens / maxW) * barW))) : 0;
    const empty = barW - blocks;
    const label = cat.label.padEnd(10);
    const display = blocks > 0 ? cat.color('█'.repeat(blocks)) : '';
    const remains = empty > 0 ? dim('░'.repeat(empty)) : '';
    writeOut(`  ${label}${display}${remains} ${dim(`${cat.tokens.toLocaleString()}t (${pct}%)`)}\n`);
  }

  // Free row
  if (free > 0) {
    const freePct = maxW > 0 ? Math.round((free / maxW) * 100) : 100;
    const freeBlocks = maxW > 0 ? Math.round((free / maxW) * barW) : barW;
    const freeRemains = barW - freeBlocks;
    const freeDisplay = freeBlocks > 0 ? dim('░'.repeat(freeBlocks)) : '';
    writeOut(`  ${'Free'.padEnd(10)}${freeDisplay}${dim('░'.repeat(Math.max(0, freeRemains)))} ${dim(`${free.toLocaleString()}t (${freePct}%)`)}\n`);
  }

  writeOut(dim('─'.repeat(w)) + '\n');

  // Summary line
  const usedPct = maxW > 0 ? Math.round((used / maxW) * 1000) / 10 : 0;
  const pctColor = usedPct > 90 ? red : usedPct > 70 ? yellow : green;
  const summary = `Total: ${used.toLocaleString()} / ${maxW.toLocaleString()} tokens ${pctColor(`(${usedPct}%)`)}`;
  writeOut(`  ${summary}\n`);

  if (b.cacheReadTokens > 0) {
    const totalInput = used + b.cacheReadTokens;
    const cachePct = Math.round((b.cacheReadTokens / totalInput) * 100);
    writeOut(`  Cache saved: ${green(`${b.cacheReadTokens.toLocaleString()} tokens (${cachePct}%)`)}\n`);
  }

  // Phase 21: Cache diagnostics — hit ratio, trend, prefix stability
  if (b.cacheDiagnostics) {
    const d = b.cacheDiagnostics;
    const ratioPct = Math.round(d.currentRatio * 100);
    const avgPct = Math.round(d.windowAvg * 100);
    const ratioColor = ratioPct > 70 ? green : ratioPct > 40 ? yellow : red;
    const trendIcon = d.trend === 'improving' ? green('▲') : d.trend === 'degrading' ? red('▼') : dim('─');
    writeOut(`  Cache hit rate: ${ratioColor(`${ratioPct}%`)} (avg ${avgPct}% over last 10) ${trendIcon}\n`);
    if (d.lowHitWarning) {
      writeOut(`  ${red('⚠ Low cache hit rate detected.')} Prefix may have drifted. Check NEXUS.md or tool changes.\n`);
    }
    if (!d.prefixStable) {
      writeOut(`  ${yellow('⚠ System prompt prefix changed — cache invalidated.')}\n`);
    } else {
      writeOut(`  ${dim('Prefix stable — cache intact.')}\n`);
    }
  }

  writeOut(dim(`  ${b.msgCount} messages · ${b.toolCount} tools registered`) + '\n');
  writeDivider();
}
