import { createHash } from 'node:crypto';
import { mkdtemp, open, rmdir, unlink, type FileHandle } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { boundedBody, configuredBase, configuredUrl, type NetworkBroker } from '../plugin/network';
import { HostError } from '../runtime/hostError';

export const SHIPHUB_BASE_URL = 'https://shiphub.zabox.top';
export const SHIPHUB_APP_PATH = '/api/v1/apps/noramusic-desktop';

const platforms: Partial<Record<NodeJS.Platform, string>> = { win32: 'windows', darwin: 'macos', linux: 'linux' };
const architectures: Partial<Record<NodeJS.Architecture, string>> = { arm64: 'arm64', x64: 'x64', ia32: 'x86' };

export const shipHubPlatform = (platform: NodeJS.Platform) => platforms[platform];
export const shipHubArch = (architecture: NodeJS.Architecture) => architectures[architecture];
export const object = (value: unknown) =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

export const shipHubDigest = (value: unknown) =>
  typeof value === 'string' && /^[a-f\d]{64}$/i.test(value) ? value.toLowerCase() : undefined;

export const shipHubSize = (value: unknown, limit: number) =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= limit ? value : undefined;

export class ShipHubIntegrityError extends Error {}

class ShipHubHttpError extends HostError {
  constructor(readonly status: number, readonly retrySeconds?: number) {
    const wait = retrySeconds ? `${retrySeconds} 秒后` : '稍后';
    super('UNKNOWN', status === 429 ? `请求过于频繁，请${wait}重试。`
      : status === 503 ? `下载服务暂不可用，请${wait}重试。` : `ShipHub 返回 HTTP ${status}。`, true);
  }
}

function transient(error: unknown): boolean {
  if (error instanceof ShipHubHttpError) return [408, 502, 503, 504].includes(error.status);
  const problem = error as NodeJS.ErrnoException | undefined;
  return problem?.name === 'TimeoutError' || [
    'ECONNRESET', 'ECONNABORTED', 'EPIPE', 'ETIMEDOUT', 'EAI_AGAIN', 'ERR_STREAM_PREMATURE_CLOSE',
  ].includes(problem?.code ?? '');
}

async function downloadStream(response: Response, asset: ShipHubDownload, bytes: number, signal: AbortSignal) {
  const maximum = asset.sizeBytes ?? asset.maxBytes;
  const partial = response.status === 206;
  const length = response.headers.get('content-length');
  const range = response.headers.get('content-range');
  const remaining = partial ? maximum - bytes : maximum;
  const validRange = partial ? bytes > 0 && range === `bytes ${bytes}-${maximum - 1}/${maximum}`
    : response.status === 200 && range === null;
  const validLength = length === null || (asset.sizeBytes === undefined ? Number(length) <= remaining : Number(length) === remaining);
  if (!validRange || !validLength) {
    await response.body?.cancel().catch(() => {});
    throw new ShipHubIntegrityError('下载文件大小或续传范围与发布记录不符。');
  }
  if (!response.body) throw new ShipHubIntegrityError('下载文件为空。');
  return Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0], { signal });
}

async function writeChunk(file: FileHandle, chunk: Buffer, position: number) {
  for (let offset = 0; offset < chunk.length;) {
    const { bytesWritten } = await file.write(chunk, offset, chunk.length - offset, position + offset);
    if (!bytesWritten) throw new HostError('UNKNOWN', '无法写入下载文件。');
    offset += bytesWritten;
  }
}

export interface ShipHubDownload {
  url: string;
  fileName: string;
  sha256: string;
  maxBytes: number;
  sizeBytes?: number;
  mode?: number;
  resume?: { refreshUrl: (signal: AbortSignal) => Promise<string> };
}

export class ShipHubClient {
  readonly baseUrl: string;

  constructor(
    private readonly network: Pick<NetworkBroker, 'request'>,
    baseUrl = process.env.SHIPHUB_BASE_URL,
    private readonly temporaryDirectory = tmpdir(),
  ) {
    this.baseUrl = baseUrl?.trim().replace(/\/+$/, '') || SHIPHUB_BASE_URL;
  }

  async get(path: string, params: Record<string, string>, lifetime: AbortSignal): Promise<Record<string, unknown>> {
    const url = new URL(`${configuredBase(this.baseUrl)}${SHIPHUB_APP_PATH}${path}`);
    url.search = new URLSearchParams(params).toString();
    const signal = AbortSignal.any([lifetime, AbortSignal.timeout(8_000)]);
    const response = await this.network.request({
      url: url.href, headers: { accept: 'application/json' }, signal, authorize: () => {},
      endpoint: this.baseUrl === SHIPHUB_BASE_URL ? undefined : 'configured', followRedirects: false,
    });
    await this.requireSuccess(response);
    const bytes = await boundedBody(response, 2 * 1024 * 1024);
    const envelope = object(JSON.parse(bytes.toString('utf8')));
    const data = object(envelope?.data);
    if (envelope?.code !== 0 || !data) throw new Error('Invalid ShipHub response');
    return data;
  }

