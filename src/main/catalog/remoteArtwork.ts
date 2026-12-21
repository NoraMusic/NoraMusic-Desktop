import type { ArtworkRef } from '../../shared';
import { NO_ARTWORK, type ArtworkSize } from '../../shared/playlistArtwork';
import { sha256 } from '../plugin/artifact';
import { boundedBody, hostname, httpsUrl, type NetworkBroker } from '../plugin/network';
import { ARTWORK_TTL, ArtworkDiskCache, MAX_IMAGE_BYTES, type ArtworkData } from './artworkDiskCache';
import { artworkVariant } from './artworkVariant';
import { catalogArtworkId } from './trackArtwork';

interface ArtworkLease {
  scope: string;
  url: URL;
  largeUrl?: string;
  cacheKey: string;
  lookup: boolean;
  lookupOrigins: Map<string, string>;
  json?: ArtworkJsonLookup;
  fallback?: URL;
  allows: (origin: string) => boolean;
  signal: AbortSignal;
  request?: Promise<ArtworkImage | undefined>;
  retryAt?: number;
}
interface ArtworkJsonLookup {
  path: string[];
  fields: string[];
  match?: { field: string; value: string };
  size?: number;
  userAgent?: string;
}
export interface ArtworkImage extends ArtworkData { mime: string; expiresAt: number }

export interface ArtworkSource {
  url: string;
  largeUrl?: string;
  lookup: boolean;
  lookupOrigins?: Record<string, string>;
}

const ACCEPT = 'image/png,image/jpeg,image/webp';
const PNG = Buffer.from('89504e470d0a1a0a', 'hex');
const MAX_JSON_BYTES = 256 * 1024;
const FALLBACK_TTL = 5 * 60_000;

export class RemoteArtwork {
  private readonly leases = new Map<string, ArtworkLease>();
  private readonly images = new Map<string, ArtworkImage>();
  private readonly pending: Array<() => void> = [];
  private readonly cache?: ArtworkDiskCache;
  private active = 0;
  private cacheGeneration = 0;

  constructor(private readonly network: NetworkBroker, directory?: string, changed?: () => void) {
    if (directory) this.cache = new ArtworkDiskCache(directory, changed);
  }

  get cacheBytes(): number { return this.cache?.bytes ?? 0; }
  get cacheError(): string | undefined { return this.cache?.error; }
  async initializeCache(): Promise<void> { await this.cache?.initialize(); }

  async clearCache(): Promise<void> {
    this.cacheGeneration++;
    this.images.clear();
    await this.cache?.clear();
  }

  issue(value: unknown, scope: string, signal: AbortSignal, allows: ArtworkLease['allows'], lookup = false, origins?: unknown): ArtworkRef {
    return this.issueWithSource(value, scope, signal, allows, lookup, origins)?.artwork ?? NO_ARTWORK;
  }

  issueWithSource(
    value: unknown, scope: string, signal: AbortSignal, allows: ArtworkLease['allows'], lookup = false, origins?: unknown,
    options?: { json: unknown; fallback: unknown } | { largeUrl: unknown },
  ):
    { artwork: ArtworkRef; source: ArtworkSource } | undefined {
    if (typeof value !== 'string' || signal.aborted) return;
    let url: URL;
    try { url = httpsUrl(value); } catch { return; }
    if (!allows(url.origin)) return;
    const lookupOrigins = readLookupOrigins(lookup ? origins : undefined, allows);
    const jsonOptions = options && 'json' in options ? options : undefined;
    const json = jsonOptions && readJsonLookup(jsonOptions.json);
    if (jsonOptions && (!lookup || !json)) return;
    let fallback: URL | undefined;
    if (typeof jsonOptions?.fallback === 'string') {
      try {
        const candidate = httpsUrl(jsonOptions.fallback);
        if (allows(candidate.origin)) fallback = candidate;
      } catch { /* Leave out an invalid fallback. */ }
    }
    let largeUrl: string | undefined;
    if (!lookup && options && 'largeUrl' in options && typeof options.largeUrl === 'string') {
      try {
        const candidate = httpsUrl(options.largeUrl);
        if (candidate.href !== url.href && allows(candidate.origin)) largeUrl = candidate.href;
      } catch { /* Keep the original artwork. */ }
    }
    const cacheParts: unknown[] = lookupOrigins.size ? [lookup, url.href, [...lookupOrigins].sort()] : [lookup, url.href];
    if (json) cacheParts.push(json, fallback?.href);
    const cacheKey = sha256(JSON.stringify(cacheParts));
    const id = sha256(JSON.stringify(largeUrl ? [scope, cacheKey, largeUrl] : [scope, cacheKey]));
    const lease = this.leases.get(id) ?? { scope, url, largeUrl, cacheKey, lookup, lookupOrigins, json, fallback, allows, signal };
    this.leases.delete(id);
    this.leases.set(id, lease);
    if (this.leases.size > 8192) {
      const earliest = this.leases.keys().next().value!;
      this.leases.delete(earliest);
      this.images.delete(earliest);
    }
    return {
      artwork: { kind: 'remote', url: `app://noramusic/catalog-art/${id}` },
      source: { url: url.href, lookup, ...(largeUrl && { largeUrl }), ...(lookupOrigins.size && { lookupOrigins: Object.fromEntries(lookupOrigins) }) },
    };
  }

