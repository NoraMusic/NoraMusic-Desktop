import { randomUUID } from 'node:crypto';
import { open, realpath, rm, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import type { MediaCapture } from '../playback/mediaBroker';
import { MAX_TRANSFER_BYTES } from './fileTransfer';

interface Segment { start: number; end?: number; total?: number }

function segment(response: Response): Segment | undefined {
  const mime = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (mime && !/^(?:audio\/|application\/(?:octet-stream|ogg)|binary\/octet-stream|video\/mp4)/.test(mime)) return;
  const length = response.headers.get('content-length');
  const size = length === null ? undefined : Number(length);
  if (size !== undefined && (!Number.isSafeInteger(size) || size <= 0)) return;
  if (response.status === 200 && !response.headers.has('content-range')) return { start: 0, end: size, total: size };
  const range = /^bytes (\d+)-(\d+)\/(\d+)$/i.exec(response.headers.get('content-range') ?? '');
  if (response.status !== 206 || !range) return;
  const start = Number(range[1]), end = Number(range[2]) + 1, total = Number(range[3]);
  if (!Number.isSafeInteger(total) || start >= end || end > total || (size !== undefined && end - start !== size)) return;
  return { start, end, total };
}

/** One playback lease. Only the player initiates reads, including seeks. */
export class AudioCapture implements MediaCapture {
  private readonly path: string;
  private file?: FileHandle;
  private tail = Promise.resolve();
  private closing?: Promise<void>;
  private cancelled = false;
  private complete = false;
  private representation?: { total?: number; etag?: string };
  private covered: [number, number][] = [];
  private buffered = 0;

  constructor(private readonly root: string,
    private readonly commit: (path: string, bytes: number) => Promise<void>,
    private readonly failed: (error: unknown) => void,
    private readonly done: () => void) {
    this.path = join(root, `.nora-cache-${randomUUID()}.part`);
  }

  stream(response: Response): Response['body'] {
    const body = response.body;
    if (!body || this.closing || this.complete) return body;
    const part = segment(response);
    const etag = response.headers.get('etag');
    if (!part || (part.total ?? 0) > MAX_TRANSFER_BYTES ||
        (this.representation && part.total !== this.representation.total) ||
        (this.representation?.etag && etag && etag !== this.representation.etag)) {
      this.fail(new Error('Inconsistent audio response'));
      return body;
    }
    this.representation ??= { total: part.total };
    this.representation.etag ??= etag ?? undefined;
    let offset = part.start;
    return body.pipeThrough(new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
      transform: (chunk, controller) => {
        if (!this.closing && !this.complete && chunk.byteLength) {
          const at = offset;
          offset += chunk.byteLength;
          if (offset > (part.end ?? MAX_TRANSFER_BYTES)) this.fail(new Error('Oversized audio response'));
          else {
            // Copy before handing ownership to Chromium. Bound queued disk writes independently of playback.
            const data = Buffer.from(chunk);
            this.buffered += data.length;
            this.enqueue(() => this.write(data, at));
          }
        }
        controller.enqueue(chunk);
        if (this.buffered >= 2 * 1024 * 1024) return this.tail;
      },
      flush: () => {
        if (this.closing || this.complete) return;
        if (!offset || (part.end !== undefined && offset !== part.end)) {
          this.fail(new Error('Truncated audio response'));
          return;
        }
        this.enqueue(async () => {
          const total = part.total ?? offset;
          if (!this.file || this.covered.length !== 1 || this.covered[0][0] !== 0 || this.covered[0][1] !== total) return;
          this.complete = true;
          await this.file.close();
          this.file = undefined;
          if (!this.cancelled) await this.commit(this.path, total);
          this.release();
        });
      },
    }));
  }

  private async write(data: Buffer, at: number): Promise<void> {
    this.buffered -= data.length;
    if (!this.file) {
      if (await realpath(this.root) !== this.root) throw new Error('Cache directory changed');
      this.file = await open(this.path, 'wx', 0o600);
    }
    let written = 0;
    while (written < data.length) {
      const { bytesWritten } = await this.file.write(data, written, data.length - written, at + written);
      if (!bytesWritten) throw new Error('Short audio write');
      written += bytesWritten;
    }
    // A seek can cancel a response before flush. Keep its written prefix, never sparse holes.
    let i = 0;
    let start = at, end = at + written;
    while (i < this.covered.length && this.covered[i][1] < start) ++i;
    let next = i;
    while (next < this.covered.length && this.covered[next][0] <= end) {
      start = Math.min(start, this.covered[next][0]);
      end = Math.max(end, this.covered[next++][1]);
    }
    this.covered.splice(i, next - i, [start, end]);
  }

  private enqueue(work: () => Promise<void>): void {
    this.tail = this.tail.then(() => { if (!this.cancelled && !this.complete) return work(); })
      .catch(error => this.fail(error));
  }

  private fail(error: unknown): void {
    if (!this.cancelled) this.failed(error);
    void this.cancel();
  }

  cancel(): Promise<void> {
    this.cancelled = true;
    this.release();
    return this.closing!;
  }

  release(): void {
    this.closing ??= this.tail.then(async () => {
      await this.file?.close();
      if (await realpath(this.root).catch(() => '') === this.root) await rm(this.path, { force: true });
    }).catch(this.failed).finally(this.done);
  }
}
