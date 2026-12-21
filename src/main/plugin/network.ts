import { lookup } from 'node:dns/promises';
import { request as httpRequest, type IncomingMessage, type RequestOptions as HttpOptions } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP, type Socket } from 'node:net';
import { getCACertificates } from 'node:tls';
import type { LookupAddress } from 'node:dns';
import { Readable } from 'node:stream';
import ipaddr from 'ipaddr.js';
import { HostError } from '../runtime/hostError';
import { bareHost, DIRECT, openTunnel, type ProxyRoute } from './proxyTunnel';

type OriginPolicy = (origin: string) => void;
export type RequestHeaderPolicy = 'default' | 'catalog' | 'lx';
export interface NetworkRouting {
  trustSystemCert: boolean;
  routes(url: URL, signal: AbortSignal): Promise<ProxyRoute[]>;
}

export type RequestOptions = {
  url: string;
  method?: 'GET' | 'HEAD' | 'POST' | 'PUT' | 'DELETE';
  headers?: Record<string, string>;
  headerPolicy?: RequestHeaderPolicy;
  body?: string;
  signal?: AbortSignal;
  authorize: OriginPolicy;
  // Media playback has a separate URL shape while retaining the public network policy.
  endpoint?: 'configured' | 'media';
  followRedirects?: false;
  // null disables the total deadline; the socket inactivity timeout still applies.
  timeoutMs?: number | null;
  idleTimeoutMs?: number;
  routing?: NetworkRouting;
};

const ALLOWED = new Set(['accept', 'authorization', 'content-type', 'if-none-match', 'origin', 'range', 'referer', 'user-agent']);
const LX_ALLOWED = new Set(['x-api-key', 'x-request-id']);
const FORWARD = new Set(['accept', 'range', 'user-agent']);
const RESPONSE_HEADERS = ['accept-ranges', 'content-length', 'content-range', 'content-type', 'etag', 'retry-after'];

export class NetworkBroker {
  private active = 0;
  private routing?: () => NetworkRouting;

  configure(routing: () => NetworkRouting): void {
    this.routing = routing;
  }

  async prepareWebSocket(address: string, authorize: OriginPolicy, signal: AbortSignal) {
    // Accept the HTTP form to reuse cloud endpoint checks and keep credentials scoped.
    const url = configuredUrl(address);
    authorize(url.origin);
    const pins = await resolveTarget(url, 'configured', signal);
    const routing = this.routing?.();
    const ca = routing?.trustSystemCert ? systemCA() : undefined;
    const routes = routing ? await routing.routes(url, signal) : [DIRECT];
    signal.throwIfAborted();
    authorize(url.origin);
    const socket = await routedSocket(routes, pins, url, signal, ca);
    return {
      address: url.href.replace(/^http/, 'ws'),
      options: { ...connectionOptions(pins, socket), ca, rejectUnauthorized: true },
      close: () => socket?.destroy(),
    };
  }

