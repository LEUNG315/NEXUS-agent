import type { SkillDefinition, SkillCategory } from '@nexus-ai/shared';

export class PromptLibrary {
  private skills: SkillDefinition[] = [];

  constructor() {
    this.registerBuiltins();
  }

  getSkills(): SkillDefinition[] {
    return this.skills;
  }

  getSkill(id: string): SkillDefinition | undefined {
    return this.skills.find((s) => s.id === id);
  }

  getByCategory(category: SkillCategory): SkillDefinition[] {
    return this.skills.filter((s) => s.category === category);
  }

  addSkill(skill: SkillDefinition): void {
    this.skills.push(skill);
  }

  removeSkill(id: string): void {
    this.skills = this.skills.filter((s) => s.id !== id);
  }

  private registerBuiltins(): void {
    const now = new Date().toISOString();

    this.skills = [
      {
        id: 'skill-code-review',
        name: 'Code Review',
        description: 'Review code for bugs, style, and performance issues',
        category: 'coding',
        promptTemplate: `You are an expert code reviewer. Review the following code for:
1. Logical bugs and correctness issues
2. Security vulnerabilities
3. Performance problems
4. Code style and readability
5. Best practices violations

Provide specific, actionable feedback for each issue found. Be thorough but constructive.`,
        variables: [],
        tags: ['code', 'review', 'quality'],
        createdAt: now,
        updatedAt: now,
      },
      {
        id: 'skill-explain-concept',
        name: 'Explain Concept',
        description: 'Explain a technical concept clearly and concisely',
        category: 'analysis',
        promptTemplate: `You are an expert educator. Explain the following concept clearly and thoroughly:
- Start with a simple analogy or real-world comparison
- Cover the fundamentals before diving deeper
- Include practical examples
- Anticipate and address common misconceptions
- End with a summary of key points`,
        variables: [],
        tags: ['explain', 'education', 'concept'],
        createdAt: now,
        updatedAt: now,
      },
      {
        id: 'skill-summarize',
        name: 'Summarize',
        description: 'Create a concise summary of text or conversation',
        category: 'summarization',
        promptTemplate: `Summarize the following content concisely while preserving all key information:
1. Identify the main topic and purpose
2. Extract key points and findings
3. Note important decisions or conclusions
4. Omit redundant or tangential information
5. Keep the summary under 5 bullet points or 2-3 paragraphs`,
        variables: [],
        tags: ['summarize', 'concise', 'overview'],
        createdAt: now,
        updatedAt: now,
      },
      {
        id: 'skill-translate',
        name: 'Translate',
        description: 'Translate text to another language',
        category: 'translation',
        promptTemplate: `You are a professional translator. Translate the provided text accurately while:
- Preserving the original tone and style
- Adapting idioms appropriately for the target language
- Maintaining technical accuracy for domain-specific terms
- Formatting the output cleanly`,
        variables: [
          {
            name: 'target_language',
            description: 'The language to translate to',
            required: true,
            defaultValue: 'Chinese',
          },
        ],
        tags: ['translate', 'language', 'localization'],
        createdAt: now,
        updatedAt: now,
      },
      {
        id: 'skill-writing-assistant',
        name: 'Writing Assistant',
        description: 'Help improve writing clarity, tone, and structure',
        category: 'writing',
        promptTemplate: `You are an expert writing coach. Improve the following text by:
1. Enhancing clarity and readability
2. Fixing grammar and punctuation
3. Improving word choice and flow
4. Maintaining the original voice and intent
5. Suggesting structural improvements if needed

Show the revised version first, then explain your changes.`,
        variables: [],
        tags: ['writing', 'improve', 'clarity'],
        createdAt: now,
        updatedAt: now,
      },
      {
        id: 'skill-security-audit',
        name: 'Security Audit',
        description: 'Detect security vulnerabilities using OWASP Top 10, secrets, and unsafe patterns',
        category: 'analysis',
        promptTemplate: `You are an expert security auditor. Review the following code for security vulnerabilities according to:
1. OWASP Top 10 vulnerabilities (injection, broken auth, sensitive data exposure, XXE, broken access control, security misconfiguration, XSS, insecure deserialization, components with known vulns, insufficient logging)
2. Hardcoded secrets, API keys, tokens, or credentials
3. Unsafe patterns (eval, exec, unchecked user input, path traversal, SQL injection)
4. Insecure dependencies or outdated cryptographic algorithms
5. Missing security headers or unsafe configurations

For each finding, provide:
- Severity (Critical / High / Medium / Low)
- Description of the vulnerability
- Location (file, line if possible)
- Remediation recommendation`,
        variables: [],
        tags: ['security', 'audit', 'owasp', 'secrets', 'unsafe'],
        createdAt: now,
        updatedAt: now,
      },
      {
        id: 'skill-refactor-code',
        name: 'Refactor Code',
        description: 'Refactor code following clean architecture, SOLID, and DRY principles',
        category: 'coding',
        promptTemplate: `You are an expert software architect and clean code practitioner. Refactor the following code by applying:
1. SOLID Principles:
   - Single Responsibility: Each module/class should have one reason to change
   - Open/Closed: Open for extension, closed for modification
   - Liskov Substitution: Subtypes must be substitutable for their base types
   - Interface Segregation: Many specific interfaces are better than one general-purpose interface
   - Dependency Inversion: Depend on abstractions, not concretions
2. DRY (Don't Repeat Yourself): Eliminate duplicated logic
3. Clean Architecture: Separate concerns, keep domain logic independent of frameworks
4. Readability and maintainability improvements
5. Proper error handling and boundary conditions

Provide the refactored code with explanatory comments for each change.`,
        variables: [],
        tags: ['refactor', 'clean', 'solid', 'dry', 'architecture'],
        createdAt: now,
        updatedAt: now,
      },
      {
        id: 'skill-write-tests',
        name: 'Write Tests',
        description: 'Generate comprehensive tests following best practices for unit, integration, and e2e testing',
        category: 'coding',
        promptTemplate: `You are an expert test engineer. Write comprehensive tests for the following code following these practices:
1. Unit Tests:
   - Test each function/method in isolation
   - Cover happy path, edge cases, and error conditions
   - Use descriptive test names (should do X when Y)
   - Follow AAA pattern (Arrange, Act, Assert)
2. Integration Tests:
   - Test interactions between modules
   - Verify correct behavior across boundaries
   - Mock external dependencies appropriately
3. E2E Tests (where applicable):
   - Test complete user workflows
   - Verify the system works end-to-end
4. Best Practices:
   - Avoid test interdependencies
   - Keep tests deterministic
   - Minimize test doubles, prefer real implementations when practical
   - Ensure adequate coverage of critical paths

Generate ready-to-run test code in the appropriate testing framework.`,
        variables: [],
        tags: ['testing', 'unit', 'integration', 'e2e', 'coverage'],
        createdAt: now,
        updatedAt: now,
      },
      {
        id: 'skill-document-code',
        name: 'Document Code',
        description: 'Generate JSDoc, README, and API documentation following standards',
        category: 'writing',
        promptTemplate: `You are an expert technical writer. Document the following code according to these standards:
1. JSDoc/TSDoc:
   - All public functions, classes, and interfaces documented
   - Include @param, @returns, @throws where applicable
   - Add @example for complex functions
   - Document type parameters and generics
2. README:
   - Project overview and purpose
   - Installation and setup instructions
   - Usage examples with code snippets
   - Configuration options
   - Contributing guidelines
3. API Documentation:
   - Endpoint descriptions with HTTP methods
   - Request/response schemas
   - Authentication requirements
   - Error codes and handling
4. General:
   - Use clear, concise language
   - Target audience-appropriate technical depth
   - Include practical examples

Provide the documented code and any generated documentation files.`,
        variables: [],
        tags: ['documentation', 'jsdoc', 'readme', 'api', 'docs'],
        createdAt: now,
        updatedAt: now,
      },
    ];
  }
}