  async download(
    asset: ShipHubDownload, signal: AbortSignal,
    progress?: (downloadedBytes: number) => void, verifying?: () => void,
    retrying?: (message: string) => void,
  ): Promise<{ path: string; cleanup: () => Promise<void> }> {
    const dir = await mkdtemp(join(this.temporaryDirectory, 'noramusic-shiphub-'));
    const path = join(dir, asset.fileName);
    const cleanup = async () => {
      try { await unlink(path); } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
      await rmdir(dir);
    };

    try {
      const { bytes, digest } = await this.writeAsset(path, asset, signal, progress, retrying);
      progress?.(bytes);
      verifying?.();
      if (!bytes || (asset.sizeBytes !== undefined && asset.sizeBytes !== bytes)) {
        throw new ShipHubIntegrityError('下载文件大小与发布记录不符。');
      }
      if (digest.digest('hex') !== asset.sha256) throw new ShipHubIntegrityError('下载文件 SHA256 校验失败。');
      return { path, cleanup };
    } catch (error) {
      await cleanup();
      throw error;
    }
  }

  private async writeAsset(path: string, asset: ShipHubDownload, signal: AbortSignal,
    progress?: (bytes: number) => void, retrying?: (message: string) => void) {
    const file = await open(path, 'wx', asset.mode ?? 0o600);
    const maximum = asset.sizeBytes ?? asset.maxBytes;
    let digest = createHash('sha256');
    let bytes = 0;
    let lastReport = 0;
    let url = asset.url;
    let refreshed = false;
    let retries = 0;
    let warming = 0;
    let rateLimited = false;
    try {
      for (;;) {
        signal.throwIfAborted();
        try {
          const response = await this.readAsset(url, signal, 'application/octet-stream', asset.resume ? { offset: bytes } : undefined);
          const stream = await downloadStream(response, asset, bytes, signal);
          try {
            if (response.status === 200 && bytes) {
              // Some origins ignore Range and return the complete file.
              await file.truncate(0);
              digest = createHash('sha256');
              bytes = 0;
              progress?.(0);
            }
            for await (const chunk of stream) {
              if (bytes + chunk.length > maximum) throw new ShipHubIntegrityError('下载文件大小与发布记录不符。');
              // A new Range must start at the last committed byte, not the last network read.
              await writeChunk(file, chunk, bytes);
              digest.update(chunk);
              bytes += chunk.length;
              const now = Date.now();
              if (now - lastReport >= 100) {
                lastReport = now;
                progress?.(bytes);
              }
            }
          } finally { stream.destroy(); }
          return { bytes, digest };
        } catch (error) {
          signal.throwIfAborted();
          if (!asset.resume || bytes === maximum) throw error;
          if (error instanceof ShipHubHttpError && [403, 404, 410].includes(error.status) && !refreshed) {
            retrying?.('正在重新获取下载链接…');
            url = await asset.resume.refreshUrl(signal);
            refreshed = true;
          } else if (error instanceof ShipHubHttpError && error.retrySeconds && [429, 503].includes(error.status)) {
            // A cache refill runs in the background on ShipHub. Poll it separately
            // from transport retries and do not hammer the per-IP download limit.
            if (error.retrySeconds > 60) throw error;
            let seconds = error.retrySeconds;
            if (error.status === 429) {
              if (rateLimited) throw error;
              rateLimited = true;
              retrying?.(`下载请求过于频繁，${seconds} 秒后自动重试…`);
            } else {
              if (warming >= 8) throw error;
              seconds = Math.max(seconds, Math.min(10, 2 ** warming++));
              retrying?.(`服务器正在准备安装包，${seconds} 秒后自动重试…`);
            }
            await delay(seconds * 1000, undefined, { signal });
          } else {
            if (!transient(error) || retries >= 3) throw error;
            retrying?.(`下载中断，正在重连（${retries + 1}/3）…`);
            await delay(500 * 2 ** retries++, undefined, { signal });
          }
        }
      }
    } finally { await file.close(); }
  }

  async readAsset(address: string, signal: AbortSignal, accept: string, resume?: { offset: number }): Promise<Response> {
    const base = new URL(`${configuredBase(this.baseUrl)}/`);
    const url = configuredUrl(new URL(address, base).href);
    const configured = this.baseUrl !== SHIPHUB_BASE_URL && url.origin === base.origin;
    const response = await this.network.request({
      url: url.href, headers: { accept, ...(resume?.offset && { range: `bytes=${resume.offset}-` }) },
      signal, ...(resume && { timeoutMs: null, idleTimeoutMs: 60_000 }),
      endpoint: configured ? 'configured' : undefined,
      authorize: (origin) => {
        if (!(configured && origin === base.origin) && !origin.startsWith('https://')) {
          throw new Error('ShipHub downloads require HTTPS');
        }
      },
    });
    await this.requireSuccess(response);
    return response;
  }

  private async requireSuccess(response: Response): Promise<void> {
    if (response.ok) return;
    await response.body?.cancel().catch(() => {});
    const wait = response.headers.get('retry-after');
    throw new ShipHubHttpError(response.status, wait && /^\d{1,9}$/.test(wait) ? Number(wait) : undefined);
  }
}
