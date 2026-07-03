import hljs from 'highlight.js';

export interface HighlightedLine {
  text: string;
  tokens: Array<{ text: string; color?: string; bold?: boolean }>;
}

// ── Scope → accent-agnostic syntax coloring (subtle, readable on any bg) ──
// Primary hues: cool teal for strings, warm amber for numbers, muted blue for functions.
// Does NOT hardcode accent — remains neutral across mode themes.
const SCOPE_TO_COLOR: Record<string, string> = {
  keyword: '#c0a0d0',
  string: '#5dbea8',
  comment: '#606870',
  number: '#d4b870',
  function: '#7da8c8',
  title: '#c0a0d0',
  built_in: '#b898c8',
  literal: '#d08580',
  type: '#a0c0d0',
  params: '#d0d4d8',
  meta: '#606870',
};

const BOLD_SCOPES = new Set(['keyword', 'title', 'built_in', 'type']);

// ── ANSI helpers ──────────────────────────────────────────────────────────────
function hexToAnsi(hex: string): string {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return `\x1b[38;2;${r};${g};${b}m`;
}

const ANSI_RESET = '\x1b[0m';
const ANSI_BOLD = '\x1b[1m';
const ANSI_DIM = '\x1b[2m';
const ANSI_GREEN = '\x1b[38;2;93;190;168m';
const ANSI_RED = '\x1b[38;2;212;105;107m';
const ANSI_CYAN = '\x1b[38;2;26;175;184m';
const ANSI_DIM_GRAY = '\x1b[38;2;96;104;112m';

// ── HTML entity decoding ──────────────────────────────────────────────────────
const ENTITY_MAP: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&#x27;': "'",
};

