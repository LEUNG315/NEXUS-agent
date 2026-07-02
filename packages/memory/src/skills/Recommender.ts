import type { SkillDefinition, SkillCategory } from '@nexus-ai/shared';

export class Recommender {
  private usageCounts: Map<string, number> = new Map();
  private lastUsedAt: Map<string, string> = new Map();

  /**
   * Record that a skill was used.
   */
  recordUsage(skillId: string): void {
    this.usageCounts.set(skillId, (this.usageCounts.get(skillId) ?? 0) + 1);
    this.lastUsedAt.set(skillId, new Date().toISOString());
  }

  /**
   * Recommend the most relevant skill based on user input.
   * Uses keyword matching + usage frequency for ranking.
   */
  recommend(
    input: string,
    skills: SkillDefinition[],
  ): SkillDefinition | undefined {
    const lower = input.toLowerCase();
    const scored: Array<{ skill: SkillDefinition; score: number }> = [];

    for (const skill of skills) {
      let score = 0;

      // Keyword matching via tags
      for (const tag of skill.tags) {
        if (lower.includes(tag)) score += 10;
      }

      // Name matching
      for (const word of skill.name.toLowerCase().split(/\s+/)) {
        if (lower.includes(word)) score += 15;
      }

      // Description matching
      for (const word of skill.description.toLowerCase().split(/\s+/)) {
        if (word.length > 3 && lower.includes(word)) score += 5;
      }

      // Usage boost
      const usage = this.usageCounts.get(skill.id) ?? 0;
      score += Math.min(usage, 20); // Cap usage boost at 20

      // Recent use bonus
      const lastUsed = this.lastUsedAt.get(skill.id);
      if (lastUsed) {
        const hoursSince = (Date.now() - new Date(lastUsed).getTime()) / 3600000;
        if (hoursSince < 1) score += 30;
        else if (hoursSince < 24) score += 15;
        else if (hoursSince < 168) score += 5; // within a week
      }

      if (score > 0) {
        scored.push({ skill, score });
      }
    }

    scored.sort((a, b) => b.score - a.score);
    return scored[0]?.skill;
  }

  /**
   * Get the most frequently used skills.
   */
  getTopSkills(skills: SkillDefinition[], topN = 5): SkillDefinition[] {
    const ranked = skills
      .map((s) => ({
        skill: s,
        usage: this.usageCounts.get(s.id) ?? 0,
      }))
      .sort((a, b) => b.usage - a.usage)
      .slice(0, topN);

    return ranked.filter((r) => r.usage > 0).map((r) => r.skill);
  }
}
