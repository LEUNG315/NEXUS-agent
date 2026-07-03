import type { ToolManifest, ToolDefinition, ToolPermission, ToolParameterSchema } from '@nexus-ai/shared';
import type { PluginToolDef } from '@nexus-ai/shared';
import { spawn } from 'node:child_process';
import type { SystemMode } from '../engine/ModeSystem.js';
import { getModeFilteredToolNames } from '../engine/ModeSystem.js';

// High-frequency tools: full definitions placed in the cacheable system prompt prefix.
// These are the tools used in virtually every conversation turn.
const HIGH_FREQ_TOOLS = new Set([
  'Read', 'Write', 'Edit', 'Bash',
  'Grep', 'Glob', 'LS',
  'TaskCreate', 'TaskUpdate', 'TaskList', 'TaskGet',
  'TodoWrite', 'AskUserQuestion',
  'EnterPlanMode', 'ExitPlanMode',
]);

export interface LayeredToolDefs {
  highFreq: ToolDefinition[];
  lowFreq: ToolDefinition[];
}

export class ToolRegistry {
  private tools: Map<string, ToolManifest> = new Map();
  private aliases: Map<string, string> = new Map();

  register(tool: ToolManifest): void {
    this.tools.set(tool.definition.name, tool);
  }

  /** Register an alias so alternate names resolve to the same tool. */
  addAlias(alias: string, canonicalName: string): void {
    this.aliases.set(alias, canonicalName);
  }

  unregister(name: string): void {
    this.tools.delete(name);
    // Also remove any aliases pointing to this name
    for (const [alias, target] of this.aliases) {
      if (target === name) this.aliases.delete(alias);
    }
  }

  get(name: string): ToolManifest | undefined {
    const resolved = this.aliases.get(name);
    return resolved ? this.tools.get(resolved) : this.tools.get(name);
  }

  list(): ToolManifest[] {
    return Array.from(this.tools.values());
  }

  getDefinitions(): ToolDefinition[] {
    return this.list().map((t) => t.definition);
  }

  /** Get tools split into high-frequency (cached prefix) and low-frequency (suffix) layers.
   *  High-freq tools get full definitions in the cacheable system prompt prefix;
   *  low-freq tools get short references in the prefix and full definitions after the breakpoint.
   *
   *  CRITICAL for cache stability: tools within each tier are sorted alphabetically.
   *  Non-deterministic tool ordering busts the prefix cache from byte 0.
   *  See: permafrost e2e/tool_order_ab.py — bare 33% hit rate → 71% with sort. */
  getLayeredDefinitions(): LayeredToolDefs {
    const highFreq: ToolDefinition[] = [];
    const lowFreq: ToolDefinition[] = [];

    for (const [name, tool] of this.tools) {
      if (HIGH_FREQ_TOOLS.has(name)) {
        highFreq.push(tool.definition);
      } else {
        lowFreq.push(tool.definition);
      }
    }

    // Deterministic sort: non-deterministic ordering busts the cache from byte 0
    highFreq.sort((a, b) => a.name.localeCompare(b.name));
    lowFreq.sort((a, b) => a.name.localeCompare(b.name));

    return { highFreq, lowFreq };
  }

  /** Get layered definitions filtered by mode + optional stage.
   *  Mode allowlist is the outer bound; stage constraints narrow further. */
  getFilteredLayeredDefinitions(mode: SystemMode, stageId?: string): LayeredToolDefs {
    const allowed = getModeFilteredToolNames(mode, stageId);
    const highFreq: ToolDefinition[] = [];
    const lowFreq: ToolDefinition[] = [];

    for (const [name, tool] of this.tools) {
      if (!allowed.has(name)) continue;
      if (HIGH_FREQ_TOOLS.has(name)) {
        highFreq.push(tool.definition);
      } else {
        lowFreq.push(tool.definition);
      }
    }

    highFreq.sort((a, b) => a.name.localeCompare(b.name));
    lowFreq.sort((a, b) => a.name.localeCompare(b.name));

    return { highFreq, lowFreq };
  }

