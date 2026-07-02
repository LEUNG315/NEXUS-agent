export enum HarnessErrorCode {
  // Provider errors
  PROVIDER_NOT_FOUND = 'PROVIDER_NOT_FOUND',
  PROVIDER_DISABLED = 'PROVIDER_DISABLED',
  PROVIDER_AUTH_ERROR = 'PROVIDER_AUTH_ERROR',
  PROVIDER_RATE_LIMIT = 'PROVIDER_RATE_LIMIT',
  PROVIDER_TIMEOUT = 'PROVIDER_TIMEOUT',
  PROVIDER_API_ERROR = 'PROVIDER_API_ERROR',

  // Vault errors
  VAULT_LOCKED = 'VAULT_LOCKED',
  VAULT_WRONG_PASSWORD = 'VAULT_WRONG_PASSWORD',
  VAULT_CORRUPTED = 'VAULT_CORRUPTED',
  VAULT_NOT_FOUND = 'VAULT_NOT_FOUND',

  // Engine errors
  ENGINE_NO_PROVIDERS = 'ENGINE_NO_PROVIDERS',
  ENGINE_CONTEXT_TOO_LARGE = 'ENGINE_CONTEXT_TOO_LARGE',
  ENGINE_MAX_RETRIES_EXCEEDED = 'ENGINE_MAX_RETRIES_EXCEEDED',

  // Tool errors
  TOOL_NOT_FOUND = 'TOOL_NOT_FOUND',
  TOOL_PERMISSION_DENIED = 'TOOL_PERMISSION_DENIED',
  TOOL_EXECUTION_FAILED = 'TOOL_EXECUTION_FAILED',
  TOOL_TIMEOUT = 'TOOL_TIMEOUT',

  // Knowledge errors
  KNOWLEDGE_IMPORT_FAILED = 'KNOWLEDGE_IMPORT_FAILED',
  KNOWLEDGE_UNSUPPORTED_FORMAT = 'KNOWLEDGE_UNSUPPORTED_FORMAT',
  KNOWLEDGE_EMBEDDING_FAILED = 'KNOWLEDGE_EMBEDDING_FAILED',

  // Storage errors
  DB_CONNECTION_FAILED = 'DB_CONNECTION_FAILED',
  DB_MIGRATION_FAILED = 'DB_MIGRATION_FAILED',

  // General
  UNKNOWN = 'UNKNOWN',
  IPC_TIMEOUT = 'IPC_TIMEOUT',
}

export class HarnessError extends Error {
  public readonly code: HarnessErrorCode;
  public readonly statusCode: number;
  public readonly recoverable: boolean;

  constructor(
    code: HarnessErrorCode,
    message: string,
    options?: { statusCode?: number; recoverable?: boolean; cause?: Error },
  ) {
    super(message, { cause: options?.cause });
    this.name = 'HarnessError';
    this.code = code;
    this.statusCode = options?.statusCode ?? 500;
    this.recoverable = options?.recoverable ?? false;
  }
}
