// @nexus-ai/rag — RAG + Knowledge Bus package
// Unified knowledge management with structured retrieval and 4-tier memory.

export { KnowledgeBus, getKnowledgeBus, setKnowledgeBus } from './KnowledgeBus.js';
export { parseFile, buildCallGraph, findDependencies } from './ASTParser.js';
export type { FunctionInfo, FileGraph } from './ASTParser.js';
export { atomizeDocument } from './FormulaAtomizer.js';
export type { FormulaAtom } from './FormulaAtomizer.js';
export { indexEvent, indexLesson, indexPolicy } from './KnowledgeIndexer.js';
export type { IndexerEvent } from './KnowledgeIndexer.js';
export { WorkingMemory } from './WorkingMemory.js';
export { ProjectMemory } from './ProjectMemory.js';
export { ExperienceMemory } from './ExperienceMemory.js';
export { ScientificKnowledge } from './ScientificKnowledge.js';
export type { KnowledgeEntry, KnowledgeQuery, KnowledgeStats, KnowledgeTier, KnowledgeType } from './types.js';
