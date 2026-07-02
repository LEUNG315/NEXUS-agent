import type { ToolManifest, ToolResult } from '@nexus-ai/shared';
import { checkSSRF } from '../../security/SSRFCheck.js';

// jsdom and readability lack TypeScript types. Use dynamic import with explicit typing.
let _jsdomClass: any;
let _readabilityClass: any;

async function getReadability() {
  if (!_readabilityClass) {
    const mod = await import('@mozilla/readability');
    _readabilityClass = mod.Readability;
  }
  return _readabilityClass;
}

async function getJSDOM() {
  if (!_jsdomClass) {
    const mod = await import('jsdom');
    _jsdomClass = mod.JSDOM;
  }
  return _jsdomClass;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_OUTPUT_CHARS = 30_000;

/** Extract readable article content from HTML using Mozilla Readability.
 *  Falls back to regex-based tag removal if JSDOM parsing fails. */
async function extractContent(html: string, url: string): Promise<string> {
  try {
    const [JSDOM, Readability] = await Promise.all([getJSDOM(), getReadability()]);
    const doc = new JSDOM(html, { url });
    const reader = new Readability(doc.window.document);
    const article = reader.parse();
    if (article && article.textContent && article.textContent.length > 50) {
      const text = article.textContent.replace(/\s{2,}/g, '\n').trim();
      if (text.length > MAX_OUTPUT_CHARS) {
        return text.slice(0, MAX_OUTPUT_CHARS) + `\n\n[Article extracted by Readability. ${(text.length/1024).toFixed(1)}KB total — showing first ${(MAX_OUTPUT_CHARS/1024).toFixed(0)}KB.]`;
      }
      return text;
    }
    // Readability returned empty/near-empty — don't fall back to raw HTML
    return '';
  } catch {
    // JSDOM failed (malformed HTML, OOM). Fall back to regex strip.
    return stripHtmlFallback(html);
  }
}

/** Regex-based HTML stripping as fallback for when JSDOM/Readability fails. */
function stripHtmlFallback(html: string): string {
  let result = html;
  const BLOCK_TAGS = ['script', 'style', 'noscript', 'nav', 'footer', 'header', 'aside', 'iframe', 'form', 'svg', 'select', 'textarea'];
  for (const tag of BLOCK_TAGS) {
    result = result.replace(new RegExp(`<${tag}[^>]*>[\\s\\S]*?<\\/${tag}>`, 'gi'), '');
  }
  result = result.replace(/<(?:link|meta|base)[^>]*\/?>/gi, '');
  result = result.replace(/<[^>]+>/g, ' ');
  result = result.replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&quot;/gi, '"').replace(/&#x27;/gi, "'");
  result = result.replace(/&#(\d+);/gi, (_m, n) => String.fromCodePoint(parseInt(n, 10)));
  result = result.replace(/\s{2,}/g, ' ').trim();
  return result;
}

async function fetchWithTimeout(url: string, timeoutMs: number): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { signal: controller.signal });
    return response;
  } finally {
    clearTimeout(timer);
  }
}

export const webFetchTool: ToolManifest = {
  definition: {
    name: 'web-fetch',
    description: 'Fetch a URL and return its content. HTML pages are automatically converted to clean, readable text using article extraction.',
    parameters: {
      type: 'object',
      properties: {
        url: {
          type: 'string',
          description: 'The URL to fetch. Must be a valid HTTP or HTTPS URL.',
        },
      },
      required: ['url'],
    },
    requiresConfirmation: true,
    timeout: DEFAULT_TIMEOUT_MS,
  },
  permission: 'ask-user',
  handler: async (args: Record<string, unknown>): Promise<ToolResult> => {
    const url = String(args.url ?? '');

    if (!url) {
      return { toolCallId: '', output: '', error: 'Missing required argument: url' };
    }

    let parsedUrl: URL;
    try {
      parsedUrl = new URL(url);
    } catch {
      return { toolCallId: '', output: '', error: `Invalid URL: ${url}` };
    }

    const ssrfCheck = checkSSRF(url);
    if (!ssrfCheck.safe) {
      return { toolCallId: '', output: '', error: `Fetch rejected (SSRF protection): ${ssrfCheck.reason}` };
    }

    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      return { toolCallId: '', output: '', error: `Unsupported protocol: ${parsedUrl.protocol}. Only HTTP and HTTPS are allowed.` };
    }

    try {
      const response = await fetchWithTimeout(url, DEFAULT_TIMEOUT_MS);

      if (!response.ok) {
        return { toolCallId: '', output: '', error: `HTTP ${response.status}: ${response.statusText}` };
      }

      const text = await response.text();
      const contentType = response.headers.get('content-type') ?? '';
      const isHtml = text.trim().startsWith('<') || contentType.includes('html');

      if (!isHtml) {
        // Plain text, JSON, etc. — cap at 50KB
        const result = text.length > 50_000
          ? text.slice(0, 50_000) + `\n\n[Truncated from ${(text.length/1024).toFixed(0)}KB.]`
          : text;
        return { toolCallId: '', output: result };
      }

      // HTML: use Readability article extraction
      const article = await extractContent(text, url);
      if (article) {
        return { toolCallId: '', output: article };
      }

      // Readability found nothing useful — page might be an SPA, PDF, or login wall
      return {
        toolCallId: '',
        output: '',
        error: `No readable article content found at ${parsedUrl.hostname}. The page may require JavaScript rendering, authentication, or contain only navigation/shell content. Try a different URL or a more specific resource.`,
      };
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        return { toolCallId: '', output: '', error: `Request timed out after ${DEFAULT_TIMEOUT_MS}ms` };
      }
      return { toolCallId: '', output: '', error: `Fetch failed: ${err instanceof Error ? err.message : String(err)}` };
    }
  },
};
