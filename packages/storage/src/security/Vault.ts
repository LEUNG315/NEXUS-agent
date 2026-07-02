import { CryptoService } from './CryptoService.js';
import { MasterKey } from './MasterKey.js';
import { HarnessError, HarnessErrorCode } from '@nexus-ai/shared';
import type { FileStore } from '../files/FileStore.js';

interface VaultEntry {
  key: string;
  label: string;
}

interface VaultData {
  [credentialId: string]: VaultEntry;
}

export class Vault {
  private crypto = new CryptoService();
  private masterKey = new MasterKey();
  private data: VaultData = {};
  private vaultPath: string;

  constructor(private fileStore: FileStore) {
    this.vaultPath = '.nexus/config/vault.enc';
  }

  async unlock(masterPassword: string): Promise<void> {
    const exists = await this.fileStore.exists(this.vaultPath);

    if (!exists) {
      // First time: create new vault
      const salt = this.crypto.generateSalt();
      const key = this.crypto.deriveKey(masterPassword, salt);
      this.masterKey.setKey(key);
      this.masterKey.setSalt(salt);
      this.data = {};
      await this.persist();
      return;
    }

    const content = await this.fileStore.readFile(this.vaultPath);
    const envelope = JSON.parse(content);
    const salt = Buffer.from(envelope.salt, 'base64');
    const key = this.crypto.deriveKey(masterPassword, salt);

    try {
      const plaintext = this.crypto.decrypt(
        envelope.ciphertext,
        key,
        envelope.iv,
        envelope.tag,
      );
      this.data = JSON.parse(plaintext);
      this.masterKey.setKey(key);
      this.masterKey.setSalt(salt);
    } catch {
      throw new HarnessError(
        HarnessErrorCode.VAULT_WRONG_PASSWORD,
        'Incorrect master password',
        { statusCode: 401 },
      );
    }
  }

  lock(): void {
    this.masterKey.clear();
    this.data = {};
  }

  isLocked(): boolean {
    return !this.masterKey.isUnlocked();
  }

  async storeKey(credentialId: string, key: string): Promise<void> {
    this.ensureUnlocked();
    this.data[credentialId] = { key, label: credentialId };
    await this.persist();
  }

  /** Change the master password. Must be unlocked first. */
  async changePassword(newPassword: string): Promise<void> {
    this.ensureUnlocked();
    const salt = this.crypto.generateSalt();
    const newKey = this.crypto.deriveKey(newPassword, salt);
    this.masterKey.setKey(newKey);
    this.masterKey.setSalt(salt);
    await this.persist();
  }

  getKey(credentialId: string): string | null {
    this.ensureUnlocked();
    return this.data[credentialId]?.key ?? null;
  }

  getAllKeys(): Array<{ credentialId: string; label: string }> {
    this.ensureUnlocked();
    return Object.entries(this.data).map(([credentialId, entry]) => ({
      credentialId,
      label: entry.label,
    }));
  }

  async removeKey(credentialId: string): Promise<void> {
    this.ensureUnlocked();
    delete this.data[credentialId];
    await this.persist();
  }

  private ensureUnlocked(): void {
    if (this.isLocked()) {
      throw new HarnessError(
        HarnessErrorCode.VAULT_LOCKED,
        'Vault is locked. Unlock it first.',
        { statusCode: 403 },
      );
    }
  }

  private async persist(): Promise<void> {
    const key = this.masterKey.getKey();
    const salt = this.masterKey.getSalt();
    if (!key || !salt) throw new Error('Master key not available');

    const plaintext = JSON.stringify(this.data);
    const { ciphertext, iv, tag } = this.crypto.encrypt(plaintext, key);

    const envelope = {
      salt: salt.toString('base64'),
      ciphertext,
      iv,
      tag,
    };

    await this.fileStore.writeFile(this.vaultPath, JSON.stringify(envelope));
  }
}
