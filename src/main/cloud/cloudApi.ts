import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import type { CloudAccount, CloudAvatar, CloudConnection } from '../../shared/cloud';
import { boundedBody, configuredBase, networkFailure, type NetworkBroker, type RequestOptions } from '../plugin/network';
import { HostError } from '../runtime/hostError';

export const CLOUD_ROUTES = {
  health: '/api/v1/health', capabilities: '/api/v1/capabilities', account: '/api/v1/account',
  avatar: '/api/v1/account/avatar',
  login: '/api/v1/auth/login', register: '/api/v1/auth/register', refresh: '/api/v1/auth/refresh', logout: '/api/v1/auth/logout',
  summary: '/api/v2/sync/summary', batch: '/api/v2/sync/batch', snapshot: '/api/v2/sync/snapshot',
  playlists: '/api/v1/playlists', playlistSnapshot: '/api/v1/sync/snapshot',
} as const;

const AVATAR_MIME = ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/bmp', 'image/avif', 'image/heif'];
const MAX_AVATAR_BYTES = 4 * 1024 * 1024;

const CLOUD_ERRORS: Readonly<Record<string, string>> = {
  AUTH_INVALID: '邮箱或密码有误。', AUTH_EXPIRED: '登录已过期，请重新登录。',
  ACCOUNT_EXISTS: '该邮箱已注册。', EMAIL_INVALID: '请输入有效的邮箱。', PASSWORD_WEAK: '密码长度需为 12 至 256 字节。',
  INVITE_CODE_INVALID: '邀请码无效。', INVITE_CODE_REQUIRED: '服务器要求填写邀请码。', REGISTRATION_UNAVAILABLE: '此服务器未开放注册。',
  RATE_LIMITED: '请求过多，请稍后重试。', SERVICE_UNAVAILABLE: '云服务器暂不可用。',
  SYNC_CURSOR_EXPIRED: '云端同步游标已过期。', SYNC_BATCH_TOO_LARGE: '本次同步的数据超过服务器限制。',
  SYNC_SNAPSHOT_TOO_LARGE: '服务器的云歌单快照超过大小限制。',
  VERSION_CONFLICT: '云歌单版本已变化。', NOT_FOUND: '云端资源不存在。',
};

export class CloudHttpError extends HostError {
  constructor(readonly status: number, readonly serverCode: string) {
    super('UNKNOWN', (Object.hasOwn(CLOUD_ERRORS, serverCode) ? CLOUD_ERRORS[serverCode] : undefined) ?? `云服务器返回 HTTP ${status}。`,
      status === 429 || status >= 500 && serverCode !== 'REGISTRATION_UNAVAILABLE');
  }
}

export interface SessionTokens { accessToken: string; refreshToken: string; expiresAt: string; refreshExpiresAt: string }
export interface CloudAvatarImage { bytes: Buffer; mime: string }

interface CloudRequest {
  method?: RequestOptions['method'];
  payload?: unknown;
  token?: string;
  signal?: AbortSignal;
}

export class CloudApi {
  constructor(private readonly broker: NetworkBroker) {}

  async probe(base: string, signal?: AbortSignal): Promise<CloudConnection> {
    const started = performance.now();
    const [health, capabilities] = await Promise.all([
      this.call(base, CLOUD_ROUTES.health, { signal }),
      this.call(base, CLOUD_ROUTES.capabilities, { signal }),
    ]);
    const service = object(health);
    const features = object(capabilities);
    if (service?.service !== 'noramusic' || features?.service !== 'noramusic'
      || service.apiVersion !== 'v1' || features.apiVersion !== service.apiVersion
      || typeof service.serverInstanceId !== 'string' || service.serverInstanceId.length > 128 || !service.serverInstanceId
      || service.serverInstanceId !== features.serverInstanceId) {
      throw new HostError('UNKNOWN', '该地址未返回兼容的 NoraMusic 服务信息。');
    }
    return { latencyMs: Math.round(performance.now() - started), serverInstanceId: service.serverInstanceId, apiVersion: service.apiVersion };
  }

