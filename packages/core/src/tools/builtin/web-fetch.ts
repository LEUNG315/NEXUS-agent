import type { ToolManifest, ToolResult } from '@nexus-ai/shared';
import { checkSSRF } from '../../security/SSRFCheck.js';

const DEFAULT_TIMEOUT_MS = 30_000;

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
    description: 'Fetch the contents of a URL and return the response body as text.',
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
      return {
        toolCallId: '',
        output: '',
        error: 'Missing required argument: url',
      };
    }

    let parsedUrl: URL;
    try {
      parsedUrl = new URL(url);
    } catch {
      return {
        toolCallId: '',
        output: '',
        error: `Invalid URL: ${url}`,
      };
    }

    // ── System-level SSRF protection ────────────────────────────
    const ssrfCheck = checkSSRF(url);
    if (!ssrfCheck.safe) {
      return {
        toolCallId: '',
        output: '',
        error: `Fetch rejected (SSRF protection): ${ssrfCheck.reason}`,
      };
    }

    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      return {
        toolCallId: '',
        output: '',
        error: `Unsupported protocol: ${parsedUrl.protocol}. Only HTTP and HTTPS are allowed.`,
      };
    }

    try {
      const response = await fetchWithTimeout(url, DEFAULT_TIMEOUT_MS);

      if (!response.ok) {
        return {
          toolCallId: '',
          output: '',
          error: `HTTP ${response.status}: ${response.statusText}`,
        };
      }

      const text = await response.text();

      // Limit response size to 1 MB
      const MAX_RESPONSE_SIZE = 1 * 1024 * 1024;
      if (text.length > MAX_RESPONSE_SIZE) {
        const truncated = text.slice(0, MAX_RESPONSE_SIZE);
        return {
          toolCallId: '',
          output: truncated,
          error: `Response truncated: size ${text.length} exceeds max ${MAX_RESPONSE_SIZE} bytes`,
        };
      }

      return {
        toolCallId: '',
        output: text,
      };
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        return {
          toolCallId: '',
          output: '',
          error: `Request timed out after ${DEFAULT_TIMEOUT_MS}ms`,
        };
      }

      return {
        toolCallId: '',
        output: '',
        error: `Fetch failed: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  },
};
