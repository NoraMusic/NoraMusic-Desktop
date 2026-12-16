import { randomUUID } from 'node:crypto';
import { open } from 'node:fs/promises';
import { Readable } from 'node:stream';
import type { ReadableStream } from 'node:stream/web';
import { verifyLocalPath } from '../library/localFiles';
import { HostError } from '../runtime/hostError';

export interface FileMedia {
  kind: 'local'; root: string; path: string; mime: string;
  acquired?(): void;
  released?(): void;
  invalidate?(): Promise<void>;
}
export interface MediaCapture {
  stream(response: Response): Response['body'];
  release(): void;
}
export interface RemoteMedia {
  kind: 'remote';
  sourceId: string;
  expiresAt?: number;
  open(request: { method: 'GET' | 'HEAD'; range?: string; signal: AbortSignal }): Promise<Response>;
}
export type MediaDescriptor = FileMedia | RemoteMedia;

interface MediaLease {
  descriptor: MediaDescriptor;
  capture?: MediaCapture;
  abort: AbortController;
  error?: HostError;
  rangeUnsupported?: boolean;
}

export class MediaBroker {
  private readonly leases = new Map<string, MediaLease>();

  issue(descriptor: MediaDescriptor, capture?: MediaCapture): string {
    const token = randomUUID();
    this.leases.set(token, { descriptor, capture, abort: new AbortController() });
    if (descriptor.kind === 'local') descriptor.acquired?.();
    return `nora-media://audio/${token}`;
  }

  revoke(url: string | undefined): void {
    const token = mediaToken(url);
    if (!token) return;
    const lease = this.leases.get(token);
    if (lease) this.release(token, lease);
  }

  inUse(path: string): boolean {
    for (const { descriptor } of this.leases.values()) {
      if (descriptor.kind === 'local' && descriptor.path === path) return true;
    }
    return false;
  }

  private release(token: string, lease: MediaLease): void {
    this.leases.delete(token);
    lease.abort.abort();
    lease.capture?.release();
    if (lease.descriptor.kind === 'local') lease.descriptor.released?.();
  }

  revokeSource(sourceId: string): void {
    for (const [token, lease] of this.leases) {
      if (lease.descriptor.kind !== 'remote' || lease.descriptor.sourceId !== sourceId) continue;
      this.release(token, lease);
    }
  }

  failure(url: string | undefined): HostError | undefined {
    const token = mediaToken(url);
    return token ? this.leases.get(token)?.error : undefined;
  }

  supportsSeeking(url: string): boolean {
    const token = mediaToken(url);
    const lease = token ? this.leases.get(token) : undefined;
    return !!lease && !lease.rangeUnsupported;
  }

  async handle(request: Request): Promise<Response> {
    const response = await this.serve(request);
    response.headers.set('Access-Control-Allow-Origin', 'app://audio');
    return response;
  }

  private async serve(request: Request): Promise<Response> {
    const token = mediaToken(request.url);
    const lease = token && this.leases.get(token);
    if (!lease) return new Response(null, { status: 404 });
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } });
    }
    const signal = AbortSignal.any([request.signal, lease.abort.signal]);
    const rawRange = request.headers.get('range') ?? undefined;
    try {
      signal.throwIfAborted();
      const descriptor = lease.descriptor;
      if (descriptor.kind === 'local') return await openLocal(descriptor, request.method, rawRange, signal);
      if (descriptor.expiresAt !== undefined && descriptor.expiresAt <= Date.now()) {
        throw new HostError('MEDIA_EXPIRED', '播放地址已过期。', true);
      }
      if (rawRange && !/^bytes=(?:\d+-\d*|-\d+)$/.test(rawRange)) return new Response(null, { status: 416 });
      const remote = await descriptor.open({ method: request.method, range: rawRange, signal });
      if (remote.status === 401 || remote.status === 403) {
        await remote.body?.cancel().catch(() => {});
        throw new HostError('MEDIA_EXPIRED', '在线音频地址已失效。', true);
      }
      if (![200, 206, 416].includes(remote.status)) {
        await remote.body?.cancel().catch(() => {});
        throw new HostError('SOURCE_RESOLVE_FAILED', '上游音频暂时不可用。', true, 'chooseSource');
      }
      if (request.method === 'GET') {
        if (remote.status === 206) lease.rangeUnsupported = false;
        else if (remote.status === 200 && (rawRange || remote.headers.get('accept-ranges')?.trim().toLowerCase() === 'none')) {
          lease.rangeUnsupported = true;
        }
      }
      const headers = new Headers({ 'Cache-Control': 'no-store' });
      for (const key of ['accept-ranges', 'content-length', 'content-range', 'content-type']) {
        const value = remote.headers.get(key);
        if (value !== null) headers.set(key, value);
      }
      const body = request.method === 'GET' && lease.capture && (remote.status === 200 || remote.status === 206)
        ? lease.capture.stream(remote) : remote.body;
      return new Response(body, { status: remote.status, headers });
    } catch (error) {
      if (signal.aborted) return new Response(null, { status: 410 });
      lease.error = error instanceof HostError ? error
        : lease.descriptor.kind === 'local'
          ? new HostError('LOCAL_FILE_MISSING', '本地文件不可访问。', true, 'pickLocalFile')
          : new HostError('SOURCE_RESOLVE_FAILED', '无法读取在线音频。', true, 'chooseSource');
      return new Response(null, { status: lease.error.code === 'MEDIA_EXPIRED' ? 410 : 502 });
    }
  }
}

function mediaToken(value: string | undefined): string | undefined {
  if (!value) return;
  return /^nora-media:\/\/audio\/([a-f0-9-]{36})$/.exec(value)?.[1];
}

function byteRange(header: string, size: number): { start: number; end: number } | undefined {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!match || size <= 0) return;
  const [, first, last] = match;
  if (!first && !last) return;
  const from = first ? Number(first) : Math.max(0, size - Number(last));
  const to = first && last ? Math.min(size - 1, Number(last)) : size - 1;
  if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 0 || from > to || to >= size) return;
  return { start: from, end: to };
}

export async function openLocal(
  media: FileMedia,
  method: 'GET' | 'HEAD',
  range: string | undefined,
  signal: AbortSignal,
): Promise<Response> {
  const path = await verifyLocalPath(media.root, media.path);
  const file = await open(path, 'r');
  let streamOwnsFile = false;
  try {
    signal.throwIfAborted();
    const { size } = await file.stat();
    const segment = range === undefined ? undefined : byteRange(range, size);
    const headers = new Headers({
      'Content-Type': media.mime,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-store',
    });
    if (range && !segment) {
      headers.set('Content-Range', `bytes */${size}`);
      return new Response(null, { status: 416, headers });
    }
    const status = segment ? 206 : 200;
    headers.set('Content-Length', String(segment ? segment.end - segment.start + 1 : size));
    if (segment) headers.set('Content-Range', `bytes ${segment.start}-${segment.end}/${size}`);
    if (method === 'HEAD' || size === 0) return new Response(null, { status, headers });
    const stream = file.createReadStream({ ...segment, signal });
    streamOwnsFile = true;
    const body = Readable.toWeb(stream) as ReadableStream<Uint8Array>;
    return new Response(body as unknown as ReadableStreamBody, { status, headers });
  } finally {
    if (!streamOwnsFile) await file.close();
  }
}

type ReadableStreamBody = NonNullable<ConstructorParameters<typeof Response>[0]>;
