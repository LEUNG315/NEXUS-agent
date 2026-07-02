export const VERSION = '0.1.0';

// Memory
export { MemoryEngine } from './memory/MemoryEngine.js';
export { SessionMemory } from './memory/SessionMemory.js';
export { Summarizer } from './memory/Summarizer.js';
export { ProfileMemory } from './memory/ProfileMemory.js';
export { CrossSessionMemory } from './memory/CrossSessionMemory.js';
export { readSessionMemory, writeSessionMemory, updateSessionMemoryField, getSessionMemoryContext } from './memory/SessionMemoryFile.js';
export type { SessionMemory as SessionMemoryData } from './memory/SessionMemoryFile.js';

// Knowledge
export { KnowledgeEngine } from './knowledge/KnowledgeEngine.js';
export { DocumentImporter } from './knowledge/DocumentImporter.js';
export type { ImportedDocument } from './knowledge/DocumentImporter.js';
export { Chunker } from './knowledge/Chunker.js';
export { Embedder } from './knowledge/Embedder.js';
export type { EmbedderConfig } from './knowledge/Embedder.js';
export { LocalEmbedder } from './knowledge/LocalEmbedder.js';
export { createEmbedder, autoDetectMode } from './knowledge/EmbedderFactory.js';
export { VectorStore } from './knowledge/VectorStore.js';
export { Retriever } from './knowledge/Retriever.js';

// Skills
export { SkillEngine } from './skills/SkillEngine.js';
export { PromptLibrary } from './skills/PromptLibrary.js';
export { SkillGenerator } from './skills/SkillGenerator.js';
export { Recommender } from './skills/Recommender.js';
