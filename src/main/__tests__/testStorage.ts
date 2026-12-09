import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { DesktopStorage, StorageEntry } from '../library/storage';
import type { SecretCipher } from '../security/credentialStore';

export function remoteTestStorage() {
  const rows = new Map<string, StorageEntry>();
  const storage: DesktopStorage = {
    read: async <T,>(namespace: string) => [...rows.values()].filter((row) => row.namespace === namespace).map((row) => row.value as T),
    write: async (entries) => { for (const entry of entries) {
      const key = `${entry.namespace}:${entry.id}`;
      if (entry.value === undefined) rows.delete(key);
      else rows.set(key, structuredClone(entry));
    } },
  };
  return { storage, rows };
}

export function remoteTestCipher(available = true): SecretCipher {
  const key = randomBytes(32);
  return {
    available: async () => available,
    encrypt: async (value) => {
      const nonce = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, nonce);
      const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
      return Buffer.concat([nonce, cipher.getAuthTag(), encrypted]);
    },
    decrypt: async (input) => {
      const decipher = createDecipheriv('aes-256-gcm', key, input.subarray(0, 12));
      decipher.setAuthTag(input.subarray(12, 28));
      return { shouldReEncrypt: false, result: Buffer.concat([decipher.update(input.subarray(28)), decipher.final()]).toString('utf8') };
    },
  };
}

