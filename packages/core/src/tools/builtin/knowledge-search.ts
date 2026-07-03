import type { ToolManifest, ToolResult } from '@nexus-ai/shared';

interface KnowledgeSearchEngine {
  search(query: string, topK?: number): Promise<Array<{
    documentId: string;
    documentTitle: string;
    chunkId: string;
    content: string;
    relevanceScore: number;
  }>>;
}

let knowledgeEngineGetter: (() => KnowledgeSearchEngine | null) | null = null;

export function setKnowledgeEngineGetter(getter: () => KnowledgeSearchEngine | null): void {
  knowledgeEngineGetter = getter;
}

// Lazy-import KnowledgeBus so the core package doesn't depend on @nexus-ai/rag at build time
let _busGetter: (() => any) | null = null;
export function setKnowledgeBusGetter(getter: () => any): void {
  _busGetter = getter;
}

function searchBus(query: string): Array<{ documentId: string; documentTitle: string; content: string; relevanceScore: number }> {
  try {
    const bus = _busGetter?.();
    if (!bus) return [];
    const results = bus.query({ contentContains: query, limit: 5 });
    return results.map((r: any) => ({
      documentId: r.id,
      documentTitle: `${r.tier} ${r.type}: ${r.content.slice(0, 80)}`,
      content: `${r.tier}/${r.type}: ${r.content}\nConditions: ${JSON.stringify(r.conditions)}\nTags: ${r.tags.join(', ')}\nOutcome: ${r.outcome}`,
      relevanceScore: r.hitCount / (Date.now() - r.lastHitAt + 1),
    }));
  } catch { return []; }
}

export const knowledgeSearchTool: ToolManifest = {
  definition: {
    name: 'knowledge-search',
    description:
      'Search the knowledge base for relevant information matching the query. Use this when you need to find information from imported documents.',
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'The search query string.',
        },
      },
      required: ['query'],
    },
    requiresConfirmation: false,
    timeout: 15_000,
  },
  permission: 'ask-user',
  handler: async (args: Record<string, unknown>): Promise<ToolResult> => {
    const query = String(args.query ?? '');

    if (!query.trim()) {
      return {
        toolCallId: '',
        output: '',
        error: 'Missing required argument: query',
      };
    }

    const engine = knowledgeEngineGetter?.() ?? null;

    if (!engine) {
      return {
        toolCallId: '',
        output: JSON.stringify({
          query,
          results: [],
          message: 'Knowledge base is not available. Import documents first.',
        }),
      };
    }

    try {
      const citations = await engine.search(query, 5);

      // Augment with KnowledgeBus results
      const busResults = searchBus(query);
      const allResults = [...citations.map((c) => ({
        documentId: c.documentId,
        documentTitle: c.documentTitle,
        content: c.content,
        relevanceScore: c.relevanceScore,
      })), ...busResults];

      if (allResults.length === 0) {
        return {
          toolCallId: '',
          output: JSON.stringify({
            query,
            results: [],
            message: 'No relevant documents found for the query.',
          }),
        };
      }

      return {
        toolCallId: '',
        output: JSON.stringify({ query, results: allResults.slice(0, 8) }),
      };
    } catch (err) {
      return {
        toolCallId: '',
        output: '',
        error: `Knowledge search failed: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  },
};
