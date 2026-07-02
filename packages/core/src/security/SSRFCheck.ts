// SSRFCheck — prevent Server-Side Request Forgery in WebFetch
// Ported from open-claude-code permissions/ssrf-check.mjs
import { URL } from 'node:url';

const PRIVATE_RANGES = [
  /^127\./, /^10\./, /^172\.(1[6-9]|2\d|3[01])\./, /^192\.168\./,
  /^0\.0\.0\.0$/, /^localhost$/i, /^\[::1\]$/, /^\[fe80:/i, /^\[fc00:/i, /^\[fd00:/i,
  /^169\.254\./, // link-local (AWS IMDS, cloud metadata)
];

const METADATA_HOSTNAMES = [
  /^metadata\.google\.internal$/,
  /^169\.254\.169\.254$/,
];

const BLOCKED_PROTOCOLS = new Set(['file:', 'gopher:', 'ftp:', 'data:', 'javascript:', 'vbscript:']);

export function checkSSRF(urlStr: string): { safe: boolean; reason?: string } {
  let parsed: URL;
  try {
    parsed = new URL(urlStr);
  } catch {
    return { safe: false, reason: `Invalid URL: ${urlStr}` };
  }

  // Block dangerous protocols
  if (BLOCKED_PROTOCOLS.has(parsed.protocol)) {
    return { safe: false, reason: `Blocked protocol: ${parsed.protocol}` };
  }

  // Only allow HTTP/HTTPS
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { safe: false, reason: `Only http/https allowed, got: ${parsed.protocol}` };
  }

  const hostname = parsed.hostname;

  // Check private IP ranges
  for (const range of PRIVATE_RANGES) {
    if (range.test(hostname)) {
      return { safe: false, reason: `URL resolves to private/internal IP: ${hostname}` };
    }
  }

  // Check cloud metadata endpoints (GCP, Azure, AWS)
  for (const pattern of METADATA_HOSTNAMES) {
    if (pattern.test(hostname)) {
      return { safe: false, reason: `URL targets cloud metadata endpoint: ${hostname}` };
    }
  }

  // Check for DNS rebinding indicators (very long hostnames, multiple dots)
  if (hostname.length > 255) {
    return { safe: false, reason: 'Hostname exceeds 255 characters' };
  }

  // Block IP-literal hosts that look like hex/octal encoding
  if (/^0x[0-9a-f]+$/i.test(hostname)) {
    return { safe: false, reason: `Suspicious hex IP literal: ${hostname}` };
  }

  return { safe: true };
}
