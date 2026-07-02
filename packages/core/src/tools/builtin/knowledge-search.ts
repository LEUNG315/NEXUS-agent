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

      if (citations.length === 0) {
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
        output: JSON.stringify({
          query,
          results: citations.map((c) => ({
            documentId: c.documentId,
            documentTitle: c.documentTitle,
            content: c.content,
            relevanceScore: c.relevanceScore,
          })),
        }),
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
