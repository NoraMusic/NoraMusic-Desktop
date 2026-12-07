import type { ArtworkRef } from '../../shared';
import { NO_ARTWORK } from '../library/libraryService';
import { sha256 } from '../plugin/artifact';
import { boundedBody, httpsUrl, type NetworkBroker } from '../plugin/network';

interface ArtworkLease {
  url: string;
  allows: (origin: string) => boolean;
  signal: AbortSignal;
  request?: Promise<Image | undefined>;
  retryAt?: number;
}
interface Image { bytes: Buffer; mime: string }

const MAX_IMAGE_BYTES = 1024 * 1024;
const ACCEPT = 'image/png,image/jpeg,image/webp';
const PNG = Buffer.from('89504e470d0a1a0a', 'hex');

export class RemoteArtwork {
  private readonly leases = new Map<string, ArtworkLease>();
  private readonly images = new Map<string, Image>();
  private readonly pending: Array<() => void> = [];
  private active = 0;

  constructor(private readonly network: NetworkBroker) {}

  issue(value: unknown, scope: string, signal: AbortSignal, allows: ArtworkLease['allows']): ArtworkRef {
    if (typeof value !== 'string' || signal.aborted) return NO_ARTWORK;
    let url: URL;
    try { url = httpsUrl(value); } catch { return NO_ARTWORK; }
    if (!allows(url.origin)) return NO_ARTWORK;
    const id = sha256(JSON.stringify([scope, url.href]));
    const lease = this.leases.get(id) ?? { url: url.href, allows, signal };
    this.leases.delete(id);
    this.leases.set(id, lease);
    if (this.leases.size > 512) {
      const earliest = this.leases.keys().next().value!;
      this.leases.delete(earliest);
      this.images.delete(earliest);
    }
    return { kind: 'remote', url: `app://noramusic/catalog-art/${id}` };
  }

  async read(id: string): Promise<Image | undefined> {
    const lease = this.leases.get(id);
    if (!lease || lease.signal.aborted) return;
    const cached = this.images.get(id);
    if (cached) {
      this.images.delete(id);
      this.images.set(id, cached);
      return cached;
    }
    if (lease.request) return await lease.request;
    if (this.pending.length >= 48 || (lease.retryAt ?? 0) > Date.now()) return;
    lease.request = this.enqueue(lease).then((image) => {
      if (lease.signal.aborted || this.leases.get(id) !== lease) return;
      if (!image) { lease.retryAt = Date.now() + 10_000; return; }
      this.images.set(id, image);
      if (this.images.size > 32) this.images.delete(this.images.keys().next().value!);
      return image;
    }).finally(() => { lease.request = undefined; });
    return await lease.request;
  }

  private enqueue(lease: ArtworkLease): Promise<Image | undefined> {
    return new Promise((resolve) => {
      const run = () => {
        this.active++;
        void this.download(lease).then(resolve).finally(() => { this.active--; this.pending.shift()?.(); });
      };
      if (this.active < 3) run();
      else this.pending.push(run);
    });
  }

  private async download(lease: ArtworkLease): Promise<Image | undefined> {
    try {
      const signal = AbortSignal.any([lease.signal, AbortSignal.timeout(2500)]);
      const response = await this.network.request({
        url: lease.url,
        headers: { accept: ACCEPT },
        signal,
        authorize: (origin) => {
          if (!lease.allows(origin)) throw new Error('Artwork network origin is not authorized');
        },
      });
      if (!response.ok) { await response.body?.cancel(); return; }
      const bytes = await boundedBody(response, MAX_IMAGE_BYTES);
      signal.throwIfAborted();
      const mime = rasterType(bytes);
      if (mime) return { bytes, mime };
    } catch { /* The application protocol serves the default cover. */ }
  }
}

function rasterType(bytes: Buffer): string | undefined {
  if (bytes.length < 16) return;
  if (bytes.subarray(0, PNG.length).equals(PNG)) return 'image/png';
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
}
