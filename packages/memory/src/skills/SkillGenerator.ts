import type { SkillDefinition, SkillCategory } from '@nexus-ai/shared';

export interface PromptPattern {
  prefix: string;
  frequency: number;
  category: SkillCategory;
}

export class SkillGenerator {
  private patterns: Map<string, PromptPattern> = new Map();

  /**
   * Analyze conversation messages to detect recurring prompt patterns.
   * Returns any patterns that appear frequently enough to suggest as skills.
   */
  analyzeConversation(
    messages: Array<{ role: string; content: string }>,
  ): PromptPattern[] {
    const userMessages = messages
      .filter((m) => m.role === 'user')
      .map((m) => m.content);

    // Detect common instruction patterns
    for (const msg of userMessages) {
      const prefix = this.extractPrefix(msg);
      if (!prefix) continue;

      const existing = this.patterns.get(prefix);
      if (existing) {
        existing.frequency++;
      } else {
        this.patterns.set(prefix, {
          prefix,
          frequency: 1,
          category: this.inferCategory(msg),
        });
      }
    }

    // Return patterns seen at least 3 times
    return Array.from(this.patterns.values()).filter((p) => p.frequency >= 3);
  }

  /**
   * Convert a detected pattern into a skill suggestion.
   */
  suggestSkill(pattern: PromptPattern): SkillDefinition {
    const now = new Date().toISOString();
    return {
      id: `skill-generated-${this.slugify(pattern.prefix)}`,
      name: this.generateName(pattern),
      description: `Auto-generated from ${pattern.frequency} similar prompts`,
      category: pattern.category,
      promptTemplate: `You are a specialized assistant for the following task:\n\n${pattern.prefix}\n\nFollow these guidelines:\n- Be thorough and accurate\n- Ask clarifying questions when needed\n- Provide actionable output`,
      variables: [],
      tags: ['auto-generated', pattern.category],
      createdAt: now,
      updatedAt: now,
    };
  }

  private extractPrefix(message: string): string | null {
    // Extract first sentence or instruction pattern
    const trimmed = message.trim();
    if (trimmed.length < 30) return null;

    // Look for common instruction patterns
    const instructionPatterns = [
      /^(explain|describe|summarize|analyze|review|translate|write|generate|create|build|fix|debug|optimize|refactor|convert|compare|find|check)\s.+?(?=[.!?\n]|$)/im,
    ];

    for (const pattern of instructionPatterns) {
      const match = trimmed.match(pattern);
      if (match) return match[0].trim();
    }

    // Fallback: first 80 chars of the message
    return trimmed.slice(0, 80).trim();
  }

  private inferCategory(message: string): SkillCategory {
    const lower = message.toLowerCase();
    if (/code|function|bug|refactor|test|api|class|interface|debug|compile/.test(lower))
      return 'coding';
    if (/write|essay|blog|article|email|draft|edit|proofread/.test(lower))
      return 'writing';
    if (/analyze|explain|what is|how does|compare|why/.test(lower))
      return 'analysis';
    if (/translate|中文|英文|日语|法语|spanish|french|german/.test(lower))
      return 'translation';
    if (/summarize|tldr|summary|condense|brief/.test(lower))
      return 'summarization';
    return 'custom';
  }

  private generateName(pattern: PromptPattern): string {
    const words = pattern.prefix.split(/\s+/).slice(0, 5);
    return words
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
      .join(' ');
  }

  private slugify(text: string): string {
    return text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 40);
  }
}
