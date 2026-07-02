/**
 * Patterns and their corresponding placeholder prefixes used for PII redaction.
 * Each entry: [regex, placeholder_prefix]
 */
const REDACTION_PATTERNS: Array<[RegExp, string]> = [
  // Email
  [/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, 'EMAIL'],
  // Phone
  [/\b(\+?\d{1,3}[-.]?)?\(?\d{3}\)?[-.]?\d{3}[-.]?\d{4}\b/g, 'PHONE'],
  // Credit Card
  [/\b\d{4}[- ]?\d{4}[- ]?\d{4}[- ]?\d{4}\b/g, 'CC'],
  // SSN
  [/\b\d{3}-\d{2}-\d{4}\b/g, 'SSN'],
  // API Keys / Tokens (must come before generic long-string to avoid false overlap)
  [/\b(sk-[a-zA-Z0-9]{32,}|sk-ant-[a-zA-Z0-9_-]{32,})\b/g, 'SECRET'],
  // JWT Tokens
  [/\beyJ[a-zA-Z0-9_-]+\.eyJ[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+\b/g, 'JWT'],
  // IP Addresses
  [/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/g, 'IP'],
  // Generic long hex/base62 tokens (catch-all for API keys)
  [/\b[a-zA-Z0-9_-]{32,}\b/g, 'SECRET'],
];

/**
 * PIIRedactor detects and replaces personally identifiable information (PII)
 * and secrets in text before it is sent to an LLM, and can restore the
 * original values in LLM responses.
 */
export class PIIRedactor {
  /**
   * Redact PII from text. Returns the sanitized text and a mapping
   * from placeholder strings back to original values.
   */
  redact(text: string): { sanitized: string; mapping: Map<string, string> } {
    const mapping = new Map<string, string>();
    const counters = new Map<string, number>();

    let sanitized = text;

    for (const [pattern, prefix] of REDACTION_PATTERNS) {
      sanitized = sanitized.replace(pattern, (match) => {
        // Check if this exact match was already mapped
        for (const [placeholder, original] of mapping) {
          if (original === match) {
            return placeholder;
          }
        }

        const count = (counters.get(prefix) ?? 0) + 1;
        counters.set(prefix, count);
        const placeholder = `[${prefix}_${count}]`;
        mapping.set(placeholder, match);
        return placeholder;
      });
    }

    return { sanitized, mapping };
  }

  /**
   * Restore original PII values in text using a previously created mapping.
   */
  restore(text: string, mapping: Map<string, string>): string {
    let restored = text;
    for (const [placeholder, original] of mapping) {
      // Use split+join for literal string replacement (no regex escaping needed)
      restored = restored.split(placeholder).join(original);
    }
    return restored;
  }

  /**
   * Check whether the given text contains any PII or secrets.
   */
  hasPII(text: string): boolean {
    for (const [pattern] of REDACTION_PATTERNS) {
      if (pattern.test(text)) {
        return true;
      }
    }
    return false;
  }
}
