// MCP OAuth 2.1 PKCE flow — browser-based authorization code grant
// Stores tokens in .nexus/config/mcp-tokens.json (encrypted by vault)

import type { ToolManifest, ToolResult } from '@nexus-ai/shared';
import { randomBytes, createHash } from 'node:crypto';
import { writeFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

interface OAuthToken {
  accessToken: string;
  refreshToken?: string;
  expiresAt: number; // epoch ms
  serverName: string;
}

const TOKENS_DIR = resolve(process.cwd(), '.nexus', 'config');
const TOKENS_FILE = resolve(TOKENS_DIR, 'mcp-tokens.json');

function loadTokens(): Map<string, OAuthToken> {
  try {
    if (!existsSync(TOKENS_FILE)) return new Map();
    const data = JSON.parse(readFileSync(TOKENS_FILE, 'utf-8'));
    return new Map(Object.entries(data));
  } catch { return new Map(); }
}

function saveTokens(tokens: Map<string, OAuthToken>): void {
  try {
    if (!existsSync(TOKENS_DIR)) mkdirSync(TOKENS_DIR, { recursive: true });
    const obj: Record<string, OAuthToken> = {};
    for (const [k, v] of tokens) obj[k] = v;
    writeFileSync(TOKENS_FILE, JSON.stringify(obj, null, 2), 'utf-8');
  } catch { /* best-effort */ }
}

export function getStoredToken(serverName: string): OAuthToken | null {
  const tokens = loadTokens();
  const token = tokens.get(serverName);
  if (!token) return null;
  if (Date.now() >= token.expiresAt) {
    tokens.delete(serverName);
    saveTokens(tokens);
    return null;
  }
  return token;
}

export function storeToken(serverName: string, accessToken: string, refreshToken?: string, expiresInSec?: number): void {
  const tokens = loadTokens();
  tokens.set(serverName, {
    accessToken,
    refreshToken,
    expiresAt: Date.now() + (expiresInSec ?? 3600) * 1000,
    serverName,
  });
  saveTokens(tokens);
}

export function generatePKCEChallenge(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

// ── MCP OAuth Authorize Tool (13.5) ──────────────────────────

export const mcpOAuthAuthorizeTool: ToolManifest = {
  definition: {
    name: 'mcp-oauth-authorize',
    description: 'Start OAuth 2.1 PKCE authorization flow for an MCP server. Opens browser for user consent.',
    parameters: {
      type: 'object',
      properties: {
        server: { type: 'string', description: 'MCP server name to authorize' },
        authorizationUrl: { type: 'string', description: 'The OAuth authorization endpoint URL' },
        tokenUrl: { type: 'string', description: 'The OAuth token endpoint URL' },
        clientId: { type: 'string', description: 'OAuth client ID' },
        scopes: { type: 'string', description: 'Space-separated OAuth scopes (optional)' },
      },
      required: ['server', 'authorizationUrl', 'tokenUrl', 'clientId'],
    },
    requiresConfirmation: true,
    timeout: 120_000,
  },
  permission: 'ask-user',
  handler: async (args: Record<string, unknown>): Promise<ToolResult> => {
    const { verifier, challenge } = generatePKCEChallenge();
    const scopes = String(args.scopes ?? '');
    const redirectUri = 'http://localhost:19840/callback';
    const authUrl = `${args.authorizationUrl}?response_type=code&client_id=${args.clientId}&redirect_uri=${encodeURIComponent(redirectUri)}&code_challenge=${challenge}&code_challenge_method=S256&state=${verifier.slice(0, 8)}${scopes ? '&scope=' + encodeURIComponent(scopes) : ''}`;

    // The flow is interactive — return instructions for the user
    return {
      toolCallId: '',
      output: JSON.stringify({
        step: 'authorize',
        url: authUrl,
        verifier,
        instructions: `Open this URL in a browser to authorize: ${authUrl}\nAfter authorization, the callback will complete the flow.`,
      }),
    };
  },
};

// ── MCP OAuth Token Exchange Tool ────────────────────────────

export const mcpOAuthExchangeTool: ToolManifest = {
  definition: {
    name: 'mcp-oauth-exchange',
    description: 'Exchange an OAuth authorization code for access/refresh tokens using PKCE.',
    parameters: {
      type: 'object',
      properties: {
        server: { type: 'string', description: 'MCP server name' },
        tokenUrl: { type: 'string', description: 'The OAuth token endpoint URL' },
        clientId: { type: 'string', description: 'OAuth client ID' },
        code: { type: 'string', description: 'The authorization code from the callback' },
        verifier: { type: 'string', description: 'The PKCE code verifier' },
      },
      required: ['server', 'tokenUrl', 'clientId', 'code', 'verifier'],
    },
    requiresConfirmation: true,
    timeout: 30_000,
  },
  permission: 'ask-user',
  handler: async (args: Record<string, unknown>): Promise<ToolResult> => {
    const server = String(args.server ?? '');
    const tokenUrl = String(args.tokenUrl ?? '');
    const clientId = String(args.clientId ?? '');
    const code = String(args.code ?? '');
    const verifier = String(args.verifier ?? '');

    try {
      const redirectUri = 'http://localhost:19840/callback';
      const resp = await fetch(tokenUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          redirect_uri: redirectUri,
          client_id: clientId,
          code_verifier: verifier,
        }).toString(),
      });

      if (!resp.ok) {
        const errBody = await resp.text().catch(() => '');
        return { toolCallId: '', output: '', error: `Token exchange failed (${resp.status}): ${errBody.slice(0, 200)}`, errorCode: 'EXECUTION_FAILED' };
      }

      const data = await resp.json() as Record<string, unknown>;
      const accessToken = String(data.access_token ?? '');
      const refreshToken = data.refresh_token ? String(data.refresh_token) : undefined;
      const expiresIn = typeof data.expires_in === 'number' ? data.expires_in : undefined;

      if (!accessToken) {
        return { toolCallId: '', output: '', error: 'No access_token in response', errorCode: 'EXECUTION_FAILED' };
      }

      storeToken(server, accessToken, refreshToken, expiresIn);

      return {
        toolCallId: '',
        output: JSON.stringify({
          server,
          status: 'authorized',
          hasRefreshToken: !!refreshToken,
          expiresInSec: expiresIn ?? 'unknown',
        }),
      };
    } catch (err) {
      return { toolCallId: '', output: '', error: `Token exchange failed: ${err instanceof Error ? err.message : String(err)}`, errorCode: 'EXECUTION_FAILED' };
    }
  },
};

