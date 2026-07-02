// KeychainCache — caches the vault master password using Electron safeStorage.
// Falls back to in-memory-only caching when running outside Electron (CLI/test).

let encryptedPassword: Buffer | null = null;
let plainPassword: string | null = null; // Non-Electron fallback (session-only)

function getSafeStorage() {
  try {
    // Dynamic require to avoid crashing in non-Electron environments
    const mod = eval('require')('electron');
    return mod.safeStorage as {
      isEncryptionAvailable(): boolean;
      encryptString(s: string): Buffer;
      decryptString(b: Buffer): string;
    } | null;
  } catch {
    return null;
  }
}

export class KeychainCache {
  private inElectron: boolean;

  constructor() {
    const ss = getSafeStorage();
    this.inElectron = !!ss && ss.isEncryptionAvailable();
  }

  isAvailable(): boolean {
    // Always "available" — in CLI mode it's session-only, in Electron it's OS-backed
    return true;
  }

  async cachePassword(password: string): Promise<void> {
    const ss = getSafeStorage();
    if (ss && ss.isEncryptionAvailable()) {
      encryptedPassword = ss.encryptString(password);
    } else {
      // Fallback: cache in memory only (session duration)
      plainPassword = password;
    }
  }

  async getCachedPassword(): Promise<string | null> {
    const ss = getSafeStorage();
    if (ss && ss.isEncryptionAvailable() && encryptedPassword) {
      try {
        return ss.decryptString(encryptedPassword);
      } catch {
        encryptedPassword = null;
        return null;
      }
    }
    return plainPassword;
  }

  async clearCache(): Promise<void> {
    encryptedPassword = null;
    plainPassword = null;
  }
}
