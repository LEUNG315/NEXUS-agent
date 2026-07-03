// ExpertPanel — multi-perspective peer review with voting and arbitration
// Phase 10.5: Spawns 3+ heterogeneous agents to review the same problem from
// different angles, then synthesizes via majority vote or lead agent arbitration.

import type { AgentConfig, AgentResult, AgentEvent, ProviderConnection, ActiveProvider } from '@nexus-ai/shared';
import type { AgentManager } from './AgentManager.js';
import type { HarnessEngine } from '../engine/HarnessEngine.js';

export type ExpertRole = 'algorithm-theory' | 'code-engineering' | 'boundary-safety';

export interface PanelMember {
  role: ExpertRole;
  agentType: string;
  prompt: string;
}

export interface PanelVote {
  member: ExpertRole;
  verdict: 'approve' | 'reject' | 'needs-changes';
  confidence: number;
  reasoning: string;
  /** Specific issues found (if any). */
  issues: string[];
}

export interface PanelResult {
  /** Final verdict after voting + arbitration. */
  verdict: 'approve' | 'reject' | 'needs-changes';
  /** Individual votes from each panel member. */
  votes: PanelVote[];
  /** Synthesized summary of all perspectives. */
  synthesis: string;
  /** Agreement level among panel members (0–1). */
  agreement: number;
  /** How the final verdict was reached. */
  method: 'unanimous' | 'majority' | 'arbitration';
  /** Consensus recommendation. */
  recommendation: string;
}

const ROLE_CONFIGS: Record<ExpertRole, { agentType: string; perspective: string }> = {
  'algorithm-theory': {
    agentType: 'scientist',
    perspective: 'Evaluate the algorithmic and theoretical correctness. Check assumptions, mathematical soundness, edge cases, and theoretical guarantees.',
  },
  'code-engineering': {
    agentType: 'code-reviewer',
    perspective: 'Evaluate the code quality, maintainability, performance, and adherence to existing patterns. Check for bugs, error handling, and testability.',
  },
  'boundary-safety': {
    agentType: 'security-reviewer',
    perspective: 'Evaluate security, boundary conditions, failure modes, and safety. Check for injection vectors, unsafe operations, data validation, and system boundaries.',
  },
};

export class ExpertPanel {
  constructor(
    private agentManager: AgentManager,
    private harnessEngine: HarnessEngine,
    private connections: ProviderConnection[],
    private getApiKey: (credId: string) => string,
    private activeProvider: ActiveProvider,
  ) {}

  /** Convenience method: review with 3 default experts (theory, engineering, safety). */
  async review(
    topic: string,
    context?: string,
  ): Promise<PanelResult> {
    const members: PanelMember[] = [
      {
        role: 'algorithm-theory',
        agentType: 'scientist',
        prompt: `Review the following for theoretical correctness, algorithmic soundness, and mathematical rigor.\n\nTopic: ${topic}${context ? `\n\nContext: ${context}` : ''}`,
      },
      {
        role: 'code-engineering',
        agentType: 'code-reviewer',
        prompt: `Review the following for code quality, performance, maintainability, and adherence to best practices.\n\nTopic: ${topic}${context ? `\n\nContext: ${context}` : ''}`,
      },
      {
        role: 'boundary-safety',
        agentType: 'security-reviewer',
        prompt: `Review the following for security issues, boundary violations, unsafe operations, and failure modes.\n\nTopic: ${topic}${context ? `\n\nContext: ${context}` : ''}`,
      },
    ];

    return this.convene(members);
  }

  /** Convene a panel with custom members. Each member gets their perspective-prefixed prompt. */
  async convene(members: PanelMember[]): Promise<PanelResult> {
    // Spawn all panel members in parallel
    const spawns = members.map(member => this.spawnMember(member));
    const agentOutputs = await Promise.all(spawns);

    // Parse votes from each agent output
    const votes: PanelVote[] = [];
    for (let i = 0; i < members.length; i++) {
      const output = agentOutputs[i];
      const member = members[i];
      votes.push(this.parseVote(member.role, output));
    }

    return this.synthesize(votes);
  }

  /** Convene a panel that must reach consensus (unanimous approve or arbitration).
   *  If votes disagree, spawns a tiebreaker arbitrator. */
  async conveneWithConsensus(
    members: PanelMember[],
    opts?: { maxRounds?: number },
  ): Promise<PanelResult> {
    const maxRounds = opts?.maxRounds ?? 2;

    // Round 1: initial votes
    const result = await this.convene(members);

    if (result.verdict !== 'needs-changes' && result.method !== 'arbitration') {
      return result; // unanimous or clear majority
    }

    // Round 2: arbitrator reviews the split
    const arbitratorPrompt = `You are an expert arbitrator. A panel of experts reviewed a proposal and disagreed.

Panel votes:
${result.votes.map(v => `[${v.member}] ${v.verdict.toUpperCase()} (${Math.round(v.confidence * 100)}%): ${v.reasoning.slice(0, 300)}`).join('\n')}

Make a final decision: APPROVE, REJECT, or NEEDS-CHANGES. Explain your reasoning.
` + (maxRounds > 2 ? '\nBe definitive — this is the final round.' : '');

    const arbiterConfig: AgentConfig = {
      type: 'architect',
      prompt: arbitratorPrompt,
    };

    const arbiterOutput = await this.spawnSingle(arbiterConfig);
    const arbiterVote = this.parseVote('algorithm-theory', arbiterOutput);
    arbiterVote.member = 'algorithm-theory' as ExpertRole; // arbitrator speaks as algorithm-theory role for tiebreaking

    const allVotes = [...result.votes, arbiterVote];
    return this.synthesize(allVotes);
  }

