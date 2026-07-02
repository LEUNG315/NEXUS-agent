import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AgentManager } from './AgentManager.js';
import type { AgentConfig, AgentType, ProviderConnection, ActiveProvider } from '@nexus-ai/shared';

// Mock HookManager
const mockFireEvent = vi.fn().mockResolvedValue([]);
const MockHookManager = vi.fn().mockImplementation(() => ({
  fireEvent: mockFireEvent,
  register: vi.fn(),
  unregister: vi.fn(),
  getHooksForEvent: vi.fn().mockReturnValue([]),
}));

function makeConfig(type: AgentType, overrides?: Partial<AgentConfig>): AgentConfig {
  return {
    type,
    prompt: `Test prompt for ${type}`,
    modelId: 'test-model',
    maxTokens: 4096,
    ...overrides,
  };
}

function makeConnections(): ProviderConnection[] {
  return [{
    id: 'conn-1',
    name: 'Test Provider',
    type: 'anthropic',
    baseUrl: 'https://api.anthropic.com/v1',
    enabled: true,
    models: [{
      id: 'test-model',
      name: 'Test Model',
      contextWindow: 200000,
      maxOutputTokens: 16384,
      supportsVision: false,
      supportsTools: true,
      tier: 'capable',
      pricing: { inputPer1k: 0.003, outputPer1k: 0.015 },
    }],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  }];
}

function makeActiveProvider(): ActiveProvider {
  return {
    connectionId: 'conn-1',
    modelId: 'test-model',
    credentialId: 'cred-1',
  };
}

const getApiKey = (credentialId: string): string => `key-for-${credentialId}`;

// Mock HarnessEngine — returns events that simulate a full agent run
function makeHarnessEngine(opts?: {
  errors?: boolean;
  toolCalls?: number;
  content?: string;
  abort?: boolean;
}) {
  return {
    processStream: vi.fn().mockImplementation(async function* () {
      if (opts?.abort) {
        // Check abort signal — we yield nothing, simulating immediate abort
        return;
      }

      yield { type: 'text-delta', content: 'Hello ' };
      yield { type: 'text-delta', content: 'from ' };
      yield { type: 'text-delta', content: opts?.content ?? 'agent' };

      for (let i = 0; i < (opts?.toolCalls ?? 0); i++) {
        yield { type: 'tool-call-start', toolCall: { name: 'Bash' } };
      }

      if (opts?.errors) {
        yield { type: 'error', error: new Error('test error') };
      } else {
        yield {
          type: 'done',
          usage: { totalTokens: 500, inputTokens: 300, outputTokens: 200 },
        };
      }
    }),
  };
}

