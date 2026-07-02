export class MasterKey {
  private key: Buffer | null = null;
  private salt: Buffer | null = null;

  setKey(key: Buffer): void {
    this.key = key;
  }

  getKey(): Buffer | null {
    return this.key;
  }

  setSalt(salt: Buffer): void {
    this.salt = salt;
  }

  getSalt(): Buffer | null {
    return this.salt;
  }

  clear(): void {
    this.key = null;
    this.salt = null;
  }

  isUnlocked(): boolean {
    return this.key !== null;
  }
}
