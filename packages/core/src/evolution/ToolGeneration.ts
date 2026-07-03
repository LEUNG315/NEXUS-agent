// ToolGeneration — detect repeated manual tool patterns and auto-generate scripts
// Phase 11.4: When the agent repeats the same tool call pattern ≥5 times,
// generate a script, test it in sandbox, and register as a Tool.

import { writeFileSync, chmodSync } from 'node:fs';
import { resolve, join } from 'node:path';
import type { ToolParameterSchema } from '@nexus-ai/shared';

export interface ToolCallPattern {
  /** The base command or tool being called repeatedly. */
  toolName: string;
  /** The repeated argument pattern. */
  argPattern: string;
  /** How many times this exact pattern has been observed. */
  occurrences: number;
  /** The timestamps of occurrences. */
  seenAt: number[];
  /** The variation in arguments across occurrences. */
  argVariations: string[];
  /** The common output or result pattern. */
  outputPattern: string;
}

export interface GeneratedTool {
  id: string;
  name: string;
  description: string;
  scriptPath: string;
  scriptContent: string;
  parameters: ToolParameterSchema;
  category: 'bash' | 'python' | 'node' | 'composite';
  source: ToolCallPattern;
  /** Whether the tool has passed sandbox testing. */
  tested: boolean;
  /** Whether the tool is registered and active. */
  registered: boolean;
  createdAt: string;
}

export class ToolGeneration {
  private patterns: Map<string, ToolCallPattern> = new Map();
  private generatedTools: GeneratedTool[] = [];
  private scriptsDir: string;
  private generationThreshold: number;

  constructor(opts?: { scriptsDir?: string; generationThreshold?: number }) {
    this.scriptsDir = opts?.scriptsDir ?? resolve(process.cwd(), '.nexus', 'tools');
    this.generationThreshold = opts?.generationThreshold ?? 5;
    this.ensureScriptsDir();
  }

  /** Record a tool call and check if a pattern is emerging. */
  recordToolCall(toolName: string, args: Record<string, unknown>, output: string): ToolCallPattern | null {
    const key = this.buildPatternKey(toolName, args);
    const existing = this.patterns.get(key);

    if (existing) {
      existing.occurrences++;
      existing.seenAt.push(Date.now());
      existing.argVariations.push(JSON.stringify(args));
      existing.outputPattern = this.mergeOutputPattern(existing.outputPattern, output);

      if (existing.occurrences >= this.generationThreshold) {
        return existing;
      }
    } else {
      this.patterns.set(key, {
        toolName,
        argPattern: key,
        occurrences: 1,
        seenAt: [Date.now()],
        argVariations: [JSON.stringify(args)],
        outputPattern: output.slice(0, 500),
      });
    }

    return null;
  }