  async request(options: RequestOptions): Promise<Response> {
    if (this.active >= 8) throw new HostError('UNKNOWN', '连接较多，请稍后重试。', true);
    this.active++;
    let releaseByStream = false;
    try {
      const parseUrl = options.endpoint === 'configured' ? configuredUrl
        : options.endpoint === 'media' ? mediaUrl : httpsUrl;
      let url = parseUrl(options.url);
      let headers = requestHeaders(options.headers, options.headerPolicy);
      let method = options.method ?? 'GET';
      let body = method === 'GET' || method === 'HEAD' ? undefined : options.body;
      const signals = options.signal ? [options.signal] : [];
      if (options.timeoutMs !== null) signals.push(AbortSignal.timeout(options.timeoutMs ?? (body ? 12_000 : 10 * 60_000)));
      const signal = AbortSignal.any(signals);
      const idleMs = options.idleTimeoutMs ?? options.timeoutMs ?? 10_000;
      const routing = options.routing ?? this.routing?.();
      const ca = routing?.trustSystemCert ? systemCA() : undefined;
      for (let hop = 0; hop <= 4; hop++) {
        signal.throwIfAborted();
        options.authorize(url.origin);
        const pins = await resolveTarget(url, options.endpoint, signal);
        const routes = url.protocol === 'http:' || !routing ? [DIRECT] : await routing.routes(url, signal);
        signal.throwIfAborted();
        options.authorize(url.origin);
        const socket = await routedSocket(routes, pins, url, signal, ca);
        let response: IncomingMessage;
        try {
          response = await requestOnce(url, method, body, headers, pins, socket, ca, signal, idleMs);
        } catch (error) {
          socket?.destroy();
          throw error;
        }
        const status = response.statusCode ?? 502;
        if ([301, 302, 303, 307, 308].includes(status) && response.headers.location) {
          response.destroy();
          if (options.followRedirects === false) throw new HostError('UNKNOWN', '配置的服务地址返回了重定向，请检查地址。');
          const next = parseUrl(new URL(response.headers.location, url).href);
          if (next.origin !== url.origin) {
            if (body !== undefined && !([301, 302, 303].includes(status) && method === 'POST' || status === 303 && method === 'PUT')) {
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
        if (response.closed) this.active--;
        else response.once('close', () => this.active--);
        return output;
      }
      throw new HostError('UNKNOWN', '网络请求重定向次数过多。', true);
    } finally {
      if (!releaseByStream) this.active--;
    }
  }
}

let cachedSystemCA: string[] | undefined;
function systemCA(): string[] {
  return cachedSystemCA ??= [...new Set([...getCACertificates('default'), ...getCACertificates('system')])];
}

async function resolveTarget(url: URL, policy: RequestOptions['endpoint'], signal: AbortSignal): Promise<LookupAddress[]> {
  const host = bareHost(url.hostname);
  const family = isIP(host);
  const pins = family ? [{ address: host, family }] : await withSignal(lookup(host, { all: true, verbatim: true }),
    AbortSignal.any([signal, AbortSignal.timeout(5_000)]));
  const permits = url.protocol === 'http:'
    ? isPrivateAddress
    : (address: string) => isPublicAddress(address) || (policy === 'configured' && isConfiguredAddress(address));
  const allowed = pins.filter(({ address }) => permits(address));
  if (!allowed.length) {
    throw new HostError('UNKNOWN', url.protocol === 'http:' ? 'HTTP 只可用于设备本机或局域网服务器。' : '网络目标没有可用的授权地址。');
  }
  return allowed;
}

async function routedSocket(routes: ProxyRoute[], pins: LookupAddress[], url: URL, signal: AbortSignal, ca?: string[]): Promise<Socket | undefined> {
  let last: unknown;
  const secure = url.protocol === 'https:';
  const port = Number(url.port || (secure ? 443 : 80));
  const tls = secure ? { hostname: bareHost(url.hostname), ca } : undefined;
  for (const route of routes) {
    if (route.kind === 'direct') return;
    for (const pin of pins.slice(0, 4)) {
      signal.throwIfAborted();
      try {
        return await openTunnel(route, pin, port, tls, AbortSignal.any([signal, AbortSignal.timeout(5_000)]), ca);
      } catch (error) {
        last = error;
        if (error instanceof HostError && /认证|用户名/.test(error.message)) throw error;
      }
    }
  }
  if (last instanceof HostError) throw last;
  throw networkFailure(last, '无法连接代理或通过代理建立安全连接。');
}

function requestOnce(url: URL, method: string, body: string | undefined, headers: Record<string, string>, pins: LookupAddress[],
  socket: Socket | undefined, ca: string[] | undefined, signal: AbortSignal, idleMs: number): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const request = url.protocol === 'https:' ? httpsRequest : httpRequest;
    let incoming: IncomingMessage | undefined;
    const req = request(url, {
      ...connectionOptions(pins, socket), method, headers: { ...headers, 'accept-encoding': 'identity',
        ...(body !== undefined && { 'content-length': String(Buffer.byteLength(body)) }) }, signal,
      ...(url.protocol === 'https:' ? { ca, rejectUnauthorized: true } : {}),
    }, (response) => { incoming = response; resolve(response); });
    req.setTimeout(idleMs, () => {
      const error = new DOMException('Request timed out', 'TimeoutError');
      incoming?.destroy(error);
      req.destroy(error);
    });
    req.once('error', reject);
    req.end(body);
  });
}

