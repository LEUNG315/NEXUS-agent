import { describe, it, expect } from 'vitest';
import { Router } from './Router.js';
import type { ProviderConnection, ChatRequest } from '@nexus-ai/shared';

function makeProvider(id: string, enabled = true): ProviderConnection {
  return {
    id,
    name: `Provider ${id}`,
    type: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    enabled,
    models: [
      {
        id: 'gpt-4o',
        name: 'GPT-4o',
        contextWindow: 128000,
        maxOutputTokens: 16384,
        supportsVision: true,
        supportsTools: true,
        tier: 'capable',
        pricing: { inputPer1k: 0.0025, outputPer1k: 0.01 },
      },
      {
        id: 'gpt-4o-mini',
        name: 'GPT-4o Mini',
        contextWindow: 128000,
        maxOutputTokens: 16384,
        supportsVision: true,
        supportsTools: true,
        tier: 'fast',
        pricing: { inputPer1k: 0.00015, outputPer1k: 0.0006 },
      },
      {
        id: 'claude-haiku',
        name: 'Claude Haiku',
        contextWindow: 200000,
        maxOutputTokens: 16384,
        supportsVision: true,
        supportsTools: true,
        tier: 'fast',
        pricing: { inputPer1k: 0.001, outputPer1k: 0.005 },
      },
    ],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

describe('Router', () => {
  const router = new Router();

  describe('selectProvider', () => {
    it('returns the matching enabled provider', () => {
      const p = makeProvider('openai-1');
      const result = router.selectProvider('openai-1', [p]);
      expect(result).toEqual(p);
    });

    it('throws when provider is not found', () => {
      expect(() => router.selectProvider('missing', [makeProvider('p1')])).toThrow(
        'Provider not found or disabled',
      );
    });

    it('throws when provider exists but is disabled', () => {
      const p = makeProvider('p1', false);
      expect(() => router.selectProvider('p1', [p])).toThrow(
        'Provider not found or disabled',
      );
    });

    it('throws when providers list is empty', () => {
      expect(() => router.selectProvider('p1', [])).toThrow(
        'Provider not found or disabled',
      );
    });
  });

  describe('selectModel — cheapest strategy', () => {
    it('selects the cheapest model', () => {
      router.setStrategy('cheapest');
      const p = makeProvider('p1');
      const result = router.selectModel(p);
      expect(result.model.id).toBe('gpt-4o-mini'); // cheapest at 0.00015+0.0006
    });
  });

  describe('selectModel — smart strategy', () => {
    it('uses fast model for simple greetings', () => {
      router.setStrategy('smart');
      const p = makeProvider('p1');
      const request: ChatRequest = {
        sessionId: 's1',
        messages: [
          { id: 'm1', sessionId: 's1', role: 'user', content: 'Hello, how are you?', createdAt: new Date().toISOString() },
        ],
        providerId: 'p1',
        modelId: 'gpt-4o',
      };
      const result = router.selectModel(p, request);
      expect(result.model.tier).toBe('fast');
    });

    it('uses capable model for complex analysis tasks', () => {
      router.setStrategy('smart');
      const p = makeProvider('p1');
      const request: ChatRequest = {
        sessionId: 's1',
        messages: [
          {
            id: 'm1', sessionId: 's1', role: 'user',
            content: 'Explain the architecture design trade-offs between microservices and monoliths. Analyze the implications for deployment, scaling, and team organization. Compare the costs and benefits.',
            createdAt: new Date().toISOString(),
          },
        ],
        providerId: 'p1',
        modelId: 'gpt-4o',
      };
      const result = router.selectModel(p, request);
      expect(result.model.tier).toBe('capable');
    });

    it('uses capable model for code-related queries', () => {
      router.setStrategy('smart');
      const p = makeProvider('p1');
      const request: ChatRequest = {
        sessionId: 's1',
        messages: [
          {
            id: 'm1', sessionId: 's1', role: 'user',
            content: 'Can you debug this code? ```\nfunction async fetchData() {\n  const data = await fetch(url);\n  return data;\n}\n```',
            createdAt: new Date().toISOString(),
          },
        ],
        providerId: 'p1',
        modelId: 'gpt-4o',
      };
      const result = router.selectModel(p, request);
      expect(result.model.tier).toBe('capable');
    });
  });

  describe('strategy management', () => {
    it('defaults to smart strategy', () => {
      const r = new Router();
      expect(r.getStrategy()).toBe('smart');
    });

    it('supports strategy switching', () => {
      const r = new Router();
      r.setStrategy('cheapest');
      expect(r.getStrategy()).toBe('cheapest');
      r.setStrategy('fastest');
      expect(r.getStrategy()).toBe('fastest');
      r.setStrategy('manual');
      expect(r.getStrategy()).toBe('manual');
    });
  });

  describe('estimateComplexity', () => {
    it('rates greetings as simple', () => {
      expect(router.estimateComplexity([{ role: 'user', content: 'Hi there!' }])).toBe('simple');
    });

    it('rates code analysis as complex', () => {
      expect(
        router.estimateComplexity([
          {
            role: 'user',
            content: '```typescript\nclass Foo {\n  bar() {}\n}\n```\nPlease review this code for bugs and suggest architectural improvements.',
          },
        ]),
      ).toBe('complex');
    });

    it('rates long analytical questions as moderate or complex', () => {
      const result = router.estimateComplexity([
        {
          role: 'user',
          content: 'Can you explain how TypeScript works? What are the key features? I want to understand it better.',
        },
      ]);
      expect(['moderate', 'complex']).toContain(result);
    });
  });
});
