import { describe, it, expect } from 'vitest';
import { ContextAssembler } from './ContextAssembler.js';
import type { ChatRequest, ToolDefinition } from '@nexus-ai/shared';

function makeRequest(overrides: Partial<ChatRequest> = {}): ChatRequest {
  return {
    sessionId: 'session-1',
    messages: [],
    providerId: 'p1',
    modelId: 'gpt-4o',
    ...overrides,
  };
}

function makeMessage(content: string, role: 'user' | 'assistant' | 'system' = 'user') {
  return {
    id: crypto.randomUUID(),
    sessionId: 'session-1',
    role,
    content,
    createdAt: new Date().toISOString(),
  };
}

describe('ContextAssembler', () => {
  const assembler = new ContextAssembler();

  describe('assemble', () => {
    it('returns the request unchanged when no options and no messages', async () => {
      const request = makeRequest({ messages: [] });
      const result = await assembler.assemble(request);
      expect(result.sessionId).toBe('session-1');
      expect(result.providerId).toBe('p1');
      // Should have added a system message
      expect(result.messages).toHaveLength(1);
      expect(result.messages[0].role).toBe('system');
    });

    it('prepends a system message when none exist', async () => {
      const request = makeRequest({
        messages: [makeMessage('hello')],
        systemPrompt: 'You are a helpful bot.',
      });
      const result = await assembler.assemble(request);
      expect(result.messages).toHaveLength(2);
      expect(result.messages[0].role).toBe('system');
      expect(result.messages[0].content).toContain('You are a helpful bot.');
    });

    it('replaces existing system message content', async () => {
      const existingSystem = makeMessage('old system prompt', 'system');
      const request = makeRequest({
        messages: [existingSystem, makeMessage('hello')],
        systemPrompt: 'new system prompt',
      });
      const result = await assembler.assemble(request);
      const systemMsg = result.messages.find((m) => m.role === 'system');
      expect(systemMsg?.content).toContain('new system prompt');
      expect(systemMsg?.content).not.toContain('old system prompt');
    });

    it('injects skill prompt into system message', async () => {
      const request = makeRequest({ messages: [makeMessage('hello')] });
      const result = await assembler.assemble(request, {
        skillPrompt: 'ACT AS A CODE REVIEWER.',
      });
      const systemContent = result.messages.find((m) => m.role === 'system')?.content;
      expect(systemContent).toContain('ACT AS A CODE REVIEWER.');
    });

    it('injects memory context as system-reminder in messages', async () => {
      const request = makeRequest({ messages: [makeMessage('hello')] });
      const result = await assembler.assemble(request, {
        memoryContext: 'User prefers TypeScript.',
      });
      // Memory context is injected as <system-reminder> user message (preserves prefix cache)
      const userMessages = result.messages.filter((m) => m.role === 'user');
      const reminderMsg = userMessages.find((m) =>
        typeof m.content === 'string' && m.content.includes('User prefers TypeScript.'),
      );
      expect(reminderMsg).toBeDefined();
      expect(reminderMsg!.content).toContain('<system-reminder>');
    });

    it('injects tool definitions', async () => {
      const tools: ToolDefinition[] = [
        {
          name: 'file-read',
          description: 'Read a file from disk',
          parameters: {
            type: 'object',
            properties: {
              path: { type: 'string', description: 'File path' },
            },
            required: ['path'],
          },
          requiresConfirmation: false,
        },
      ];
      const request = makeRequest({ messages: [makeMessage('hello')] });
      const result = await assembler.assemble(request, { tools });
      const systemContent = result.messages.find((m) => m.role === 'system')?.content;
      expect(systemContent).toContain('file-read');
      expect(systemContent).toContain('Read a file from disk');
    });

    it('includes tools in the returned ChatRequest', async () => {
      const tools: ToolDefinition[] = [
        {
          name: 'web-fetch',
          description: 'Fetch a URL',
          parameters: {
            type: 'object',
            properties: { url: { type: 'string', description: 'URL' } },
            required: ['url'],
          },
          requiresConfirmation: true,
        },
      ];
      const request = makeRequest({ messages: [makeMessage('hello')] });
      const result = await assembler.assemble(request, { tools });
      expect(result.tools).toEqual(tools);
    });

    it('trims messages when token budget exceeded', async () => {
      // Each message ~25,000 tokens. 50 messages = 1.25M tokens.
      // After microCompact (keep 5 turns + truncate 45): still ~127K > 102.4K threshold.
      // So full compact triggers, reducing message count to system + summary + 6 recent.
      const messages = Array.from({ length: 50 }, (_, i) =>
        makeMessage(`Message number ${i} `.repeat(20000)),
      );
      const request = makeRequest({ messages });
      const result = await assembler.assemble(request);
      // Full compaction should reduce message count significantly
      expect(result.messages.length).toBeLessThan(messages.length + 1);
      // System message should be first
      expect(result.messages[0].role).toBe('system');
      // Summary should contain structured sections (at minimum Goals from user messages)
      const summaryMsg = result.messages.find(m => m.role === 'user' && m.content.includes('Context compacted'));
      expect(summaryMsg).toBeDefined();
      expect(summaryMsg!.content).toContain('## Goals');
    });

    it('preserves system message when trimming', async () => {
      const sysMsg = makeMessage('You are a bot.', 'system');
      const messages = [
        sysMsg,
        ...Array.from({ length: 200 }, (_, i) =>
          makeMessage(`Message ${i} `.repeat(100)),
        ),
      ];
      const request = makeRequest({ messages });
      const result = await assembler.assemble(request);
      expect(result.messages[0].role).toBe('system');
    });
  });
});