function connectionOptions(pins: LookupAddress[], socket?: Socket): HttpOptions {
  return socket ? { createConnection: () => socket } : {
    agent: false,
    // Use only the checked addresses. TLS still verifies the original hostname.
    lookup: (_host, options, callback) => {
      if (options.all) callback(null, pins);
      else callback(null, pins[0].address, pins[0].family);
    },
  };
}

export function configuredUrl(value: string): URL {
  let url: URL;
  try { url = new URL(value); } catch { throw new HostError('UNKNOWN', '请输入有效的服务地址。'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash || url.href.length > 4096
    || !url.hostname || url.hostname.endsWith('.') || url.hostname.includes('*')) throw new HostError('UNKNOWN', '请输入有效的 HTTP 或 HTTPS 服务地址。');
  return url;
}

export function configuredBase(value: string): string {
  const url = configuredUrl(value);
  if (url.search || /[?]/.test(url.href)) throw new HostError('UNKNOWN', '服务地址不能包含查询参数。');
  return url.href.replace(/\/+$/, '');
}

export function networkFailure(error: unknown, fallback = '无法连接服务，请检查地址和网络设置。'): HostError {
  if (error instanceof HostError) return error;
  const problem = error as { code?: string; name?: string; cause?: { name?: string } } | null;
  const code = problem?.code ?? '';
  if (problem?.name === 'TimeoutError' || problem?.cause?.name === 'TimeoutError' || code === 'ETIMEDOUT') return new HostError('UNKNOWN', '连接超时，请重试。', true);
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return new HostError('UNKNOWN', '无法解析服务或代理的主机名。', true);
  if (code === 'ECONNREFUSED') return new HostError('UNKNOWN', '服务或代理拒绝了连接。', true);
  if (/CERT|TLS|SELF_SIGNED|VERIFY_LEAF|ISSUER/.test(code)) return new HostError('UNKNOWN', 'TLS 证书验证失败，请检查服务器证书和系统信任设置。', true);
  return new HostError('UNKNOWN', fallback, true);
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

export function mediaUrl(value: string): URL {
  let url: URL;
  try { url = new URL(value.replace(/^http:\/\//i, 'https://')); }
  catch { throw new HostError('UNKNOWN', '请输入有效的 HTTPS 音频地址。'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.hash || url.href.length > 4096
    || url.hostname.endsWith('.') || url.hostname.includes('*')) {
    throw new HostError('UNKNOWN', '请输入有效的 HTTPS 音频地址。');
  }
  return url;
}

export function lxMediaUrl(value: string): URL {
  // Some LX sources return an HTTP URL for a CDN that also serves HTTPS.
  return mediaUrl(value);
}

const FAKE_IP_CIDR = ipaddr.parseCIDR('198.18.0.0/15');

function isFakeIpAddress(parsed: ipaddr.IPv4 | ipaddr.IPv6): boolean {
  return parsed.kind() === 'ipv4' && parsed.match(FAKE_IP_CIDR);
}

function isPublicAddress(address: string): boolean {
  const parsed = ipaddr.process(address);
  if (parsed.kind() === 'ipv6') {
    return parsed.range() === 'unicast' && parsed.match(ipaddr.IPv6.parse('2000::'), 3);
  }
  return parsed.range() === 'unicast' || isFakeIpAddress(parsed);
}

function isConfiguredAddress(address: string): boolean {
  const parsed = ipaddr.process(address);
  return parsed.range() !== 'unspecified' && parsed.range() !== 'multicast' && parsed.range() !== 'broadcast';
}

function isPrivateAddress(address: string): boolean {
  const parsed = ipaddr.process(address);
  return ['loopback', 'private', 'uniqueLocal'].includes(parsed.range());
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

export function withSignal<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}
