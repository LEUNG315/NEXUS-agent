import type { ToolManifest, ToolResult } from '@nexus-ai/shared';

const DEFAULT_TIMEOUT_MS = 30_000;

interface SearchResult {
  title: string;
  url: string;
  snippet: string;
}

interface SearchProviderConnection {
  apiKey: string;
  endpoint: string;
}

let searchConfigGetter: (() => SearchProviderConnection | null) | null = null;

export function setWebSearchConfigGetter(getter: () => SearchProviderConnection | null): void {
  searchConfigGetter = getter;
}

export const webSearchTool: ToolManifest = {
  definition: {
    name: 'web-search',
    description:
      'Search the web using a configurable search API. Returns titles, URLs, and snippets of matching results.',
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'The search query string.',
        },
      },
      required: ['query'],
    },
    requiresConfirmation: true,
    timeout: DEFAULT_TIMEOUT_MS,
  },
  permission: 'ask-user',
  handler: async (args: Record<string, unknown>): Promise<ToolResult> => {
    const query = String(args.query ?? '').trim();

    if (!query) {
      return {
        toolCallId: '',
        output: '',
        error: 'Missing required argument: query',
      };
    }

    const config = searchConfigGetter?.() ?? null;

    if (!config) {
      return {
        toolCallId: '',
        output: '',
        error: 'Web search is NOT available (no API key configured). Do NOT retry web-search — it will fail again. Use web-fetch on 1-2 authoritative sources instead.',
      };
    }

    if (!config.apiKey) {
      return {
        toolCallId: '',
        output: '',
        error: 'Search API key is missing. Check your configuration.',
      };
    }

    let url: string;
    try {
      url = new URL(config.endpoint).toString();
    } catch {
      return {
        toolCallId: '',
        output: '',
        error: `Invalid search endpoint URL: ${config.endpoint}`,
      };
    }

    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), DEFAULT_TIMEOUT_MS);

      let response: Response;
    const isBrave = config.endpoint.includes('brave.com');
    const isGoogle = config.endpoint.includes('googleapis.com');

    try {
      if (isGoogle) {
        // Google CSE uses GET with API key + cx in the URL
        response = await fetch(url, { signal: controller.signal });
      } else if (isBrave) {
        // Brave uses GET with query param
        const searchUrl = new URL(config.endpoint);
        searchUrl.searchParams.set('q', query);
        response = await fetch(searchUrl.toString(), {
          headers: {
            'Accept': 'application/json',
            'Accept-Encoding': 'gzip',
            'X-Subscription-Token': config.apiKey,
          },
          signal: controller.signal,
        });
      } else {
        // Serper / generic — POST with JSON body
        response = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-API-Key': config.apiKey,
          },
          body: JSON.stringify({ q: query }),
          signal: controller.signal,
        });
      }
      } finally {
        clearTimeout(timer);
      }

      if (!response.ok) {
        return {
          toolCallId: '',
          output: '',
          error: `Search API returned HTTP ${response.status}: ${response.statusText}`,
        };
      }

      const data = (await response.json()) as unknown;

      // Try to extract results from common response shapes
      let rawResults: unknown[] = [];

      if (data && typeof data === 'object') {
        const obj = data as Record<string, unknown>;
        // Brave: { web: { results: [...] } }
        if (obj.web && typeof obj.web === 'object') {
          const web = obj.web as Record<string, unknown>;
          if (Array.isArray(web.results)) rawResults = web.results as unknown[];
        }
        // Serper: { organic: [...] }
        if (rawResults.length === 0 && Array.isArray(obj.organic)) {
          rawResults = obj.organic as unknown[];
        }
        // Alternate SerpAPI format: { organic_results: [...] }
        if (rawResults.length === 0 && Array.isArray(obj.organic_results)) {
          rawResults = obj.organic_results as unknown[];
        } else if (rawResults.length === 0 && Array.isArray(obj.results)) {
          rawResults = obj.results as unknown[];
        } else if (rawResults.length === 0 && Array.isArray(obj.items)) {
          rawResults = obj.items as unknown[];
        } else if (rawResults.length === 0 && Array.isArray(obj.data)) {
          rawResults = obj.data as unknown[];
        }
      }

      const results: SearchResult[] = [];
      for (const item of rawResults) {
        if (results.length >= 20) break;
        if (item && typeof item === 'object') {
          const r = item as Record<string, unknown>;
          results.push({
            title: String(r.title ?? ''),
            url: String(r.link ?? r.url ?? ''),
            snippet: String(r.snippet ?? r.description ?? ''),
          });
        }
      }

      return {
        toolCallId: '',
        output: JSON.stringify({
          query,
          results,
          total: results.length,
        }),
      };
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        return {
          toolCallId: '',
          output: '',
          error: `Search request timed out after ${DEFAULT_TIMEOUT_MS}ms`,
        };
      }

      return {
        toolCallId: '',
        output: '',
        error: `Web search failed: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  },
};
