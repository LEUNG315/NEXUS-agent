export interface SkillDefinition {
  id: string;
  name: string;
  description: string;
  category: SkillCategory;
  promptTemplate: string;
  variables: SkillVariable[];
  tags: string[];
  createdAt: string;
  updatedAt: string;
}

export interface PromptTemplate {
  template: string;
  variables: Record<string, string>;
}

export type SkillCategory = 'writing' | 'coding' | 'analysis' | 'translation' | 'summarization' | 'custom';

export interface SkillVariable {
  name: string;
  description: string;
  required: boolean;
  defaultValue?: string;
}

export interface SkillManifest {
  skill: SkillDefinition;
  usageCount: number;
  lastUsedAt?: string;
}