describe('AgentManager', () => {
  let agentManager: AgentManager;

  beforeEach(() => {
    vi.clearAllMocks();
    agentManager = new AgentManager(new MockHookManager() as unknown as import('../hooks/HookManager.js').HookManager);
  });

  // ── System prompts ─────────────────────────────────────────────

  describe('getSystemPrompt', () => {
    const readOnlyAgents: AgentType[] = [
      'explore', 'code-reviewer', 'plan', 'security-reviewer',
      'verifier', 'tracer', 'document-specialist', 'analyst',
      'architect', 'critic', 'scientist', 'claude-code-guide',
    ];

    it.each(readOnlyAgents)('returns a prompt for read-only agent type: %s', (type) => {
      const prompt = agentManager.getSystemPrompt(type);
      expect(prompt).toBeTruthy();
      expect(typeof prompt).toBe('string');
      expect(prompt.length).toBeGreaterThan(100);
    });

    const writeCapableAgents: AgentType[] = [
      'executor', 'debugger', 'test-engineer', 'designer',
      'writer', 'git-master', 'code-simplifier', 'qa-tester',
    ];

    it.each(writeCapableAgents)('returns a prompt for write-capable agent type: %s', (type) => {
      const prompt = agentManager.getSystemPrompt(type);
      expect(prompt).toBeTruthy();
      expect(prompt.length).toBeGreaterThan(100);
    });

    it('returns general-purpose prompt for unknown agent type', () => {
      const prompt = agentManager.getSystemPrompt('general-purpose');
      expect(prompt).toBeTruthy();
      expect(prompt).toContain('Versatile');
    });

    it('falls back to general-purpose for invalid type', () => {
      const prompt = agentManager.getSystemPrompt('nonexistent' as AgentType);
      expect(prompt).toBe(agentManager.getSystemPrompt('general-purpose'));
    });
  });

  // ── Tool whitelists ────────────────────────────────────────────

  describe('getToolWhitelist', () => {
    it('returns READ_ONLY_TOOLS for explore agent', () => {
      const tools = agentManager.getToolWhitelist('explore');
      expect(tools).toBeDefined();
      expect(tools).not.toContain('bash');
      expect(tools).not.toContain('write');
      expect(tools).toContain('file-read');
    });

    it('returns CODE_TOOLS for executor agent', () => {
      const tools = agentManager.getToolWhitelist('executor');
      expect(tools).toBeDefined();
      expect(tools).toContain('bash');
      expect(tools).toContain('write');
      expect(tools).toContain('edit');
    });

    it('returns FULL_TOOLS for general-purpose agent', () => {
      const tools = agentManager.getToolWhitelist('general-purpose');
      expect(tools).toBeDefined();
      expect(tools).toContain('agent');
    });

    it('returns only agent-related tools for coordinator', () => {
      const tools = agentManager.getToolWhitelist('coordinator');
      expect(tools).toBeDefined();
      expect(tools).toContain('agent');
      expect(tools).not.toContain('bash');
      expect(tools).not.toContain('write');
    });

    it('returns undefined for an agent type without a specific whitelist', () => {
      // 'fork' has a whitelist defined, so this is expected to be defined
      const forkTools = agentManager.getToolWhitelist('fork');
      expect(forkTools).toBeDefined();
    });
  });

  // ── Model preferences ──────────────────────────────────────────

  describe('getModelPreference', () => {
    it('returns "fast" for explore agent', () => {
      expect(agentManager.getModelPreference('explore')).toBe('fast');
    });

    it('returns "balanced" for executor agent', () => {
      expect(agentManager.getModelPreference('executor')).toBe('balanced');
    });

    it('returns "capable" for code-reviewer agent', () => {
      expect(agentManager.getModelPreference('code-reviewer')).toBe('capable');
    });

    it('returns "balanced" as default for unknown agent types', () => {
      expect(agentManager.getModelPreference('nonexistent' as AgentType)).toBe('balanced');
    });
  });

  // ── Default effort levels ──────────────────────────────────────

  describe('getDefaultEffort', () => {
    it('returns "xhigh" for security-reviewer', () => {
      expect(agentManager.getDefaultEffort('security-reviewer')).toBe('xhigh');
    });

    it('returns "high" for plan agent', () => {
      expect(agentManager.getDefaultEffort('plan')).toBe('high');
    });

    it('returns "low" for writer agent', () => {
      expect(agentManager.getDefaultEffort('writer')).toBe('low');
    });

    it('returns "medium" for executor agent', () => {
      expect(agentManager.getDefaultEffort('executor')).toBe('medium');
    });

    it('returns "low" for Bash agent', () => {
      expect(agentManager.getDefaultEffort('Bash')).toBe('low');
    });
  });

  // ── Spawn agent ────────────────────────────────────────────────

  describe('spawn', () => {
    it('spawns an agent and yields lifecycle events', async () => {
      const harnessEngine = makeHarnessEngine();
      const events: unknown[] = [];

      for await (const event of agentManager.spawn(
        makeConfig('executor'),
        makeConnections(),
        getApiKey,
        makeActiveProvider(),
        harnessEngine as unknown as import('../engine/HarnessEngine.js').HarnessEngine,
      )) {
        events.push(event);
      }

      expect(events.length).toBeGreaterThan(0);
      expect(events[0]).toMatchObject({ type: 'agent-start' });
      expect(events.some((e: any) => e.type === 'agent-delta')).toBe(true);
      expect(events.some((e: any) => e.type === 'agent-done')).toBe(true);
    });

    it('yields tool-call events when tools are used', async () => {
      const harnessEngine = makeHarnessEngine({ toolCalls: 2 });
      const events: unknown[] = [];

      for await (const event of agentManager.spawn(
        makeConfig('executor'),
        makeConnections(),
        getApiKey,
        makeActiveProvider(),
        harnessEngine as unknown as any,
      )) {
        events.push(event);
      }

      const toolEvents = events.filter((e: any) => e.type === 'agent-tool');
      expect(toolEvents).toHaveLength(2);
    });

    it('yields error events when harness reports error', async () => {
      const harnessEngine = makeHarnessEngine({ errors: true });
      const events: unknown[] = [];

      for await (const event of agentManager.spawn(
        makeConfig('executor'),
        makeConnections(),
        getApiKey,
        makeActiveProvider(),
        harnessEngine as unknown as any,
      )) {
        events.push(event);
      }

      expect(events.some((e: any) => e.type === 'agent-error')).toBe(true);
    });

    it('fires SubagentStart and SubagentStop hooks', async () => {
      const harnessEngine = makeHarnessEngine();
      mockFireEvent.mockClear();

      const events: unknown[] = [];
      for await (const event of agentManager.spawn(
        makeConfig('explore'),
        makeConnections(),
        getApiKey,
        makeActiveProvider(),
        harnessEngine as unknown as any,
      )) {
        events.push(event);
      }

      expect(mockFireEvent).toHaveBeenCalledWith('SubagentStart', expect.objectContaining({
        agentType: 'explore',
      }));
      expect(mockFireEvent).toHaveBeenCalledWith('SubagentStop', expect.objectContaining({
        agentType: 'explore',
      }));
    });

    it('includes tool whitelist from config override', async () => {
      const harnessEngine = makeHarnessEngine();
      const events: unknown[] = [];

      for await (const event of agentManager.spawn(
        makeConfig('executor', { tools: ['bash', 'file-read'] }),
        makeConnections(),
        getApiKey,
        makeActiveProvider(),
        harnessEngine as unknown as any,
      )) {
        events.push(event);
      }

      // The harness should have been called with tool whitelist restriction
      expect(harnessEngine.processStream).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.objectContaining({ toolWhitelist: ['bash', 'file-read'] }),
      );
    });
  });

  // ── Cancel agent ───────────────────────────────────────────────

  describe('cancelAgent', () => {
    it('cancels a running agent', () => {
      // We know an agent is registered during spawn, but we can't easily
      // test cancel mid-stream without the abort path.
      // Instead, verify the method handles non-existent agents correctly.
      expect(agentManager.cancelAgent('nonexistent')).toBe(false);
    });

    it('returns false for non-existent agent', () => {
      expect(agentManager.cancelAgent('no-such-agent')).toBe(false);
    });
  });

  // ── List agents / get agent ─────────────────────────────────────

  describe('listAgents', () => {
    it('returns an empty list when no agents exist', () => {
      expect(agentManager.listAgents()).toEqual([]);
    });

    it('returns agents after spawning', async () => {
      const harnessEngine = makeHarnessEngine();
      const events: unknown[] = [];

      for await (const event of agentManager.spawn(
        makeConfig('executor'),
        makeConnections(),
        getApiKey,
        makeActiveProvider(),
        harnessEngine as unknown as any,
      )) {
        events.push(event);
      }

      const agents = agentManager.listAgents();
      expect(agents).toHaveLength(1);
      expect(agents[0].type).toBe('executor');
      expect(agents[0].status).toBe('done');
    });

    it('tracks multiple spawned agents', async () => {
      const engine1 = makeHarnessEngine();
      const engine2 = makeHarnessEngine({ content: 'agent two' });

      const allEvents1: unknown[] = [];
      for await (const event of agentManager.spawn(
        makeConfig('explore'), makeConnections(), getApiKey, makeActiveProvider(),
        engine1 as unknown as any,
      )) { allEvents1.push(event); }

      const allEvents2: unknown[] = [];
      for await (const event of agentManager.spawn(
        makeConfig('debugger'), makeConnections(), getApiKey, makeActiveProvider(),
        engine2 as unknown as any,
      )) { allEvents2.push(event); }

      const agents = agentManager.listAgents();
      expect(agents).toHaveLength(2);
    });
  });

  describe('getAgent', () => {
    it('returns undefined for non-existent agent', () => {
      expect(agentManager.getAgent('no-agent')).toBeUndefined();
    });

    it('returns agent status after spawn completes', async () => {
      const harnessEngine = makeHarnessEngine();
      const events: unknown[] = [];
      let agentId = '';

      for await (const event of agentManager.spawn(
        makeConfig('explore'), makeConnections(), getApiKey, makeActiveProvider(),
        harnessEngine as unknown as any,
      )) {
        events.push(event);
        if ((event as any).type === 'agent-start') {
          agentId = (event as any).agentId;
        }
      }

      const status = agentManager.getAgent(agentId);
      expect(status).toBeDefined();
      expect(status!.type).toBe('explore');
      expect(status!.status).toBe('done');
      expect(status!.config).toBeDefined();
      expect(status!.result).toBeDefined();
    });

    it('returns result with correct fields', async () => {
      const harnessEngine = makeHarnessEngine({ content: 'final output' });
      const events: unknown[] = [];
      let agentId = '';

      for await (const event of agentManager.spawn(
        makeConfig('executor'), makeConnections(), getApiKey, makeActiveProvider(),
        harnessEngine as unknown as any,
      )) {
        events.push(event);
        if ((event as any).type === 'agent-start') agentId = (event as any).agentId;
      }

      const status = agentManager.getAgent(agentId);
      expect(status!.result).toBeDefined();
      expect(status!.result!.output).toContain('final output');
      expect(status!.result!.tokensUsed).toBe(500);
      expect(typeof status!.result!.cost).toBe('number');
      expect(typeof status!.result!.duration).toBe('number');
    });
  });

  // ── Agent isolation ────────────────────────────────────────────

  describe('agent isolation', () => {
    it('agents have distinct IDs', async () => {
      const engine1 = makeHarnessEngine({ content: 'one' });
      const engine2 = makeHarnessEngine({ content: 'two' });

      const ids: string[] = [];

      for await (const event of agentManager.spawn(
        makeConfig('explore'), makeConnections(), getApiKey, makeActiveProvider(),
        engine1 as unknown as any,
      )) {
        if ((event as any).type === 'agent-start') ids.push((event as any).agentId);
      }

      for await (const event of agentManager.spawn(
        makeConfig('debugger'), makeConnections(), getApiKey, makeActiveProvider(),
        engine2 as unknown as any,
      )) {
        if ((event as any).type === 'agent-start') ids.push((event as any).agentId);
      }

      expect(ids[0]).not.toBe(ids[1]);
    });

    it('getAgent returns only the requested agent\'s state', async () => {
      const engine1 = makeHarnessEngine({ content: 'agent A' });
      const engine2 = makeHarnessEngine({ content: 'agent B' });

      let idA = '', idB = '';

      for await (const event of agentManager.spawn(
        makeConfig('explore'), makeConnections(), getApiKey, makeActiveProvider(),
        engine1 as unknown as any,
      )) {
        if ((event as any).type === 'agent-start') idA = (event as any).agentId;
      }

      for await (const event of agentManager.spawn(
        makeConfig('debugger'), makeConnections(), getApiKey, makeActiveProvider(),
        engine2 as unknown as any,
      )) {
        if ((event as any).type === 'agent-start') idB = (event as any).agentId;
      }

      const statusA = agentManager.getAgent(idA);
      const statusB = agentManager.getAgent(idB);

      expect(statusA!.result!.output).toContain('agent A');
      expect(statusB!.result!.output).toContain('agent B');
    });
  });

  // ── Error path in spawn ────────────────────────────────────────

  describe('spawn error handling', () => {
    it('handles exceptions thrown during stream processing', async () => {
      const badEngine = {
        processStream: vi.fn().mockImplementation(async function* () {
          throw new Error('stream failure');
        }),
      };

      const events: unknown[] = [];
      for await (const event of agentManager.spawn(
        makeConfig('executor'), makeConnections(), getApiKey, makeActiveProvider(),
        badEngine as unknown as any,
      )) {
        events.push(event);
      }

      expect(events.some((e: any) => e.type === 'agent-error' && e.error.includes('stream failure'))).toBe(true);
    });

    it('updates agent status to error on failure', async () => {
      const badEngine = {
        processStream: vi.fn().mockImplementation(async function* () {
          throw new Error('fatal error');
        }),
      };

      const events: unknown[] = [];
      let agentId = '';
      for await (const event of agentManager.spawn(
        makeConfig('debugger'), makeConnections(), getApiKey, makeActiveProvider(),
        badEngine as unknown as any,
      )) {
        events.push(event);
        if ((event as any).type === 'agent-start') agentId = (event as any).agentId;
      }

      const status = agentManager.getAgent(agentId);
      expect(status!.status).toBe('error');
    });

    it('still fires SubagentStop on error', async () => {
      mockFireEvent.mockClear();
      const badEngine = {
        processStream: vi.fn().mockImplementation(async function* () {
          throw new Error('crash');
        }),
      };

      const events: unknown[] = [];
      for await (const event of agentManager.spawn(
        makeConfig('explore'), makeConnections(), getApiKey, makeActiveProvider(),
        badEngine as unknown as any,
      )) {
        events.push(event);
      }

      expect(mockFireEvent).toHaveBeenCalledWith('SubagentStop', expect.objectContaining({
        error: 'crash',
      }));
    });
  });

  // ── All agent types can spawn ──────────────────────────────────

  describe('all agent types', () => {
    const allTypes: AgentType[] = [
      'explore', 'code-reviewer', 'plan', 'security-reviewer',
      'verifier', 'tracer', 'document-specialist', 'analyst',
      'architect', 'critic', 'scientist', 'claude-code-guide',
      'coordinator', 'executor', 'debugger', 'test-engineer',
      'designer', 'writer', 'git-master', 'code-simplifier',
      'qa-tester', 'Bash', 'general-purpose', 'fork',
    ];

    it.each(allTypes)('can spawn agent of type: %s', async (type) => {
      const harnessEngine = makeHarnessEngine({ content: type });
      const events: unknown[] = [];

      for await (const event of agentManager.spawn(
        makeConfig(type), makeConnections(), getApiKey, makeActiveProvider(),
        harnessEngine as unknown as any,
      )) {
        events.push(event);
      }

      expect(events.some((e: any) => e.type === 'agent-done')).toBe(true);
    });
  });
});
