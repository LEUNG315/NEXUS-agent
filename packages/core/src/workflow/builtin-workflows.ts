import type { WorkflowDefinition } from '@nexus-ai/shared';

export const ANALYZE_PROJECT: WorkflowDefinition = {
  id: 'analyze-project',
  name: 'Analyze Project',
  description:
    'Scan a project directory, analyze its structure, and summarize key findings.',
  steps: [
    {
      id: 'list-files',
      instruction:
        'List and categorize all files in the project at ${projectPath}. Use the file-read tool to explore the directory structure. Group files by type (source code, config, docs, tests, assets) and note the overall layout.',
      expectedOutput:
        'A categorized listing of files with directory structure overview.',
      tools: ['file-read'],
    },
    {
      id: 'analyze-structure',
      instruction:
        'Based on the file listing from the previous step, analyze the project structure. Identify the tech stack, framework, entry points, and architectural patterns. Note any configuration files, build tooling, and testing setup.',
      expectedOutput:
        'Analysis of tech stack, entry points, architecture patterns, build and test setup.',
      dependsOn: ['list-files'],
    },
    {
      id: 'summarize-findings',
      instruction:
        'Summarize the project analysis. Provide: (1) a one-paragraph overview of what the project does, (2) the primary tech stack, (3) key architectural decisions visible in the structure, (4) notable patterns or anti-patterns, and (5) suggested next steps for understanding the codebase.',
      expectedOutput:
        'Structured summary covering overview, tech stack, architecture, patterns, and next steps.',
      dependsOn: ['analyze-structure'],
    },
  ],
};

export const RESEARCH_TOPIC: WorkflowDefinition = {
  id: 'research-topic',
  name: 'Research Topic',
  description:
    'Research a topic by fetching web sources, analyzing the information, and producing a cited summary.',
  steps: [
    {
      id: 'web-search',
      instruction:
        'Search the web for information about "${topic}". Use the web-fetch tool to retrieve relevant pages. Focus on authoritative sources, recent publications, and diverse perspectives. Gather at least 3 distinct sources.',
      expectedOutput:
        'Collected web sources with URLs and key excerpts for the topic.',
      tools: ['web-fetch'],
    },
    {
      id: 'analyze-sources',
      instruction:
        'Analyze the collected sources from the search step. Cross-reference claims across sources, identify consensus views vs. minority opinions, note any conflicting information, and assess source reliability. Highlight the most credible findings.',
      expectedOutput:
        'Critical analysis of sources with cross-referencing, credibility assessment, and identification of consensus vs. conflicting claims.',
      dependsOn: ['web-search'],
    },
    {
      id: 'summarize-citations',
      instruction:
        'Produce a cited research summary. Include: (1) a concise overview of the topic based on findings, (2) key facts and insights with source attribution, (3) areas of consensus and contention, (4) gaps in the available information, and (5) a formatted list of citations with URLs.',
      expectedOutput:
        'Cited research summary with overview, attributed facts, consensus/contention analysis, identified gaps, and formatted citation list.',
      dependsOn: ['analyze-sources'],
    },
  ],
};

export const BUILTIN_WORKFLOWS: WorkflowDefinition[] = [
  ANALYZE_PROJECT,
  RESEARCH_TOPIC,
];
