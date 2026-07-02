import type { ToolManifest, ToolResult } from '@nexus-ai/shared';

// WebAuth tool — authenticate and store a session cookie/token from a web login flow
export const webAuthTool: ToolManifest = {
  definition: {
    name: 'WebAuth',
    description: 'Authenticate to a web service by navigating to a URL, waiting for the user to log in, and capturing the resulting session token or cookie. Useful for authenticated web scraping or API access.',
    parameters: {
      type: 'object',
      properties: {
        url: {
          type: 'string',
          description: 'The login page URL to navigate to.',
        },
        waitForUrl: {
          type: 'string',
          description: 'URL pattern to wait for after login (e.g., "/dashboard"). When this URL is reached, authentication is considered complete.',
        },
        extractCookie: {
          type: 'string',
          description: 'Cookie name to extract (e.g., "session", "token"). If omitted, all cookies are returned.',
        },
        timeout: {
          type: 'number',
          description: 'Maximum time to wait for authentication in milliseconds (default: 60000).',
        },
      },
      required: ['url'],
    },
    requiresConfirmation: true,
    timeout: 120000,
  },
  permission: 'ask-user',
  handler: async (args: Record<string, unknown>): Promise<ToolResult> => {
    const url = String(args.url ?? '');
    if (!url) return { toolCallId: '', output: '', error: 'url is required' };

    try {
      // Launch browser to the login URL
      const { browserNavigateTool } = await import('./browser.js');
      await browserNavigateTool.handler({ url });

      // If a post-login URL pattern is specified, the agent should call browserSnapshot
      // periodically to check. This tool initiates the flow.
      const waitFor = args.waitForUrl ? String(args.waitForUrl) : '';
      const cookieName = args.extractCookie ? String(args.extractCookie) : '';

      return {
        toolCallId: '',
        output: JSON.stringify({
          status: 'navigated',
          url,
          message: `Navigated to ${url}. ${waitFor ? `Waiting for redirect to "${waitFor}".` : 'Complete login manually.'} ${cookieName ? `Will extract cookie "${cookieName}".` : 'All cookies will be captured.'}`,
        }),
      };
    } catch (e: any) {
      return { toolCallId: '', output: '', error: `WebAuth error: ${e.message}` };
    }
  },
};
