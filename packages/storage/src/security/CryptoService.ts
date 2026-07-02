import { createCipheriv, createDecipheriv, pbkdf2Sync, randomBytes } from 'crypto';
import { DEFAULTS } from '@nexus-ai/shared';

export class CryptoService {
  encrypt(plaintext: string, key: Buffer): { ciphertext: string; iv: string; tag: string } {
    const iv = this.generateIV();
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return {
      ciphertext: encrypted.toString('base64'),
      iv: iv.toString('base64'),
      tag: tag.toString('base64'),
    };
  }

  decrypt(ciphertext: string, key: Buffer, iv: string, tag: string): string {
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64'));
    decipher.setAuthTag(Buffer.from(tag, 'base64'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(ciphertext, 'base64')),
      decipher.final(),
    ]);
    return decrypted.toString('utf8');
  }

  deriveKey(password: string, salt: Buffer): Buffer {
    return pbkdf2Sync(password, salt, DEFAULTS.VAULT_PBKDF2_ITERATIONS, DEFAULTS.VAULT_KEY_LENGTH, 'sha512');
  }

  generateSalt(): Buffer {
    return randomBytes(16);
  }

  generateIV(): Buffer {
    return randomBytes(12);
  }
}
