// @ts-nocheck
// Browser tools — Headless Playwright-based web browsing for Nexus AI (Phase 13.1)
// Uses lazy-loaded playwright-core (lightweight, no bundled browsers).
import type { ToolManifest, ToolResult } from '@nexus-ai/shared';
import { checkSSRF } from '../../security/SSRFCheck.js';
import { validatePath } from '../../security/PathCheck.js';

const DEFAULT_TIMEOUT_MS = 30_000;

// ── Lazy browser state ────────────────────────────────────────────
let _browser: any = null;
let _page: any = null;

async function getPage(): Promise<any> {
  if (!_browser) {
    // @ts-expect-error — playwright-core is an optional peer dependency, lazy-loaded at runtime
    const { chromium } = await import('playwright-core');
    _browser = await chromium.launch({ headless: true });
  }
  if (!_page) {
    _page = await _browser.newPage();
  }
  return _page;
}

export async function closeBrowser(): Promise<void> {
  try { await _page?.close(); } catch { /* ignore */ }
  try { await _browser?.close(); } catch { /* ignore */ }
  _page = null;
  _browser = null;
}

// ── Helper: SSRF-guard a URL argument ─────────────────────────────
function checkUrl(url: unknown): ToolResult | null {
  const urlStr = String(url ?? '');
  if (!urlStr) {
    return { toolCallId: '', output: '', error: 'Missing required argument: url', errorCode: 'INVALID_ARGS' };
  }
  try {
    new URL(urlStr);
  } catch {
    return { toolCallId: '', output: '', error: `Invalid URL: ${urlStr}`, errorCode: 'INVALID_ARGS' };
  }
  const ssrf = checkSSRF(urlStr);
  if (!ssrf.safe) {
    return { toolCallId: '', output: '', error: `SSRF blocked: ${ssrf.reason}`, errorCode: 'INSECURE_INPUT' };
  }
  return null; // all clear
}

// ── 1. browser_navigate ────────────────────────────────────────────

export const browserNavigateTool: ToolManifest = {
  definition: {
    name: 'browser_navigate',
    description: 'Navigate to a URL in the headless browser. Returns the page title and visible text content.',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'The URL to navigate to' },
      },
      required: ['url'],
    },
    requiresConfirmation: true,
    timeout: DEFAULT_TIMEOUT_MS,
  },
  permission: 'ask-user',
  handler: async (args: Record<string, unknown>): Promise<ToolResult> => {
    const ssrfErr = checkUrl(args.url);
    if (ssrfErr) return ssrfErr;

    const url = String(args.url);
    try {
      const page = await getPage();
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 25_000 });
      const title = await page.title();
      // @ts-expect-error — evaluate runs in browser context where `document` exists
      const text: string = await page.evaluate(() => (document.body?.innerText ?? '').slice(0, 10_000));
      return { toolCallId: '', output: JSON.stringify({ title, text }) };
    } catch (err) {
      return {
        toolCallId: '', output: '',
        error: `Navigation failed: ${err instanceof Error ? err.message : String(err)}`,
        errorCode: 'EXECUTION_FAILED',
      };
    }
  },
};

// ── 2. browser_click ───────────────────────────────────────────────

export const browserClickTool: ToolManifest = {
  definition: {
    name: 'browser_click',
    description: 'Click an element matching a CSS selector in the headless browser. Waits for navigation if the click triggers one.',
    parameters: {
      type: 'object',
      properties: {
        selector: { type: 'string', description: 'CSS selector of the element to click' },
        waitForNavigation: { type: 'boolean', description: 'If true, wait for navigation after clicking (default false)' },
      },
      required: ['selector'],
    },
    requiresConfirmation: true,
    timeout: DEFAULT_TIMEOUT_MS,
  },
  permission: 'ask-user',
  handler: async (args: Record<string, unknown>): Promise<ToolResult> => {
    const selector = String(args.selector ?? '');
    if (!selector) {
      return { toolCallId: '', output: '', error: 'Missing required argument: selector', errorCode: 'INVALID_ARGS' };
    }
    const waitNav = args.waitForNavigation === true;

    try {
      const page = await getPage();
      if (waitNav) {
        await Promise.all([
          page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 25_000 }),
          page.click(selector),
        ]);
      } else {
        await page.click(selector);
      }
      const title = await page.title();
      // @ts-expect-error — evaluate runs in browser context where `document` exists
      const text: string = await page.evaluate(() => (document.body?.innerText ?? '').slice(0, 5_000));
      return { toolCallId: '', output: JSON.stringify({ title, text }) };
    } catch (err) {
      return {
        toolCallId: '', output: '',
        error: `Click failed: ${err instanceof Error ? err.message : String(err)}`,
        errorCode: 'EXECUTION_FAILED',
      };
    }
  },
};

// ── 3. browser_screenshot ──────────────────────────────────────────

