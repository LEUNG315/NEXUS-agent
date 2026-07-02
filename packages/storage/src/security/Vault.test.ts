import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { writeFileSync, unlinkSync, existsSync, mkdirSync } from 'fs';
import { resolve } from 'path';
import { tmpdir } from 'os';
import { Vault } from './Vault.js';
import { FileStore } from '../files/FileStore.js';
import { randomBytes } from 'crypto';

describe('Vault', () => {
  const testDir = resolve(tmpdir(), `vault-test-${randomBytes(4).toString('hex')}`);
  let vault: Vault;
  let fileStore: FileStore;

  beforeEach(() => {
    if (!existsSync(testDir)) mkdirSync(testDir, { recursive: true });
    // Create config subdirectory
    const configDir = resolve(testDir, 'config');
    if (!existsSync(configDir)) mkdirSync(configDir, { recursive: true });

    // Override vault path
    const vaultPath = resolve(testDir, 'config', 'vault.enc');
    fileStore = new FileStore();
    vault = new (class extends Vault {
      constructor() {
        super(fileStore);
        // Overwrite vaultPath to use temp directory
        (this as unknown as { vaultPath: string }).vaultPath = vaultPath;
      }
    })();
  });

  afterEach(() => {
    try {
      // Clean up test files
      const vaultPath = resolve(testDir, 'config', 'vault.enc');
      if (existsSync(vaultPath)) unlinkSync(vaultPath);
      const configDir = resolve(testDir, 'config');
      if (existsSync(configDir)) unlinkSync(configDir);
      if (existsSync(testDir)) unlinkSync(testDir);
    } catch {
      // ignore cleanup errors
    }
  });

  describe('unlock / lock', () => {
    it('is locked by default', () => {
      expect(vault.isLocked()).toBe(true);
    });

    it('unlocks with a new master password (first-time creation)', async () => {
      await vault.unlock('my-password');
      expect(vault.isLocked()).toBe(false);
    });

    it('locks after calling lock()', async () => {
      await vault.unlock('my-password');
      vault.lock();
      expect(vault.isLocked()).toBe(true);
    });

    it('persists vault across unlock/lock/unlock cycles', async () => {
      await vault.unlock('cycle-password');
      await vault.storeKey('cred-1', 'key-abc');
      vault.lock();

      await vault.unlock('cycle-password');
      expect(vault.getKey('cred-1')).toBe('key-abc');
    });

    it('throws on wrong password for existing vault', async () => {
      await vault.unlock('correct-password');
      await vault.storeKey('cred-1', 'secret');
      vault.lock();

      await expect(vault.unlock('wrong-password')).rejects.toThrow(
        'Incorrect master password',
      );
    });
  });

  describe('storeKey / getKey', () => {
    beforeEach(async () => {
      await vault.unlock('test-password');
    });

    it('stores and retrieves a key', async () => {
      await vault.storeKey('cred-openai', 'sk-test123');
      expect(vault.getKey('cred-openai')).toBe('sk-test123');
    });

    it('returns null for unknown credential', () => {
      expect(vault.getKey('nonexistent')).toBeNull();
    });

    it('stores multiple keys', async () => {
      await vault.storeKey('cred-1', 'key1');
      await vault.storeKey('cred-2', 'key2');
      expect(vault.getKey('cred-1')).toBe('key1');
      expect(vault.getKey('cred-2')).toBe('key2');
    });

    it('overwrites existing key for same credential', async () => {
      await vault.storeKey('cred-1', 'old-key');
      await vault.storeKey('cred-1', 'new-key');
      expect(vault.getKey('cred-1')).toBe('new-key');
    });

    it('throws when locked', () => {
      vault.lock();
      expect(() => vault.getKey('cred-1')).toThrow('Vault is locked');
    });

    it('throws when storing while locked', async () => {
      vault.lock();
      await expect(vault.storeKey('cred-1', 'key')).rejects.toThrow(
        'Vault is locked',
      );
    });
  });

  describe('getAllKeys', () => {
    it('returns all stored keys with labels', async () => {
      await vault.unlock('pw');
      await vault.storeKey('cred-1', 'key1');
      await vault.storeKey('cred-2', 'key2');

      const all = vault.getAllKeys();
      expect(all).toHaveLength(2);
      expect(all).toContainEqual({ credentialId: 'cred-1', label: 'cred-1' });
      expect(all).toContainEqual({ credentialId: 'cred-2', label: 'cred-2' });
    });

    it('returns empty array when no keys stored', async () => {
      await vault.unlock('pw');
      expect(vault.getAllKeys()).toEqual([]);
    });
  });

  describe('removeKey', () => {
    it('removes a stored key', async () => {
      await vault.unlock('pw');
      await vault.storeKey('cred-1', 'key');
      await vault.removeKey('cred-1');
      expect(vault.getKey('cred-1')).toBeNull();
    });

    it('does not throw when removing non-existent key', async () => {
      await vault.unlock('pw');
      await expect(vault.removeKey('nonexistent')).resolves.toBeUndefined();
    });
  });
});
