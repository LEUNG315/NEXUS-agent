// ScientificKnowledge — L4 permanent knowledge. Formulas, literature citations,
// textbook-level facts. Graph-based relationships via KnowledgeBus tag ontology.

import { getKnowledgeBus } from '../KnowledgeBus.js';
import { atomizeDocument } from '../FormulaAtomizer.js';
import type { FormulaAtom } from '../FormulaAtomizer.js';
import type { KnowledgeEntry } from '../types.js';

export class ScientificKnowledge {
  /** Index a scientific document: atomize formulas and store them. */
  indexDocument(content: string, sourceRef: string, domain?: string): { formulas: FormulaAtom[]; entry: KnowledgeEntry } {
    const formulas = atomizeDocument(content, sourceRef);

    // Store each formula as an L4 entry
    for (const f of formulas) {
      getKnowledgeBus().ingest({
        tier: 'L4',
        type: 'formula',
        conditions: {
          domain: domain ?? f.metadata.domain,
          displayMode: f.displayMode,
        },
        actions: [],
        outcome: 'success',
        content: `Formula: ${f.formula}\nContext: ${f.context.slice(0, 200)}\nSymbols: ${f.metadata.symbols.join(', ')}`,
        sourceRef,
        embedding: null,
        tags: ['formula', domain ?? f.metadata.domain, f.displayMode, ...f.metadata.symbols],
        ttl: null,
      });
    }

    // Also store the full document as one entry for reference
    const entry = getKnowledgeBus().ingest({
      tier: 'L4',
      type: 'memory',
      conditions: { domain: domain ?? 'general', type: 'document' },
      actions: [],
      outcome: 'success',
      content: content.slice(0, 5000),
      sourceRef,
      embedding: null,
      tags: ['document', domain ?? 'general'],
      ttl: null,
    });

    return { formulas, entry };
  }

  /** Search formulas by symbol name or domain. */
  searchFormulas(query: string, domain?: string, limit = 10): KnowledgeEntry[] {
    return getKnowledgeBus().query({
      tier: 'L4',
      type: 'formula',
      tags: domain ? ['formula', domain] : ['formula'],
      contentContains: query,
      limit,
    });
  }

  /** Search all L4 knowledge. */
  search(query: string, domain?: string, limit = 10): KnowledgeEntry[] {
    return getKnowledgeBus().query({
      tier: 'L4',
      tags: domain ? [domain] : undefined,
      contentContains: query,
      limit,
    });
  }
}
