import type { SkillDefinition, SkillCategory, PromptTemplate } from '@nexus-ai/shared';
import { PromptLibrary } from './PromptLibrary.js';
import { readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';

export class SkillEngine {
  private library: PromptLibrary;

  constructor() {
    this.library = new PromptLibrary();
  }

  listSkills(): SkillDefinition[] {
    return this.library.getSkills();
  }

  getSkill(id: string): SkillDefinition | undefined {
    return this.library.getSkill(id);
  }

  getByCategory(category: SkillCategory): SkillDefinition[] {
    return this.library.getByCategory(category);
  }

  addSkill(skill: SkillDefinition): void {
    this.library.addSkill(skill);
  }

  removeSkill(id: string): void {
    this.library.removeSkill(id);
  }

  async loadCustomSkills(): Promise<void> {
    const skillsDir = resolve(process.cwd(), '.nexus', 'skills');

    try {
      const entries = await readdir(skillsDir);
      const jsonFiles = entries.filter((e) => e.endsWith('.json'));

      for (const file of jsonFiles) {
        try {
          const content = await readFile(resolve(skillsDir, file), 'utf-8');
          const data = JSON.parse(content);

          // Validate the custom skill JSON structure
          if (data.id && data.name && data.description && data.promptTemplate) {
            const skill: SkillDefinition = {
              id: data.id as string,
              name: data.name as string,
              description: data.description as string,
              category: (data.category as SkillCategory) ?? 'custom',
              promptTemplate: data.promptTemplate as string,
              variables: Array.isArray(data.variables) ? data.variables : [],
              tags: Array.isArray(data.tags) ? data.tags : [],
              createdAt: (data.createdAt as string) ?? new Date().toISOString(),
              updatedAt: (data.updatedAt as string) ?? new Date().toISOString(),
            };

            // Don't add duplicates
            if (!this.library.getSkill(skill.id)) {
              this.library.addSkill(skill);
            }
          }
        } catch {
          // Skip invalid JSON files
        }
      }
    } catch {
      // Directory doesn't exist or can't be read, that's fine
    }
  }

  recommendSkill(input: string): SkillDefinition | undefined {
    const lower = input.toLowerCase();

    // Simple keyword-based recommendation
    if (lower.includes('review') || lower.includes('code') || lower.includes('bug')) {
      return this.getSkill('skill-code-review');
    }
    if (lower.includes('explain') || lower.includes('what is') || lower.includes('how does')) {
      return this.getSkill('skill-explain-concept');
    }
    if (lower.includes('summarize') || lower.includes('tldr') || lower.includes('summary')) {
      return this.getSkill('skill-summarize');
    }
    if (lower.includes('translate') || lower.includes('中文') || lower.includes('英文')) {
      return this.getSkill('skill-translate');
    }
    if (lower.includes('write') || lower.includes('improve') || lower.includes('edit')) {
      return this.getSkill('skill-writing-assistant');
    }

    return undefined;
  }

  autoDetect(message: string): SkillDefinition | undefined {
    const lower = message.toLowerCase();
    const skills = this.library.getSkills();

    // Score each skill based on matching tags and trigger words
    let bestMatch: SkillDefinition | undefined;
    let bestScore = 0;

    for (const skill of skills) {
      let score = 0;

      // Check tags
      for (const tag of skill.tags) {
        if (lower.includes(tag.toLowerCase())) {
          score += 3;
        }
      }

      // Check name words
      const nameWords = skill.name.toLowerCase().split(/\s+/);
      for (const word of nameWords) {
        if (word.length > 2 && lower.includes(word)) {
          score += 5;
        }
      }

      // Check description words
      const descWords = skill.description.toLowerCase().split(/\s+/);
      for (const word of descWords) {
        if (word.length > 3 && lower.includes(word)) {
          score += 2;
        }
      }

      if (score > bestScore) {
        bestScore = score;
        bestMatch = skill;
      }
    }

    // Require a minimum score threshold to avoid false matches
    return bestScore >= 5 ? bestMatch : undefined;
  }

  renderPrompt(skillId: string, variables: Record<string, string> = {}): PromptTemplate | null {
    const skill = this.library.getSkill(skillId);
    if (!skill) return null;

    // Fill in variables
    let template = skill.promptTemplate;
    for (const v of skill.variables) {
      const value = variables[v.name] ?? v.defaultValue ?? `{{${v.name}}}`;
      template = template.replace(new RegExp(`\\{\\{${v.name}\\}\\}`, 'g'), value);
    }

    return { template, variables };
  }
}

export { PromptLibrary };
export { SkillGenerator } from './SkillGenerator.js';
export { Recommender } from './Recommender.js';