  private async spawnMember(member: PanelMember): Promise<string> {
    const config: AgentConfig = {
      type: member.agentType as AgentConfig['type'],
      prompt: `${ROLE_CONFIGS[member.role]?.perspective ?? ''}\n\n${member.prompt}\n\nProvide your verdict as: VERDICT: [APPROVE|REJECT|NEEDS-CHANGES]\nCONFIDENCE: [0-100]\nREASONING: [your analysis]\nISSUES: [list specific issues, one per line]`,
    };

    return this.spawnSingle(config);
  }

  private async spawnSingle(config: AgentConfig): Promise<string> {
    let output = '';
    try {
      for await (const event of this.agentManager.spawn(
        config,
        this.connections,
        this.getApiKey,
        this.activeProvider,
        this.harnessEngine,
      )) {
        if (event.type === 'agent-delta') {
          output += event.content;
        }
      }
    } catch {
      // Return whatever output we got
    }
    return output;
  }

  /** Parse an agent's output into a structured vote. */
  private parseVote(role: ExpertRole, output: string): PanelVote {
    const verdictMatch = output.match(/VERDICT:\s*(APPROVE|REJECT|NEEDS[-\s]?CHANGES)/i);
    const confidenceMatch = output.match(/CONFIDENCE:\s*(\d+)/i);
    const reasoningMatch = output.match(/REASONING:\s*([\s\S]*?)(?=ISSUES:|$)/i);
    const issuesBlock = output.match(/ISSUES:\s*([\s\S]*)/i);

    let verdict: PanelVote['verdict'] = 'needs-changes';
    if (verdictMatch) {
      const v = verdictMatch[1].toLowerCase().replace(/[\s-]/g, '');
      if (v === 'approve') verdict = 'approve';
      else if (v === 'reject') verdict = 'reject';
    }

    const issues: string[] = [];
    if (issuesBlock) {
      const lines = issuesBlock[1].split('\n').map(l => l.replace(/^[-*]\s*/, '').trim()).filter(Boolean);
      issues.push(...lines);
    }

    return {
      member: role,
      verdict,
      confidence: confidenceMatch ? Math.min(parseInt(confidenceMatch[1], 10) / 100, 1) : 0.5,
      reasoning: reasoningMatch ? reasoningMatch[1].trim() : output.slice(0, 500),
      issues: issues.slice(0, 10),
    };
  }

  /** Synthesize votes into a final verdict. */
  private synthesize(votes: PanelVote[]): PanelResult {
    const approveCount = votes.filter(v => v.verdict === 'approve').length;
    const rejectCount = votes.filter(v => v.verdict === 'reject').length;
    const changesCount = votes.filter(v => v.verdict === 'needs-changes').length;
    const total = votes.length;

    let verdict: PanelResult['verdict'];
    let method: PanelResult['method'];

    if (approveCount === total) {
      verdict = 'approve';
      method = 'unanimous';
    } else if (rejectCount === total) {
      verdict = 'reject';
      method = 'unanimous';
    } else if (approveCount > total / 2) {
      verdict = 'approve';
      method = 'majority';
    } else if (rejectCount > total / 2) {
      verdict = 'reject';
      method = 'majority';
    } else {
      verdict = 'needs-changes';
      method = 'arbitration';
    }

    // Agreement: what fraction agree with the majority verdict
    const agreeWithVerdict = votes.filter(v => v.verdict === verdict).length;
    const agreement = total > 0 ? agreeWithVerdict / total : 0;

    // Collect all issues
    const allIssues = votes.flatMap(v => v.issues);

    // Build synthesis
    const perspectives = votes.map(v =>
      `**[${v.member}]** (${v.verdict.toUpperCase()}, ${Math.round(v.confidence * 100)}%): ${v.reasoning.slice(0, 200)}`
    ).join('\n\n');

    const allIssuesText = allIssues.length > 0
      ? `\n\nIssues identified:\n${allIssues.map(i => `- ${i}`).join('\n')}`
      : '';

    const synthesis = `## Expert Panel Review\n\nVerdict: **${verdict.toUpperCase()}** (${method})\nAgreement: ${Math.round(agreement * 100)}%\n\n${perspectives}${allIssuesText}`;

    const recommendation = verdict === 'approve'
      ? 'Panel approves. Proceed with implementation, addressing noted warnings.'
      : verdict === 'reject'
        ? 'Panel rejects. Address critical issues before resubmitting.'
        : 'Panel requires changes. Revise the proposal addressing the issues listed above and resubmit.';

    return { verdict, votes, synthesis, agreement, method, recommendation };
  }
}
