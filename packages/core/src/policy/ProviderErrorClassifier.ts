// ProviderErrorClassifier — classify provider errors for intelligent retry/routing.
// Categories: AUTH (don't retry), BILLING (notify user), RATE (back off),
// SERVER (retry with fallback), NETWORK (retry), CONTEXT_OVERFLOW (reduce then retry).

export type ErrorCategory = 'AUTH' | 'BILLING' | 'RATE' | 'SERVER' | 'NETWORK' | 'CONTEXT_OVERFLOW' | 'UNKNOWN';

export interface ClassifiedError {
  category: ErrorCategory;
  retry: boolean;
  retryDelayMs: number | null;
  switchProvider: boolean;
  message: string;
}

export function classifyError(err: Error | string, statusCode?: number): ClassifiedError {
  const msg = typeof err === 'string' ? err : err.message;
  const code = statusCode ?? extractStatusCode(msg);

  // Auth errors — never retry
  if (code === 401 || code === 403 || /unauthorized|invalid.api.key|authentication|not.authorized|forbidden/i.test(msg)) {
    return { category: 'AUTH', retry: false, retryDelayMs: null, switchProvider: false, message: 'Authentication failed. Check API key.' };
  }

  // Billing errors — notify user
  if (code === 402 || /insufficient.quota|billing|payment.required|quota.exceeded|balance|credits/i.test(msg)) {
    return { category: 'BILLING', retry: false, retryDelayMs: null, switchProvider: true, message: 'Billing/quota issue. Try another provider or check account.' };
  }

  // Rate limit — back off
  if (code === 429 || /rate.limit|too.many.requests|throttl/i.test(msg)) {
    const delay = parseRetryAfter(msg) ?? 30_000;
    return { category: 'RATE', retry: true, retryDelayMs: delay, switchProvider: true, message: `Rate limited. Retry after ${delay}ms.` };
  }

  // Server errors — retry with fallback
  if (code && code >= 500 || /internal.server.error|service.unavailable|bad.gateway|overloaded/i.test(msg)) {
    return { category: 'SERVER', retry: true, retryDelayMs: 2000, switchProvider: true, message: 'Server error. Trying fallback.' };
  }

  // Context overflow — reduce and retry
  if (/context.length|prompt.too.long|maximum.context|token.limit|context_length_exceeded/i.test(msg)) {
    return { category: 'CONTEXT_OVERFLOW', retry: true, retryDelayMs: 1000, switchProvider: false, message: 'Context too large. Reducing and retrying.' };
  }

  // Network errors — retry
  if (/network|timeout|abort|econnrefused|econnreset|enotfound|etimedout/i.test(msg)) {
    return { category: 'NETWORK', retry: true, retryDelayMs: 1000, switchProvider: false, message: 'Network error. Retrying.' };
  }

  return { category: 'UNKNOWN', retry: false, retryDelayMs: null, switchProvider: false, message: msg.slice(0, 200) };
}

function extractStatusCode(msg: string): number | undefined {
  const m = msg.match(/\b(4\d{2}|5\d{2})\b/);
  return m ? parseInt(m[1], 10) : undefined;
}

function parseRetryAfter(msg: string): number | null {
  const m = msg.match(/retry.after[:\s]+(\d+)/i);
  if (m) return parseInt(m[1], 10) * 1000;
  const dateM = msg.match(/Retry-After:\s*(\w{3},\s*\d{1,2}\s+\w{3}\s+\d{4})/i);
  if (dateM) {
    const parsed = Date.parse(dateM[1]);
    if (!isNaN(parsed)) return Math.max(0, parsed - Date.now());
  }
  return null;
}