  async read(id: string, { cacheOnly = false, size }: { cacheOnly?: boolean; size?: ArtworkSize } = {}): Promise<ArtworkImage | undefined> {
    const lease = this.leases.get(id);
    if (!lease || lease.signal.aborted || !lease.allows(lease.url.origin)) return;
    if (size && !lease.lookup) {
      const variant = lease.largeUrl ?? artworkVariant(lease.url, size);
      if (variant) {
        // Reuse the normal authorization, request coalescing and URL-based disk key.
        // A failed upgrade can still use the original cached thumbnail offline.
        const key = catalogArtworkId(this.issue(variant, lease.scope, lease.signal, lease.allows).url);
        const image = key && await this.read(key, { cacheOnly });
        if (image) return image;
        if (lease.signal.aborted || !lease.allows(lease.url.origin)) return;
      }
    }
    const cached = this.images.get(id);
    if (cached) {
      this.images.delete(id);
      if (cached.expiresAt > Date.now() && cached.origins.every(lease.allows)) {
        this.images.set(id, cached);
        return cached;
      }
    }
    if (cacheOnly) {
      const image = await this.loadCached(lease);
      if (this.leases.get(id) === lease) return image;
      return;
    }
    if (lease.request) return await lease.request;
    if ((lease.retryAt ?? 0) > Date.now()) return;
    const generation = this.cacheGeneration;
    lease.request = this.load(lease, generation).then((image) => {
      if (lease.signal.aborted || this.leases.get(id) !== lease) return;
      if (generation !== this.cacheGeneration) return image;
      if (!image) { lease.retryAt = Date.now() + 10_000; return; }
      this.images.set(id, image);
      if (this.images.size > 32) this.images.delete(this.images.keys().next().value!);
      return image;
    }).finally(() => { lease.request = undefined; });
    return await lease.request;
  }

  private async loadCached(lease: ArtworkLease): Promise<ArtworkImage | undefined> {
    const stored = await this.cache?.read(lease.cacheKey);
    if (lease.signal.aborted || !lease.allows(lease.url.origin)) return;
    if (stored?.origins.every(lease.allows)) {
      const mime = rasterType(stored.bytes);
      if (mime) return { ...stored, mime };
    }
  }

  private async load(lease: ArtworkLease, generation: number): Promise<ArtworkImage | undefined> {
    const cached = await this.loadCached(lease);
    if (cached) return cached;
    if (lease.signal.aborted) return;
    if (this.pending.length >= 96) return;
    const image = await this.enqueue(lease);
    if (image && !lease.signal.aborted && image.origins.every(lease.allows)) {
      if (generation === this.cacheGeneration) await this.cache?.write(lease.cacheKey, image);
      return image;
    }
  }

  private enqueue(lease: ArtworkLease): Promise<ArtworkImage | undefined> {
    return new Promise((resolve) => {
      const run = () => {
        this.active++;
        void this.download(lease).then(resolve).finally(() => { this.active--; this.pending.shift()?.(); });
      };
      if (this.active < 2) run();
      else this.pending.push(run);
    });
  }

