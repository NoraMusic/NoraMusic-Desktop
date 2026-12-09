import type { DesktopStorage } from '../library/storage';

export interface SecretCipher {
  available(): Promise<boolean>;
  encrypt(value: string): Promise<Buffer>;
  decrypt(value: Buffer): Promise<{ result: string; shouldReEncrypt: boolean }>;
}

type Slot = 'proxy' | 'ai' | 'cloud';
interface Secret { scope: string; value: string }
interface EncryptedRow { slot: Slot; blob: string }
const NAMESPACE = 'desktop-credentials';
const SLOTS = new Set<Slot>(['proxy', 'ai', 'cloud']);

export class CredentialStore {
  private entries = new Map<Slot, Secret & { persistent: boolean }>();
  private encrypted = new Map<Slot, string>();
  private writes: Promise<unknown> = Promise.resolve();

  constructor(private readonly storage: DesktopStorage, private readonly cipher: SecretCipher) {}

  async restore(): Promise<void> {
    for (const row of await this.storage.read<EncryptedRow>(NAMESPACE)) {
      if (SLOTS.has(row?.slot) && typeof row.blob === 'string' && row.blob.length <= 65_536) this.encrypted.set(row.slot, row.blob);
    }
  }

  async unlock(slot: Slot): Promise<void> {
    await this.serialize(async () => {
      const blob = this.encrypted.get(slot);
      if (!blob || this.entries.has(slot)) return;
      let decoded: Awaited<ReturnType<SecretCipher['decrypt']>>;
      let secret: Secret;
      try {
        if (!await this.cipher.available()) return;
        decoded = await this.cipher.decrypt(Buffer.from(blob, 'base64'));
        secret = JSON.parse(decoded.result) as Secret;
        if (!secret || typeof secret.scope !== 'string' || typeof secret.value !== 'string') return;
      } catch { return; }
      this.entries.set(slot, { ...secret, persistent: true });
      if (decoded.shouldReEncrypt) {
        try {
          const refreshed = await this.cipher.encrypt(JSON.stringify(secret));
          const next = refreshed.toString('base64');
          await this.storage.write([{ namespace: NAMESPACE, id: slot, value: { slot, blob: next } }]);
          this.encrypted.set(slot, next);
        } catch { /* Keep the existing encrypted record until the key is available. */ }
      }
    });
  }

  get(slot: Slot, scope: string): string | undefined {
    const entry = this.entries.get(slot);
    if (entry?.scope === scope) return entry.value;
  }

  isPersistent(slot: Slot, scope: string): boolean {
    const entry = this.entries.get(slot);
    return entry?.scope === scope && entry.persistent;
  }

  async set(slot: Slot, scope: string, value: string | null): Promise<void> {
    await this.serialize(async () => {
      let blob: string | undefined;
      if (value !== null) {
        try {
          if (await this.cipher.available()) blob = (await this.cipher.encrypt(JSON.stringify({ scope, value }))).toString('base64');
        } catch { /* A locked or unavailable keychain leaves a session-only value. */ }
      }
      if (blob || this.encrypted.has(slot)) {
        await this.storage.write([{ namespace: NAMESPACE, id: slot, value: blob ? { slot, blob } : undefined }]);
      }
      if (blob) this.encrypted.set(slot, blob);
      else this.encrypted.delete(slot);
      if (value === null) this.entries.delete(slot);
      else this.entries.set(slot, { scope, value, persistent: !!blob });
    });
  }

  private serialize<T>(work: () => Promise<T>): Promise<T> {
    const next = this.writes.then(work);
    this.writes = next.catch(() => {});
    return next;
  }
}
