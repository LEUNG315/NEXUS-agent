// HITLGateway — Human-In-The-Loop approval for sensitive operations
// Intercepts dangerous commands and requires human approval before execution.
// Configurable allowlist for trusted operations and patterns.

export interface HITLApprovalRequest {
  id: string;
  type: 'command' | 'file-delete' | 'network-access' | 'permission-change' | 'system-modify';
  description: string;
  severity: 'low' | 'medium' | 'high' | 'critical';
  /** The raw command or operation being requested. */
  payload: string;
  /** Context about why this operation is being attempted. */
  context?: string;
  createdAt: number;
}

export interface HITLApprovalResult {
  approved: boolean;
  reason?: string;
  /** If approved with modifications, the sanitized payload. */
  modifiedPayload?: string;
}

export type ApprovalHandler = (request: HITLApprovalRequest) => Promise<HITLApprovalResult> | HITLApprovalResult;

const DANGEROUS_COMMAND_PATTERNS: Array<{ pattern: RegExp; severity: HITLApprovalRequest['severity']; type: HITLApprovalRequest['type']; description: string }> = [
  { pattern: /\brm\s+(-rf?\s+|--recursive)/, severity: 'critical', type: 'command', description: 'Recursive file deletion' },
  { pattern: /\bchmod\s+777\b/, severity: 'high', type: 'permission-change', description: 'World-writable permissions (chmod 777)' },
  { pattern: /\bchmod\s+(\+x|-R)\b/, severity: 'medium', type: 'permission-change', description: 'Executable permission change' },
  { pattern: /\bchown\s+.*root\b/, severity: 'high', type: 'permission-change', description: 'Changing ownership to root' },
  { pattern: /\|?\s*(bash|sh|zsh)\b/, severity: 'high', type: 'command', description: 'Shell pipe/launch' },
  { pattern: /\bcurl\s+.*\|\s*(bash|sh)\b/, severity: 'critical', type: 'command', description: 'curl pipe to shell (remote code execution)' },
  { pattern: /\bwget\s+.*\|\s*(bash|sh)\b/, severity: 'critical', type: 'command', description: 'wget pipe to shell (remote code execution)' },
  { pattern: /\bmkfs\b/, severity: 'critical', type: 'system-modify', description: 'Filesystem formatting' },
  { pattern: /\bdd\s+if=/, severity: 'critical', type: 'system-modify', description: 'Raw disk write (dd)' },
  { pattern: /\bdocker\s+(rm|stop|kill)\b/, severity: 'high', type: 'system-modify', description: 'Docker container management' },
  { pattern: /\bgit\s+push\s+(-f|--force)\b/, severity: 'high', type: 'command', description: 'Force push to remote' },
  { pattern: /\biptables\b/, severity: 'critical', type: 'system-modify', description: 'Firewall modification (iptables)' },
  { pattern: /\bsystemctl\s+(stop|disable|mask)\b/, severity: 'high', type: 'system-modify', description: 'System service control' },
  { pattern: /\bkill\s+-9\b/, severity: 'medium', type: 'command', description: 'Force kill process (SIGKILL)' },
  { pattern: /\bnpm\s+(unpublish|deprecate)\b/, severity: 'high', type: 'command', description: 'NPM package management' },
  { pattern: /\bgit\s+reset\s+--hard\b/, severity: 'medium', type: 'command', description: 'Git hard reset (destroys uncommitted work)' },
];

export class HITLGateway {
  private approvalHandler: ApprovalHandler | null = null;
  private autoApprovePatterns: Set<string> = new Set();
  private pendingRequests: Map<string, HITLApprovalRequest> = new Map();

  /** Set a custom approval handler (e.g., TUI prompt or automated policy engine). */
  setApprovalHandler(handler: ApprovalHandler): void {
    this.approvalHandler = handler;
  }

  /** Register a command pattern to auto-approve (e.g., common safe operations). */
  addAutoApprove(pattern: string): void {
    this.autoApprovePatterns.add(pattern);
  }

  /** Check a command for dangerous patterns and request approval if needed. */
  async checkCommand(command: string, context?: string): Promise<HITLApprovalResult> {
    // Check auto-approve patterns first
    for (const pattern of this.autoApprovePatterns) {
      if (command.includes(pattern)) {
        return { approved: true, reason: `Auto-approved: matches allowlist pattern "${pattern}"` };
      }
    }

    // Check against dangerous patterns
    for (const rule of DANGEROUS_COMMAND_PATTERNS) {
      if (rule.pattern.test(command)) {
        const request: HITLApprovalRequest = {
          id: `hitl-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          type: rule.type,
          description: rule.description,
          severity: rule.severity,
          payload: command,
          context,
          createdAt: Date.now(),
        };

        this.pendingRequests.set(request.id, request);

        if (this.approvalHandler) {
          const result = await Promise.resolve(this.approvalHandler(request));
          this.pendingRequests.delete(request.id);
          return result;
        }

        // No handler configured → auto-deny
        this.pendingRequests.delete(request.id);
        return {
          approved: false,
          reason: `No HITL approval handler configured. Command blocked: ${rule.description}`,
        };
      }
    }

    // No dangerous patterns matched → auto-approve
    return { approved: true, reason: 'No dangerous patterns detected' };
  }

  /** Check if a file operation should require approval. */
  async checkFileOp(op: 'delete' | 'overwrite', filePath: string, context?: string): Promise<HITLApprovalResult> {
    const dangerousPaths = [
      /\.env$/,
      /\.git\/config$/,
      /package-lock\.json$/,
      /pnpm-lock\.yaml$/,
      /\.claude\/settings\.json$/,
      /\/etc\//,
      /\/root\//,
      /\/var\//,
    ];

    for (const pattern of dangerousPaths) {
      if (pattern.test(filePath)) {
        const request: HITLApprovalRequest = {
          id: `hitl-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          type: 'file-delete',
          description: `${op} on sensitive file: ${filePath}`,
          severity: op === 'delete' ? 'high' : 'medium',
          payload: filePath,
          context,
          createdAt: Date.now(),
        };

        if (this.approvalHandler) {
          return this.approvalHandler(request);
        }

        return { approved: false, reason: `No HITL handler configured. Operation blocked: ${op} ${filePath}` };
      }
    }

    return { approved: true, reason: `Safe file operation: ${op} ${filePath}` };
  }

  /** Get all pending approval requests. */
  getPending(): HITLApprovalRequest[] {
    return Array.from(this.pendingRequests.values());
  }

  /** Clear all pending requests. */
  clearPending(): void {
    this.pendingRequests.clear();
  }
}
