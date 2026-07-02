export const VERSION = '0.1.0';

export { getDatabase, getDb, closeDatabase } from './db/Database.js';
export { SessionRepository } from './db/repositories/SessionRepository.js';
export { MessageRepository } from './db/repositories/MessageRepository.js';
export { ProviderRepository } from './db/repositories/ProviderRepository.js';
export { CredentialRepository } from './db/repositories/CredentialRepository.js';
export { UsageRepository } from './db/repositories/UsageRepository.js';
export { CryptoService } from './security/CryptoService.js';
export { Vault } from './security/Vault.js';
export { MasterKey } from './security/MasterKey.js';
export { KeychainCache } from './security/KeychainCache.js';
export { PathResolver } from './files/PathResolver.js';
export { FileStore } from './files/FileStore.js';
