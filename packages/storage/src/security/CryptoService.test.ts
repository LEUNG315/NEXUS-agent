import { describe, it, expect } from 'vitest';
import { CryptoService } from './CryptoService.js';

describe('CryptoService', () => {
  const crypto = new CryptoService();

  describe('encrypt / decrypt', () => {
    it('roundtrips plaintext successfully', () => {
      const key = crypto.deriveKey('test-password', crypto.generateSalt());
      const { ciphertext, iv, tag } = crypto.encrypt('hello world', key);
      const decrypted = crypto.decrypt(ciphertext, key, iv, tag);
      expect(decrypted).toBe('hello world');
    });

    it('roundtrips empty string', () => {
      const key = crypto.deriveKey('pwd', crypto.generateSalt());
      const { ciphertext, iv, tag } = crypto.encrypt('', key);
      expect(crypto.decrypt(ciphertext, key, iv, tag)).toBe('');
    });

    it('roundtrips Unicode text', () => {
      const key = crypto.deriveKey('密码', crypto.generateSalt());
      const text = '你好世界 🌍 — 日本語テスト';
      const { ciphertext, iv, tag } = crypto.encrypt(text, key);
      expect(crypto.decrypt(ciphertext, key, iv, tag)).toBe(text);
    });

    it('roundtrips long text', () => {
      const key = crypto.deriveKey('pw', crypto.generateSalt());
      const text = 'x'.repeat(10000);
      const { ciphertext, iv, tag } = crypto.encrypt(text, key);
      expect(crypto.decrypt(ciphertext, key, iv, tag)).toBe(text);
    });

    it('produces different ciphertexts for same plaintext (random IV)', () => {
      const key = crypto.deriveKey('pw', crypto.generateSalt());
      const r1 = crypto.encrypt('same text', key);
      const r2 = crypto.encrypt('same text', key);
      expect(r1.ciphertext).not.toBe(r2.ciphertext);
      expect(r1.iv).not.toBe(r2.iv);
    });

    it('throws on wrong key', () => {
      const key1 = crypto.deriveKey('pw1', crypto.generateSalt());
      const key2 = crypto.deriveKey('pw2', crypto.generateSalt());
      const { ciphertext, iv, tag } = crypto.encrypt('secret', key1);
      expect(() => crypto.decrypt(ciphertext, key2, iv, tag)).toThrow();
    });

    it('throws on corrupted ciphertext', () => {
      const key = crypto.deriveKey('pw', crypto.generateSalt());
      const { ciphertext, iv, tag } = crypto.encrypt('secret', key);
      // Corrupt by flipping bits in the base64 decoded buffer
      const corrupted = Buffer.from(ciphertext, 'base64');
      corrupted[0] = corrupted[0] ^ 0xff;
      expect(() =>
        crypto.decrypt(corrupted.toString('base64'), key, iv, tag),
      ).toThrow();
    });

    it('throws on wrong tag', () => {
      const key = crypto.deriveKey('pw', crypto.generateSalt());
      const { ciphertext, iv } = crypto.encrypt('secret', key);
      const wrongTag = crypto.encrypt('other', key).tag;
      expect(() => crypto.decrypt(ciphertext, key, iv, wrongTag)).toThrow();
    });
  });

  describe('deriveKey', () => {
    it('produces 32-byte key', () => {
      const key = crypto.deriveKey('password', crypto.generateSalt());
      expect(key.length).toBe(32);
    });

    it('is deterministic for same password + salt', () => {
      const salt = crypto.generateSalt();
      const key1 = crypto.deriveKey('hello', salt);
      const key2 = crypto.deriveKey('hello', salt);
      expect(key1.equals(key2)).toBe(true);
    });

    it('produces different keys for different passwords', () => {
      const salt = crypto.generateSalt();
      const key1 = crypto.deriveKey('pass1', salt);
      const key2 = crypto.deriveKey('pass2', salt);
      expect(key1.equals(key2)).toBe(false);
    });

    it('produces different keys for different salts', () => {
      const key1 = crypto.deriveKey('pw', crypto.generateSalt());
      const key2 = crypto.deriveKey('pw', crypto.generateSalt());
      expect(key1.equals(key2)).toBe(false);
    });
  });

  describe('generateSalt', () => {
    it('produces 16-byte salt', () => {
      expect(crypto.generateSalt().length).toBe(16);
    });

    it('produces unique salts', () => {
      const salts = new Set(
        Array.from({ length: 100 }, () => crypto.generateSalt().toString('hex')),
      );
      expect(salts.size).toBe(100);
    });
  });

  describe('generateIV', () => {
    it('produces 12-byte IV', () => {
      expect(crypto.generateIV().length).toBe(12);
    });

    it('produces unique IVs', () => {
      const ivs = new Set(
        Array.from({ length: 100 }, () => crypto.generateIV().toString('hex')),
      );
      expect(ivs.size).toBe(100);
    });
  });
});
