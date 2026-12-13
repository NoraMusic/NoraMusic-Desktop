import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdtemp, rmdir, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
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

export interface ShipHubDownload {
  url: string;
  fileName: string;
  sha256: string;
  maxBytes: number;
  sizeBytes?: number;
  mode?: number;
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
      const response = await this.readAsset(asset.url, signal, 'application/octet-stream');
      if (!response.body) throw new Error('Empty ShipHub download');
      const maximum = asset.sizeBytes ?? asset.maxBytes;
      if (Number(response.headers.get('content-length')) > maximum) {
        await response.body.cancel().catch(() => {});
        throw new ShipHubIntegrityError('下载文件大小与发布记录不符。');
      }
      const digest = createHash('sha256');
      let bytes = 0;
      let lastReport = 0;
      const measure = new Transform({
        transform(chunk: Buffer, _encoding, done) {
          bytes += chunk.length;
          if (bytes > maximum) return done(new ShipHubIntegrityError('下载文件大小与发布记录不符。'));
          digest.update(chunk);
          const now = Date.now();
          if (now - lastReport >= 100) {
            lastReport = now;
            progress?.(bytes);
          }
          done(null, chunk);
        },
      });
      await pipeline(
        Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]),
        measure, createWriteStream(path, { flags: 'wx', mode: asset.mode ?? 0o600 }),
        { signal },
      );
      progress?.(bytes);
      verifying?.();
      if (digest.digest('hex') !== asset.sha256) throw new ShipHubIntegrityError('下载文件 SHA256 校验失败。');
      if (!bytes || (asset.sizeBytes !== undefined && asset.sizeBytes !== bytes)) {
        throw new ShipHubIntegrityError('下载文件大小与发布记录不符。');
      }
      return { path, cleanup };
    } catch (error) {
      await cleanup();
      throw error;
    }
  }

  async readAsset(address: string, signal: AbortSignal, accept: string): Promise<Response> {
    const base = new URL(`${configuredBase(this.baseUrl)}/`);
    const url = configuredUrl(new URL(address, base).href);
    const configured = this.baseUrl !== SHIPHUB_BASE_URL && url.origin === base.origin;
    const response = await this.network.request({
      url: url.href, headers: { accept }, signal, endpoint: configured ? 'configured' : undefined,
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
    throw new HostError('UNKNOWN', `ShipHub 返回 HTTP ${response.status}。`, true);
  }
}
