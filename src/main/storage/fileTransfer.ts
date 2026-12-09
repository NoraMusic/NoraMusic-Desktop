import { createWriteStream } from 'node:fs';
import { lstat, mkdir, open, realpath, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { isAbsolute, join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { HostError } from '../runtime/hostError';
import type { MediaDescriptor } from '../playback/mediaBroker';
import { openLocal } from '../playback/mediaBroker';

export const MAX_TRANSFER_BYTES = 1024 ** 3;

export async function validateDirectory(path: string, create = false): Promise<string> {
  if (!isAbsolute(path) || path.includes('\0') || /^\\\\[?.]\\/.test(path)) throw new HostError('UNKNOWN', '请输入有效的绝对目录路径。');
  if (create) await mkdir(path, { recursive: true, mode: 0o700 });
  const root = await realpath(path).catch(() => { throw new HostError('UNKNOWN', '该目录不存在或无法读取。'); });
  if (!(await lstat(root)).isDirectory()) throw new HostError('UNKNOWN', '请选择目录。');
  const probe = join(root, `.noramusic-check-${randomUUID()}`);
  const access = await open(probe, 'wx', 0o600).catch(() => { throw new HostError('UNKNOWN', '该目录不可写入。'); });
  await access.close();
  await unlink(probe);
  return root;
}

export async function transfer(media: MediaDescriptor, target: string, signal: AbortSignal, limit: number,
  progress?: (bytes: number, total: number | null) => void): Promise<{ bytes: number; mime: string }> {
  const response = media.kind === 'local' ? await openLocal(media, 'GET', undefined, signal) : await media.open({ method: 'GET', signal });
  if (response.status !== 200 || !response.body) {
    await response.body?.cancel();
    throw new HostError('UNKNOWN', `音频无法完整读取（${response.status}）。`, true);
  }
  const contentLength = Number(response.headers.get('content-length'));
  const total = contentLength > 0 && Number.isSafeInteger(contentLength) ? contentLength : null;
  const mime = (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
  if ((total && total > limit) || (mime && !/^(?:audio\/|application\/(?:octet-stream|ogg)|binary\/octet-stream|video\/mp4)/.test(mime))) {
    await response.body.cancel();
    throw new HostError('UNKNOWN', '上游返回的文件过大或不是音频。');
  }
  let bytes = 0;
  let last = 0;
  progress?.(bytes, total);
  const count = new Transform({ transform(chunk: Buffer, _encoding, done) {
    bytes += chunk.length;
    if (bytes > limit) return done(new HostError('UNKNOWN', '音频文件超过下载大小上限。'));
    const now = Date.now();
    if (now - last >= 400) { progress?.(bytes, total); last = now; }
    done(null, chunk);
  } });
  await pipeline(Readable.fromWeb(response.body as import('node:stream/web').ReadableStream), count, createWriteStream(target, { flags: 'wx', mode: 0o600 }), { signal });
  if (!bytes || total && bytes !== total) throw new HostError('UNKNOWN', '音频响应不完整。', true);
  progress?.(bytes, total ?? bytes);
  return { bytes, mime };
}

export async function sniffAudio(path: string): Promise<{ extension: string; mime: string }> {
  const file = await open(path, 'r');
  const header = Buffer.alloc(16);
  try { await file.read(header); } finally { await file.close(); }
  const tag = header.toString('ascii', 0, 4);
  if (tag === 'fLaC') return { extension: '.flac', mime: 'audio/flac' };
  if (tag === 'OggS') return { extension: '.ogg', mime: 'audio/ogg' };
  if (tag === 'RIFF' && header.toString('ascii', 8, 12) === 'WAVE') return { extension: '.wav', mime: 'audio/wav' };
  if (header.toString('ascii', 4, 8) === 'ftyp') return { extension: '.m4a', mime: 'audio/mp4' };
  if (header[0] === 0xff && (header[1] & 0xf6) === 0xf0) return { extension: '.aac', mime: 'audio/aac' };
  if (header.toString('ascii', 0, 3) === 'ID3' || header[0] === 0xff && (header[1] & 0xe0) === 0xe0) return { extension: '.mp3', mime: 'audio/mpeg' };
  throw new HostError('UNKNOWN', '无法识别下载的音频格式。');
}