  async call(base: string, path: string, options: CloudRequest = {}): Promise<unknown> {
    try {
      const response = await this.request(base, path, options, 'application/json', 18_000);
      if (response.status === 204) return;
      const size = response.ok && (path.startsWith('/api/v1/rooms/') || [CLOUD_ROUTES.snapshot, CLOUD_ROUTES.playlists, CLOUD_ROUTES.playlistSnapshot].some((route) => route === path))
        ? 16 * 1024 * 1024 : response.ok ? 1024 * 1024 : 32 * 1024;
      const bytes = await boundedBody(response, size);
      let envelope: Record<string, unknown> | undefined;
      try { envelope = object(JSON.parse(bytes.toString('utf8'))); } catch { /* An HTTP error may come from a reverse proxy. */ }
      if (!response.ok) {
        const code = object(envelope?.error)?.code;
        throw new CloudHttpError(response.status, typeof code === 'string' ? code : '');
      }
      if (!envelope || !Object.hasOwn(envelope, 'data')) throw badCloudResponse();
      return envelope.data;
    } catch (error) {
      if (options.signal?.aborted) throw options.signal.reason;
      throw networkFailure(error, '无法连接云服务器，请检查地址和网络设置。');
    }
  }

  async downloadAvatar(base: string, token: string, hash: string, signal: AbortSignal): Promise<CloudAvatarImage> {
    const response = await this.request(base, CLOUD_ROUTES.avatar, { token, signal }, AVATAR_MIME.join(', '), 8_000);
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new CloudHttpError(response.status, '');
    }
    const mime = response.headers.get('content-type');
    if (!mime || !AVATAR_MIME.includes(mime)) {
      await response.body?.cancel().catch(() => {});
      throw badCloudResponse();
    }
    const bytes = await boundedBody(response, MAX_AVATAR_BYTES);
    if (!bytes.length || createHash('sha256').update(bytes).digest('hex') !== hash) throw badCloudResponse();
    return { bytes, mime };
  }

  private request(base: string, path: string, options: CloudRequest, accept: string, timeoutMs: number): Promise<Response> {
    const origin = new URL(base).origin;
    return this.broker.request({
      url: base + path, method: options.method, endpoint: 'configured', followRedirects: false,
      signal: options.signal, timeoutMs,
      headers: {
        accept,
        ...(options.token && { authorization: `Bearer ${options.token}` }),
        ...(options.payload !== undefined && { 'content-type': 'application/json' }),
      },
      body: options.payload === undefined ? undefined : JSON.stringify(options.payload),
      authorize: (candidate) => { if (candidate !== origin) throw new HostError('UNKNOWN', '云服务器地址与当前配置不符。'); },
    });
  }
}

export function cloudBase(value: string): string {
  const base = configuredBase(value);
  // Users sometimes paste an API route root instead of the service root.
  return base.replace(/\/api\/v[12]$/, '');
}

export function parseAccount(value: unknown): CloudAccount {
  const row = object(value);
  if (typeof row?.id !== 'string' || !/^[\w-]{1,128}$/.test(row.id) || typeof row.email !== 'string' || row.email.length > 256
    || typeof row.nickname !== 'string' || row.nickname.length > 128) throw badCloudResponse();
  const avatar = parseAvatar(row.avatar);
  return { id: row.id, email: row.email, nickname: row.nickname, ...(avatar && { avatar }) };
}

function parseAvatar(value: unknown): CloudAvatar | undefined {
  const avatar = object(value);
  if (avatar?.kind === 'preset' && typeof avatar.presetId === 'string' && /^[a-z0-9_-]{1,64}$/.test(avatar.presetId)) {
    return { kind: 'preset', presetId: avatar.presetId };
  }
  if (avatar?.kind === 'custom' && typeof avatar.hash === 'string' && /^[a-f0-9]{64}$/.test(avatar.hash)) {
    return { kind: 'custom', hash: avatar.hash };
  }
}

export function parseTokens(value: unknown): SessionTokens {
  const row = object(value);
  if (!row || typeof row.accessToken !== 'string' || typeof row.refreshToken !== 'string'
    || !/^[\w-]{16,1024}$/.test(row.accessToken) || !/^[\w-]{16,1024}$/.test(row.refreshToken)
    || typeof row.expiresAt !== 'string' || !Number.isFinite(Date.parse(row.expiresAt))
    || typeof row.refreshExpiresAt !== 'string' || !Number.isFinite(Date.parse(row.refreshExpiresAt))) throw badCloudResponse();
  return { accessToken: row.accessToken, refreshToken: row.refreshToken, expiresAt: row.expiresAt, refreshExpiresAt: row.refreshExpiresAt };
}

export function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}
export function badCloudResponse(): HostError { return new HostError('UNKNOWN', '云服务器返回了无效或不兼容的数据。'); }