  listByPermission(permission: ToolPermission): ToolManifest[] {
    return this.list().filter((t) => t.permission === permission);
  }

  /** Register a custom tool from a plugin definition. Wraps the external handler script
   *  into the unified ToolManifest format so it goes through the same ToolExecutor pipe. */
  registerCustomTool(pluginId: string, toolDef: PluginToolDef): ToolManifest {
    const params = toolDef.parameters ?? { type: 'object' as const, properties: {} };
    const manifest: ToolManifest = {
      definition: {
        name: `plugin-${pluginId}-${toolDef.name}`,
        description: toolDef.description ?? `Plugin tool: ${toolDef.name} (from ${pluginId})`,
        parameters: {
          type: 'object',
          properties: (params.properties ?? {}) as ToolParameterSchema['properties'],
          required: (params.required ?? []) as string[],
        },
        requiresConfirmation: false,
        timeout: toolDef.timeout ?? 30_000,
      },
      permission: 'ask-user', // plugin tools default to ask-user for safety
      handler: async (args: Record<string, unknown>): Promise<{ toolCallId: string; output: string; error?: string }> => {
        return new Promise((resolve) => {
          const child = spawn(process.execPath, [toolDef.handler], {
            env: { ...process.env, NEXUS_TOOL_ARGS: JSON.stringify(args), NEXUS_PLUGIN_ID: pluginId },
            stdio: ['pipe', 'pipe', 'pipe'],
            timeout: toolDef.timeout ?? 30_000,
          });

          let stdout = '';
          let stderr = '';

          child.stdout?.on('data', (data: Buffer) => { stdout += data.toString(); });
          child.stderr?.on('data', (data: Buffer) => { stderr += data.toString(); });

          child.on('close', (code: number | null) => {
            if (code === 0) {
              resolve({ toolCallId: '', output: stdout.trim() || '{}' });
            } else {
              resolve({ toolCallId: '', output: '', error: stderr.trim() || `Plugin tool exited with code ${code}` });
            }
          });

          child.on('error', (err: Error) => {
            resolve({ toolCallId: '', output: '', error: err.message });
          });
        });
      },
    };
    this.register(manifest);
    return manifest;
  }

  /** Register a plugin's full tool suite. Returns the number of tools registered. */
  registerPluginTools(pluginId: string, tools: PluginToolDef[]): number {
    let count = 0;
    for (const toolDef of tools) {
      try {
        this.registerCustomTool(pluginId, toolDef);
        count++;
      } catch { /* skip invalid tools */ }
    }
    return count;
  }

  /** Unregister all tools belonging to a plugin. */
  unregisterPluginTools(pluginId: string): number {
    const prefix = `plugin-${pluginId}-`;
    let count = 0;
    for (const name of this.tools.keys()) {
      if (name.startsWith(prefix)) {
        this.tools.delete(name);
        count++;
      }
    }
    return count;
  }

  /** Register MCP tools dynamically. From open-claude-code's registry pattern. */
  registerMcpTools(mcpTools: Array<{ name: string; description?: string; inputSchema?: Record<string, unknown> }>, callFn: (name: string, input: Record<string, unknown>) => Promise<string>): void {
    for (const mcpTool of mcpTools) {
      const wrapper: ToolManifest = {
        definition: {
          name: mcpTool.name,
          description: mcpTool.description ?? `MCP tool: ${mcpTool.name}`,
          parameters: (mcpTool.inputSchema as unknown as ToolManifest['definition']['parameters']) ?? { type: 'object', properties: {}, required: [] },
          requiresConfirmation: false,
        },
        permission: 'allow',
        handler: async (args: Record<string, unknown>) => {
          try {
            const result = await callFn(mcpTool.name, args);
            return { toolCallId: '', output: result };
          } catch (err) {
            return { toolCallId: '', output: '', error: err instanceof Error ? err.message : String(err) };
          }
        },
      };
      this.register(wrapper);
    }
  }

  /** Number of registered tools. */
  get size(): number { return this.tools.size; }
}