export const browserScreenshotTool: ToolManifest = {
  definition: {
    name: 'browser_screenshot',
    description: 'Take a screenshot of the current page or a specific element. Saves to the given file path.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'File path to save the screenshot (PNG).' },
        selector: { type: 'string', description: 'Optional CSS selector to screenshot only that element.' },
        fullPage: { type: 'boolean', description: 'If true, capture the full scrollable page (default true).' },
      },
      required: ['path'],
    },
    requiresConfirmation: true,
    timeout: DEFAULT_TIMEOUT_MS,
  },
  permission: 'ask-user',
  handler: async (args: Record<string, unknown>): Promise<ToolResult> => {
    const path = String(args.path ?? '');
    if (!path) {
      return { toolCallId: '', output: '', error: 'Missing required argument: path', errorCode: 'INVALID_ARGS' };
    }

    const pathCheck = validatePath(path, { write: true });
    if (!pathCheck.safe) {
      return { toolCallId: '', output: '', error: `Path blocked: ${pathCheck.reason}`, errorCode: 'INSECURE_INPUT' };
    }

    const fullPage = args.fullPage !== false;
    const selector = args.selector ? String(args.selector) : null;

    try {
      const page = await getPage();
      const buffer = selector
        ? await (await page.$(selector))?.screenshot({ type: 'png' })
        : await page.screenshot({ fullPage, type: 'png' });

      if (!buffer) {
        return { toolCallId: '', output: '', error: `Screenshot failed: element not found for selector "${selector}"`, errorCode: 'EXECUTION_FAILED' };
      }

      const { writeFile } = await import('node:fs/promises');
      const { dirname } = await import('node:path');
      const { mkdirSync, existsSync } = await import('node:fs');
      const dir = dirname(path);
      if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
      await writeFile(path, buffer);

      return { toolCallId: '', output: `Screenshot saved to ${path} (${buffer.length} bytes)` };
    } catch (err) {
      return {
        toolCallId: '', output: '',
        error: `Screenshot failed: ${err instanceof Error ? err.message : String(err)}`,
        errorCode: 'EXECUTION_FAILED',
      };
    }
  },
};

// ── 4. browser_type ─────────────────────────────────────────────────

export const browserTypeTool: ToolManifest = {
  definition: {
    name: 'browser_type',
    description: 'Type text into an input element matching a CSS selector. Optionally press Enter to submit.',
    parameters: {
      type: 'object',
      properties: {
        selector: { type: 'string', description: 'CSS selector of the input element' },
        text: { type: 'string', description: 'Text to type into the element' },
        submit: { type: 'boolean', description: 'If true, press Enter after typing (default false)' },
      },
      required: ['selector', 'text'],
    },
    requiresConfirmation: true,
    timeout: DEFAULT_TIMEOUT_MS,
  },
  permission: 'ask-user',
  handler: async (args: Record<string, unknown>): Promise<ToolResult> => {
    const selector = String(args.selector ?? '');
    const text = String(args.text ?? '');
    if (!selector) {
      return { toolCallId: '', output: '', error: 'Missing required argument: selector', errorCode: 'INVALID_ARGS' };
    }
    if (!text) {
      return { toolCallId: '', output: '', error: 'Missing required argument: text', errorCode: 'INVALID_ARGS' };
    }
    const submit = args.submit === true;

    try {
      const page = await getPage();
      await page.fill(selector, text);
      if (submit) {
        await page.press(selector, 'Enter');
      }
      return { toolCallId: '', output: `Typed "${text}" into ${selector}${submit ? ' and pressed Enter' : ''}` };
    } catch (err) {
      return {
        toolCallId: '', output: '',
        error: `Type failed: ${err instanceof Error ? err.message : String(err)}`,
        errorCode: 'EXECUTION_FAILED',
      };
    }
  },
};

// ── 5. browser_snapshot ─────────────────────────────────────────────

export const browserSnapshotTool: ToolManifest = {
  definition: {
    name: 'browser_snapshot',
    description: 'Capture an accessibility snapshot of the current page. Returns a structured accessibility tree useful for understanding page layout without visual rendering.',
    parameters: {
      type: 'object',
      properties: {
        selector: { type: 'string', description: 'Optional CSS selector to snapshot only a sub-tree.' },
      },
      required: [],
    },
    requiresConfirmation: true,
    timeout: DEFAULT_TIMEOUT_MS,
  },
  permission: 'ask-user',
  handler: async (args: Record<string, unknown>): Promise<ToolResult> => {
    const selector = args.selector ? String(args.selector) : null;

    try {
      const page = await getPage();
      // Use page.accessibility.snapshot for structured a11y tree
      const snapshot = await page.accessibility.snapshot({ root: selector ? await page.$(selector) : undefined });
      return { toolCallId: '', output: JSON.stringify(snapshot) };
    } catch (err) {
      return {
        toolCallId: '', output: '',
        error: `Snapshot failed: ${err instanceof Error ? err.message : String(err)}`,
        errorCode: 'EXECUTION_FAILED',
      };
    }
  },
};