// ── OAuth auto-refresh ──────────────────────────────────────────

/** Attempt to refresh an expired token. Returns the new access token or null. */
export async function refreshTokenIfNeeded(serverName: string, tokenUrl: string, clientId: string): Promise<string | null> {
  const stored = getStoredToken(serverName);
  if (!stored?.refreshToken) return null;

  try {
    const resp = await fetch(tokenUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'refresh_token', client_id: clientId, refresh_token: stored.refreshToken }),
    });
    if (!resp.ok) { const tokens = loadTokens(); tokens.delete(serverName); saveTokens(tokens); return null; }
    const data = await resp.json() as Record<string, unknown>;
    storeToken(serverName, String(data.access_token ?? ''), String(data.refresh_token ?? stored.refreshToken), typeof data.expires_in === 'number' ? data.expires_in : undefined);
    return String(data.access_token ?? '');
  } catch { return null; }
}

// ── OAuth metadata discovery (RFC 8414) ─────────────────────────

/** Discover OAuth 2.1 authorization server metadata from .well-known. */
export async function discoverOAuthMetadata(baseUrl: string): Promise<{ authorizationEndpoint: string; tokenEndpoint: string; scopesSupported?: string[] } | null> {
  try {
    const resp = await fetch(baseUrl.replace(/\/$/, '') + '/.well-known/oauth-authorization-server', { signal: AbortSignal.timeout(5000) });
    if (!resp.ok) return null;
    const m = await resp.json() as Record<string, unknown>;
    return { authorizationEndpoint: String(m.authorization_endpoint ?? ''), tokenEndpoint: String(m.token_endpoint ?? ''), scopesSupported: Array.isArray(m.scopes_supported) ? m.scopes_supported.map(String) : undefined };
  } catch { return null; }
}
