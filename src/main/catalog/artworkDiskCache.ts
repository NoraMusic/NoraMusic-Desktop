import { randomUUID } from 'node:crypto';
import { mkdir, open, readdir, rename, stat, unlink, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export const MAX_IMAGE_BYTES = 1024 * 1024;
const MAX_HEADER_BYTES = 4096;
const MAX_CACHE_BYTES = 128 * 1024 * 1024;
const MAX_CACHE_FILES = 4096;
export const ARTWORK_TTL = 30 * 24 * 60 * 60_000;

interface CacheEntry {
  size: number;
  expiresAt: number;
  lastUsed: number;
}

export interface ArtworkData {
  bytes: Buffer;
  origins: readonly string[];
}

export class ArtworkDiskCache {
  private readonly entries = new Map<string, CacheEntry>();
  private size = 0;
  private ready = false;
  private pending = Promise.resolve();

  constructor(private readonly directory: string) {}

  read(key: string): Promise<(ArtworkData & { expiresAt: number }) | undefined> {
    return this.run(async () => {
      const entry = this.entries.get(key);
      if (!entry) return;
      if (entry.expiresAt > Date.now()) {
        try {
          const file = await open(this.path(key), 'r');
          try {
            const bytes = Buffer.alloc(entry.size);
            if ((await file.read(bytes, 0, bytes.length, 0)).bytesRead === bytes.length) {
              const headerEnd = bytes.indexOf(0x0a);
              if (headerEnd > 0 && headerEnd < MAX_HEADER_BYTES && bytes.length - headerEnd - 1 <= MAX_IMAGE_BYTES) {
                const origins: unknown = JSON.parse(bytes.toString('utf8', 0, headerEnd));
                if (Array.isArray(origins) && origins.length && origins.every((origin) => typeof origin === 'string')) {
                  entry.lastUsed = Date.now();
                  return { bytes: bytes.subarray(headerEnd + 1), origins, expiresAt: entry.expiresAt };
                }
              }
            }
          } finally { await file.close(); }
        } catch { /* Treat an unreadable entry as a miss. */ }
      }
      await this.remove(key);
    });
  }

  async write(key: string, { bytes, origins, expiresAt }: ArtworkData & { expiresAt: number }): Promise<void> {
    await this.run(async () => {
      const now = Date.now();
      if (!bytes.length || bytes.length > MAX_IMAGE_BYTES || expiresAt <= now) return;
      const header = Buffer.from(`${JSON.stringify(origins)}\n`);
      if (header.length > MAX_HEADER_BYTES) return;
      const temporary = join(this.directory, `${randomUUID()}.tmp`);
      try {
        await writeFile(temporary, Buffer.concat([header, bytes]), { flag: 'wx' });
        // Readers derive the expiry from mtime. Preserve shorter fallback lifetimes in the existing format.
        await utimes(temporary, now / 1000, (expiresAt - ARTWORK_TTL) / 1000);
        await rename(temporary, this.path(key));
      } finally { await unlink(temporary).catch(() => {}); }
      const size = header.length + bytes.length;
      this.size -= this.entries.get(key)?.size ?? 0;
      this.entries.set(key, { size, expiresAt, lastUsed: now });
      this.size += size;
      await this.trim();
    });
  }

  private path(key: string): string { return join(this.directory, `${key}.img`); }

  private run<T>(work: () => Promise<T>): Promise<T | undefined> {
    const next = this.pending.then(async () => {
      if (!this.ready) await this.load();
      return work();
    }).catch(() => undefined);
    this.pending = next.then(() => {});
    return next;
  }

  private async load(): Promise<void> {
    await mkdir(this.directory, { recursive: true });
    this.entries.clear();
    this.size = 0;
    const now = Date.now();
    for (const file of await readdir(this.directory, { withFileTypes: true })) {
      if (!file.isFile()) continue;
      if (/^[a-f\d-]{36}\.tmp$/.test(file.name)) await unlink(join(this.directory, file.name)).catch(() => {});
      const key = /^([a-f\d]{64})\.img$/.exec(file.name)?.[1];
      if (!key) continue;
      const info = await stat(this.path(key)).catch(() => undefined);
      if (!info) continue;
      const expiresAt = info.mtimeMs + ARTWORK_TTL;
      if (info.size < 1 || info.size > MAX_IMAGE_BYTES + MAX_HEADER_BYTES || expiresAt <= now) {
        await unlink(this.path(key)).catch(() => {});
        continue;
      }
      this.entries.set(key, { size: info.size, expiresAt, lastUsed: info.atimeMs });
      this.size += info.size;
    }
    await this.trim();
    this.ready = true;
  }

  private async trim(): Promise<void> {
    if (this.size <= MAX_CACHE_BYTES && this.entries.size <= MAX_CACHE_FILES) return;
    const oldest = [...this.entries].sort(([, a], [, b]) => a.lastUsed - b.lastUsed);
    for (const [key] of oldest) {
      if (this.size <= MAX_CACHE_BYTES && this.entries.size <= MAX_CACHE_FILES) break;
      await this.remove(key);
    }
  }

  private async remove(key: string): Promise<void> {
    this.size -= this.entries.get(key)?.size ?? 0;
    this.entries.delete(key);
    await unlink(this.path(key)).catch(() => {});
  }
}