function decodeEntities(html: string): string {
  return html.replace(/&(?:amp|lt|gt|quot|#39|#x27);/g, (m) => ENTITY_MAP[m] ?? m);
}

// ── Token extraction from highlight.js HTML output ────────────────────────────
interface RawToken {
  text: string;
  scope: string | null;
}

/**
 * Recursively extract leaf tokens from highlight.js HTML.
 * Nested spans resolve to the innermost scope.
 */
function extractTokens(html: string): RawToken[] {
  const tokens: RawToken[] = [];
  let remaining = html;

  while (remaining.length > 0) {
    const tagMatch = remaining.match(/^<span class="([^"]*)">/);

    if (tagMatch) {
      const classes = tagMatch[1];
      remaining = remaining.slice(tagMatch[0].length);

      // Find matching closing tag accounting for nesting
      const { inner, rest } = extractSpanContent(remaining);
      remaining = rest;

      // Extract scope from hljs-* class
      const scope = classes
        .split(/\s+/)
        .find((c) => c.startsWith('hljs-'))
        ?.slice(5); // strip "hljs-" prefix

      // Recurse into inner content (may contain nested spans)
      const innerTokens = extractTokens(inner);
      // Scope propagates downward unless inner tokens already have scopes
      for (const t of innerTokens) {
        tokens.push({
          text: t.text,
          scope: t.scope ?? scope ?? null,
        });
      }
    } else {
      // Plain text until next tag or end
      const nextTag = remaining.indexOf('<span ');
      if (nextTag === -1) {
        if (remaining.length > 0) {
          tokens.push({ text: decodeEntities(remaining), scope: null });
        }
        remaining = '';
      } else {
        if (nextTag > 0) {
          tokens.push({ text: decodeEntities(remaining.slice(0, nextTag)), scope: null });
        }
        remaining = remaining.slice(nextTag);
      }
    }
  }

  return tokens;
}

/**
 * Given HTML starting inside a <span>, return the inner content (before </span>)
 * and the rest after </span>, correctly handling nested spans.
 */
function extractSpanContent(html: string): { inner: string; rest: string } {
  let depth = 1;
  let pos = 0;

  while (pos < html.length && depth > 0) {
    const nextOpen = html.indexOf('<span ', pos);
    const nextClose = html.indexOf('</span>', pos);

    if (nextClose === -1) {
      // No closing tag found — return rest as inner
      return { inner: html, rest: '' };
    }

    if (nextOpen !== -1 && nextOpen < nextClose) {
      depth++;
      pos = nextOpen + 6; // skip past "<span "
    } else {
      depth--;
      if (depth === 0) {
        return { inner: html.slice(0, nextClose), rest: html.slice(nextClose + 7) };
      }
      pos = nextClose + 7;
    }
  }

  return { inner: html, rest: '' };
}

// ── Resolved scope helpers ────────────────────────────────────────────────────
/**
 * Resolve a compound scope (e.g. "title function_") to its base scope.
 */
function resolveScope(rawScope: string): string {
  // Handle compound scopes like "title function_", "title class_", "title class_ inherited_"
  const base = rawScope.split(' ')[0];
  // Handle dotted sub-scopes like "title.function_" — extract the base
  return base.split('.')[0];
}

/**
 * Get the hex color for a highlight.js scope name.
 */
function getScopeColor(scope: string): string | undefined {
  const base = resolveScope(scope);
  return SCOPE_TO_COLOR[base];
}

function isBoldScope(scope: string): boolean {
  const base = resolveScope(scope);
  return BOLD_SCOPES.has(base);
}

// ── SyntaxHighlighter ─────────────────────────────────────────────────────────
export class SyntaxHighlighter {
  /**
   * Highlight code and return ANSI-colored lines for terminal rendering.
   */
  highlight(code: string, language?: string): string[] {
    if (!code) return [''];

    const result = language
      ? hljs.highlight(code, { language, ignoreIllegals: true })
      : hljs.highlightAuto(code);

    const tokens = extractTokens(result.value);
    return tokensToLines(tokens, code.split('\n').length);
  }

  // Common languages for auto-detection to improve accuracy on small snippets
  private static LANGUAGES = [
    'javascript', 'typescript', 'python', 'bash',
    'json', 'css', 'html', 'sql', 'yaml', 'markdown',
    'ruby', 'go', 'rust', 'java', 'c', 'cpp', 'php',
    'xml', 'diff', 'shell',
  ];

  /**
   * Detect the programming language of a code block.
   * Returns the language name or undefined if detection confidence is too low.
   */
  detectLanguage(code: string): string | undefined {
    if (!code.trim()) return undefined;

    const result = hljs.highlightAuto(code, SyntaxHighlighter.LANGUAGES);
    // Only return if relevance is above a minimum threshold
    if (result.relevance < 2) return undefined;
    return result.language ?? undefined;
  }

  /**
   * Render a unified diff with +/- line coloring.
   * - Lines starting with `+` → green
   * - Lines starting with `-` → red
   * - Lines starting with `@@` → cyan (hunk header)
   * - All other lines → dim
   */
  renderDiff(diffText: string): string[] {
    const lines = diffText.split('\n');

    return lines.map((line) => {
      if (line.startsWith('+') && !line.startsWith('+++')) {
        return `${ANSI_GREEN}${line}${ANSI_RESET}`;
      }
      if (line.startsWith('-') && !line.startsWith('---')) {
        return `${ANSI_RED}${line}${ANSI_RESET}`;
      }
      if (line.startsWith('@@')) {
        return `${ANSI_CYAN}${line}${ANSI_RESET}`;
      }
      return `${ANSI_DIM_GRAY}${line}${ANSI_RESET}`;
    });
  }

  /**
   * Get the terminal hex color for a highlight.js scope name.
   * Returns a default dim color for unknown scopes.
   */
  getColor(scope: string): string {
    return getScopeColor(scope) ?? '#6b7280';
  }
}

// ── Internal: convert raw tokens to ANSI-colored lines ────────────────────────
function tokensToAnsi(tokens: RawToken[]): string {
  const parts: string[] = [];

  for (const token of tokens) {
    if (token.scope) {
      const color = getScopeColor(token.scope);
      const bold = isBoldScope(token.scope);

      let formatted = token.text;
      if (bold) formatted = `${ANSI_BOLD}${formatted}`;
      if (color) formatted = `${hexToAnsi(color)}${formatted}`;
      if (bold || color) formatted = `${formatted}${ANSI_RESET}`;

      parts.push(formatted);
    } else {
      parts.push(token.text);
    }
  }

  return parts.join('');
}

function tokensToLines(tokens: RawToken[], lineCount: number): string[] {
  // Split tokens by newlines to preserve line structure
  const fullText = tokensToAnsi(tokens);
  const lines = fullText.split('\n');

  // Preserve trailing empty lines
  while (lines.length < lineCount) {
    lines.push('');
  }

  return lines;
}