  /** Generate a reusable script from a detected pattern. */
  generateTool(pattern: ToolCallPattern, opts?: { language?: 'bash' | 'python' | 'node' }): GeneratedTool {
    const lang = opts?.language ?? 'bash';
    const toolName = this.generateToolName(pattern);
    const safeName = toolName.replace(/[^a-z0-9_-]/gi, '_').toLowerCase();
    const scriptPath = join(this.scriptsDir, `${safeName}.sh`);

    const { script, params } = this.generateScript(pattern, lang);

    writeFileSync(scriptPath, script, 'utf-8');
    chmodSync(scriptPath, 0o755);

    const tool: GeneratedTool = {
      id: `gentool-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: safeName,
      description: `Auto-generated tool from ${pattern.occurrences} repeated calls to "${pattern.toolName}". Pattern: ${pattern.argPattern.slice(0, 100)}`,
      scriptPath,
      scriptContent: script,
      parameters: params,
      category: lang === 'python' ? 'python' : lang === 'node' ? 'node' : 'bash',
      source: { ...pattern },
      tested: false,
      registered: false,
      createdAt: new Date().toISOString(),
    };

    this.generatedTools.push(tool);
    return tool;
  }

  /** Mark a generated tool as tested (after sandbox verification). */
  markTested(toolId: string): boolean {
    const tool = this.generatedTools.find(t => t.id === toolId);
    if (!tool) return false;
    tool.tested = true;
    return true;
  }

  /** Register a tested tool into the tool registry. */
  async registerTool(
    toolId: string,
    registerFn: (tool: ReturnType<typeof this.buildManifest>) => Promise<void>,
  ): Promise<boolean> {
    const tool = this.generatedTools.find(t => t.id === toolId);
    if (!tool || !tool.tested) return false;

    const manifest = this.buildManifest(tool);
    await registerFn(manifest);

    tool.registered = true;
    return true;
  }

  /** Get all generated tools. */
  getGeneratedTools(): GeneratedTool[] {
    return [...this.generatedTools];
  }

  /** Get all detected patterns (including those below threshold). */
  getPatterns(): ToolCallPattern[] {
    return Array.from(this.patterns.values())
      .sort((a, b) => b.occurrences - a.occurrences);
  }

  /** Get patterns that have reached the generation threshold. */
  getEligiblePatterns(): ToolCallPattern[] {
    return this.getPatterns().filter(p => p.occurrences >= this.generationThreshold);
  }

  /** Reset all pattern tracking. */
  resetPatterns(): void {
    this.patterns.clear();
  }

  // ── Private ──────────────────────────────────────────────────

  private buildPatternKey(toolName: string, args: Record<string, unknown>): string {
    const signature = Object.keys(args).sort().join(',');
    return `${toolName}(${signature})`;
  }

  private mergeOutputPattern(existing: string, newOutput: string): string {
    // Keep the shorter, more canonical output
    if (!existing) return newOutput.slice(0, 500);
    return existing.length <= newOutput.length ? existing : newOutput.slice(0, 500);
  }

  private generateToolName(pattern: ToolCallPattern): string {
    const base = pattern.toolName.replace(/[^a-zA-Z0-9]/g, '_');
    return `nexus_${base}_${pattern.occurrences}x`;
  }

  private generateScript(pattern: ToolCallPattern, lang: 'bash' | 'python' | 'node'): { script: string; params: ToolParameterSchema } {
    // Extract variable parts from argVariations to parameterize
    const params = this.extractParams(pattern);

    if (lang === 'bash') {
      const paramParsing = params.properties
        ? Object.entries(params.properties)
          .map(([name, schema]: [string, any]) => {
            const defaultVal = schema.default ?? '';
            return `${name}="\${1:-${defaultVal}}"`;
          })
          .join('\n')
        : '# No parameters detected';

      const script = `#!/usr/bin/env bash
# Auto-generated by Nexus ToolGeneration
# Source: ${pattern.occurrences} repeated calls to "${pattern.toolName}"
# Pattern: ${pattern.argPattern}

set -euo pipefail

${paramParsing}

# Generated from pattern: ${pattern.toolName}
# Original arguments varied: ${pattern.argVariations.slice(0, 3).join(' | ')}

echo "Executing generated tool: ${pattern.toolName}"
${pattern.toolName} "$@"
`;
      return { script, params };
    }

    // Python fallback
    const script = `#!/usr/bin/env python3
"""Auto-generated by Nexus ToolGeneration.
Source: ${pattern.occurrences} repeated calls to "${pattern.toolName}"."""
import sys
import subprocess

def main():
    args = sys.argv[1:]
    result = subprocess.run(["${pattern.toolName}"] + args, capture_output=True, text=True)
    print(result.stdout)
    if result.stderr:
        print(result.stderr, file=sys.stderr)
    sys.exit(result.returncode)

if __name__ == "__main__":
    main()
`;
    return { script, params };
  }

  private extractParams(pattern: ToolCallPattern): ToolParameterSchema {
    const properties: Record<string, { type: 'string' | 'number' | 'boolean' | 'array' | 'object'; description: string }> = {};
    const required: string[] = [];

    // Analyze arg variations to determine which args are variable vs fixed
    try {
      const samples = pattern.argVariations.slice(0, 10).map(v => {
        try { return JSON.parse(v); } catch { return {}; }
      });

      if (samples.length > 0) {
        const keys = Object.keys(samples[0]);
        for (const key of keys) {
          const values = samples.map(s => String(s[key]));
          const uniqueValues = new Set(values);
          const isVarying = uniqueValues.size > 1;

          if (isVarying) {
            const sampleType = typeof samples[0][key];
            let paramType: 'string' | 'number' | 'boolean' = 'string';
            if (sampleType === 'number') paramType = 'number';
            else if (sampleType === 'boolean') paramType = 'boolean';

            properties[key] = {
              type: paramType,
              description: `Auto-detected parameter (values vary: ${[...uniqueValues].slice(0, 5).join(', ')})`,
            };
            required.push(key);
          }
        }
      }
    } catch { /* JSON parse failed — use generic params */ }

    return {
      type: 'object',
      properties: properties as ToolParameterSchema['properties'],
      required,
    };
  }

  private buildManifest(tool: GeneratedTool) {
    return {
      definition: {
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters,
        requiresConfirmation: false,
        timeout: 60_000,
      },
      permission: 'ask-user' as const,
      category: tool.category,
      scriptPath: tool.scriptPath,
    };
  }

  private ensureScriptsDir(): void {
    try {
      const { existsSync, mkdirSync } = require('node:fs');
      if (!existsSync(this.scriptsDir)) {
        mkdirSync(this.scriptsDir, { recursive: true });
      }
    } catch { /* OK */ }
  }
}
