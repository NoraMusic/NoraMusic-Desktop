import { lookup } from 'node:dns/promises';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import { Readable } from 'node:stream';
import ipaddr from 'ipaddr.js';
import { HostError } from '../runtime/hostError';

type OriginPolicy = (origin: string) => void;
export type RequestHeaderPolicy = 'default' | 'catalog' | 'lx';
type RequestOptions = {
  url: string;
  method?: 'GET' | 'HEAD' | 'POST';
  headers?: Record<string, string>;
  headerPolicy?: RequestHeaderPolicy;
  body?: string;
  signal?: AbortSignal;
  authorize: OriginPolicy;
};

const ALLOWED = new Set(['accept', 'authorization', 'content-type', 'if-none-match', 'origin', 'range', 'referer', 'user-agent']);
const LX_ALLOWED = new Set(['x-api-key', 'x-request-id']);
const FORWARD = new Set(['accept', 'range', 'user-agent']);
const RESPONSE_HEADERS = ['accept-ranges', 'content-length', 'content-range', 'content-type', 'etag'];

export class NetworkBroker {
  private active = 0;

  async request(options: RequestOptions): Promise<Response> {
    if (this.active >= 8) throw new HostError('UNKNOWN', '连接较多，请稍后重试。', true);
    this.active++;
    let releaseByStream = false;
    try {
      let url = httpsUrl(options.url);
      let headers = requestHeaders(options.headers, options.headerPolicy);
      let method = options.method ?? 'GET';
      let body = method === 'POST' ? options.body : undefined;
      const signal = AbortSignal.any([AbortSignal.timeout(method === 'POST' ? 12_000 : 10 * 60_000), ...(options.signal ? [options.signal] : [])]);
      for (let hop = 0; hop <= 4; hop++) {
        signal.throwIfAborted();
        options.authorize(url.origin);
        const pins = await withSignal(lookup(url.hostname, { all: true, verbatim: true }), AbortSignal.any([signal, AbortSignal.timeout(5_000)]));
        if (!pins.length || pins.some(({ address }) => !isPublicAddress(address))) {
          throw new HostError('UNKNOWN', '网络目标没有可用的公开地址。');
        }
        signal.throwIfAborted();
        options.authorize(url.origin);
        const response = await new Promise<import('node:http').IncomingMessage>((resolve, reject) => {
          const req = httpsRequest(url, {
            method, headers: { ...headers, 'accept-encoding': 'identity' },
            signal, agent: false,
            // Connect to the checked addresses. The URL still supplies the TLS identity.
            lookup: (_host, options, callback) => {
              if (options.all) callback(null, pins);
              else callback(null, pins[0].address, pins[0].family);
            },
          }, resolve);
          req.setTimeout(10_000, () => req.destroy(new Error('HTTPS timeout')));
          req.once('error', reject);
          req.end(body);
        });
        const status = response.statusCode ?? 502;
        if ([301, 302, 303, 307, 308].includes(status) && response.headers.location) {
          response.destroy();
          const next = httpsUrl(new URL(response.headers.location, url).href);
          if (next.origin !== url.origin) {
            if (method === 'POST' && status === 307 || method === 'POST' && status === 308) {
              throw new HostError('UNKNOWN', '请求正文不能转发至其他域。');
            }
            headers = Object.fromEntries(Object.entries(headers).filter(([key]) => FORWARD.has(key)));
          }
          if (status === 303 && method !== 'HEAD' || [301, 302].includes(status) && method === 'POST') {
            method = 'GET';
            body = undefined;
            delete headers['content-type'];
          }
          url = next;
          continue;
        }
        const projected = new Headers();
        for (const key of RESPONSE_HEADERS) {
          const value = response.headers[key];
          if (typeof value === 'string') projected.set(key, value);
        }
        if (status < 200 || status > 599) {
          response.destroy();
          throw new HostError('UNKNOWN', '上游返回无效的响应。', true);
        }
        if (method === 'HEAD' || [204, 205, 304].includes(status)) {
          response.resume();
          return new Response(null, { status, headers: projected });
        }
        const output = new Response(Readable.toWeb(response) as unknown as BodyInit, { status, headers: projected });
        releaseByStream = true;
        response.once('close', () => this.active--);
        return output;
      }
      throw new HostError('UNKNOWN', '网络请求重定向次数过多。', true);
    } finally {
      if (!releaseByStream) this.active--;
    }
  }
}

export function httpsUrl(value: string): URL {
  let url: URL;
  try { url = new URL(value); } catch { throw new HostError('UNKNOWN', '请输入有效的 HTTPS 地址。'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash || url.href.length > 4096
    || isIP(url.hostname.replace(/^\[|\]$/g, '')) || url.hostname.endsWith('.') || url.hostname.includes('*')) {
    throw new HostError('UNKNOWN', '仅支持公开域名上的默认端口 HTTPS 地址。');
  }
  return url;
}

export function lxMediaUrl(value: string): URL {
  // Some LX sources return an HTTP URL for a CDN that also serves HTTPS.
  return httpsUrl(value.replace(/^http:\/\//i, 'https://'));
}

function isPublicAddress(address: string): boolean {
  const parsed = ipaddr.parse(address);
  return parsed.kind() === 'ipv6'
    ? parsed.range() === 'unicast' && (parsed as ipaddr.IPv6).match(ipaddr.IPv6.parse('2000::'), 3)
    : parsed.range() === 'unicast';
}

export function requestHeaders(input: unknown, policy: RequestHeaderPolicy = 'default'): Record<string, string> {
  const result: Record<string, string> = Object.create(null);
  if (!input || typeof input !== 'object' || Array.isArray(input)) return result;
  for (const [name, value] of Object.entries(input).slice(0, 24)) {
    const key = name.toLowerCase();
    if (typeof value !== 'string' || value.length > 4096 || !/^[\x20-\x7e]+$/.test(value)) continue;
    if (ALLOWED.has(key) || policy === 'lx' && LX_ALLOWED.has(key)
      || policy === 'catalog' && key === 'x-router' && hostname(value)) result[key] = value;
  }
  return result;
}

export function hostname(value: string): boolean {
  return value.length <= 253 && /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,62}$/i.test(value);
}

export async function boundedBody(response: Response, limit: number): Promise<Buffer> {
  if (!response.body) return Buffer.alloc(0);
  const length = Number(response.headers.get('content-length'));
  if (length > limit) {
    await response.body.cancel().catch(() => {});
    throw new HostError('UNKNOWN', '网络响应超出大小限制。');
  }
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(chunks, size);
      size += value.length;
      if (size > limit) throw new HostError('UNKNOWN', '网络响应超出大小限制。');
      chunks.push(Buffer.from(value));
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function withSignal<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}