  private async download(lease: ArtworkLease): Promise<ArtworkImage | undefined> {
    try {
      const signal = AbortSignal.any([lease.signal, AbortSignal.timeout(5000)]);
      const origins = new Set<string>();
      const authorize = (origin: string) => {
        if (!lease.allows(origin)) throw new Error('Artwork network origin is not authorized');
        origins.add(origin);
      };
      const readImage = async (url: URL, signal: AbortSignal, ttl: number) => {
        const response = await this.network.request({ url: url.href, headers: { accept: ACCEPT }, signal, authorize });
        if (!response.ok) { await response.body?.cancel(); return; }
        const bytes = await boundedBody(response, MAX_IMAGE_BYTES);
        signal.throwIfAborted();
        const mime = rasterType(bytes);
        if (mime) return { bytes, mime, origins: [...origins], expiresAt: Date.now() + ttl };
      };

      if (lease.json) {
        try {
          const primarySignal = lease.fallback ? AbortSignal.any([signal, AbortSignal.timeout(2500)]) : signal;
          const headers = { accept: 'application/json', ...(lease.json.userAgent && { 'user-agent': lease.json.userAgent }) };
          const response = await this.network.request({ url: lease.url.href, headers, signal: primarySignal, authorize });
          if (response.ok) {
            const body: unknown = JSON.parse((await boundedBody(response, MAX_JSON_BYTES)).toString('utf8'));
            const entry = jsonArtworkEntry(body, lease.json);
            for (const field of lease.json.fields) {
              const url = jsonArtworkUrl(jsonField(entry, field), lease.json.size, lease.lookupOrigins);
              if (!url || !lease.allows(url.origin)) continue;
              const image = await readImage(url, primarySignal, ARTWORK_TTL);
              if (image) return image;
            }
          } else {
            await response.body?.cancel();
          }
        } catch { /* The directory image is still available when the lookup fails. */ }
        if (lease.fallback) return await readImage(lease.fallback, signal, FALLBACK_TTL);
        return;
      }

      let url = lease.url;
      if (lease.lookup) {
        const response = await this.network.request({ url: url.href, headers: { accept: 'text/plain' }, signal, authorize });
        if (!response.ok) { await response.body?.cancel(); return; }
        const cover = (await boundedBody(response, 4096)).toString('utf8').trim();
        url = resolveCoverUrl(cover, lease.lookupOrigins);
      }
      return await readImage(url, signal, ARTWORK_TTL);
    } catch { /* The application protocol serves the default cover. */ }
  }
}

function readJsonLookup(value: unknown): ArtworkJsonLookup | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const { path, fields, match, size, userAgent } = value as Record<string, unknown>;
  const fieldName = /^[a-zA-Z0-9_]{1,40}$/;
  if (typeof path !== 'string' || path.length > 320) return;
  const parts = path.split('.');
  if (parts.length > 8 || !parts.every((part) => part === '*' || fieldName.test(part))) return;
  if (!Array.isArray(fields) || fields.length < 1 || fields.length > 4
    || !fields.every((field) => typeof field === 'string' && fieldName.test(field))) return;
  if (size !== undefined && (typeof size !== 'number' || !Number.isInteger(size) || size < 1 || size > 2048)) return;
  if (userAgent !== undefined && (typeof userAgent !== 'string' || !/^[\x20-\x7e]{1,256}$/.test(userAgent))) return;
  const lookup = { path: parts, fields, size, userAgent };
  if (match === undefined) return lookup;
  const field = jsonField(match, 'field');
  const expected = jsonField(match, 'value');
  if (typeof field !== 'string' || !fieldName.test(field) || typeof expected !== 'string' || expected.length > 160) return;
  return { ...lookup, match: { field, value: expected } };
}

function jsonField(value: unknown, key: string): unknown {
  return value && typeof value === 'object' && Object.hasOwn(value, key)
    ? (value as Record<string, unknown>)[key] : undefined;
}

function jsonArtworkEntry(body: unknown, { path, match }: ArtworkJsonLookup): unknown {
  let candidates = [body];
  for (const key of path) {
    candidates = key === '*'
      ? candidates.flatMap((item) => Array.isArray(item) ? item.slice(0, 32) : []).slice(0, 64)
      : candidates.map((item) => jsonField(item, key)).filter((item) => item != null);
  }
  return match ? candidates.find((item) => jsonField(item, match.field) === match.value) : candidates[0];
}

function jsonArtworkUrl(value: unknown, size: number | undefined, origins: Map<string, string>): URL | undefined {
  if (typeof value !== 'string' || value.length > 4096) return;
  const url = size === undefined ? value.trim() : value.trim().replace(/\{size\}/gi, String(size));
  try { return resolveCoverUrl(url, origins); } catch { return; }
}

function readLookupOrigins(value: unknown, allows: ArtworkLease['allows']): Map<string, string> {
  const origins = new Map<string, string>();
  if (!value || typeof value !== 'object' || Array.isArray(value)) return origins;
  for (const [host, origin] of Object.entries(value).slice(0, 16)) {
    if (!hostname(host) || typeof origin !== 'string') continue;
    try {
      const url = httpsUrl(origin);
      if (url.href === `${url.origin}/` && allows(url.origin)) origins.set(host.toLowerCase(), url.origin);
    } catch { /* Ignore invalid rewrite entries. */ }
  }
  return origins;
}

function resolveCoverUrl(value: string, origins: Map<string, string>): URL {
  const url = new URL(value.replace(/^\/\//, 'https://').replace(/^http:\/\//i, 'https://'));
  if (url.protocol !== 'https:' || url.username || url.password || url.hash) throw new Error('Invalid artwork URL');
  const origin = origins.get(url.hostname);
  return httpsUrl(origin ? `${origin}${url.pathname}${url.search}` : url.href);
}

export function rasterType(bytes: Buffer): string | undefined {
  if (bytes.length < 16) return;
  if (bytes.subarray(0, PNG.length).equals(PNG)) return 'image/png';
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
}
