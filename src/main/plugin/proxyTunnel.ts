import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { createConnection, isIP, type Socket } from 'node:net';
import { checkServerIdentity, connect as tlsConnect } from 'node:tls';
import type { LookupAddress } from 'node:dns';
import ipaddr from 'ipaddr.js';
import { HostError } from '../runtime/hostError';

export type ProxyRoute = { kind: 'direct' } | {
  kind: 'http' | 'https' | 'socks5'; host: string; port: number; user?: string; password?: string;
};
export const DIRECT: ProxyRoute = { kind: 'direct' };
export const bareHost = (host: string): string => host.replace(/^\[|\]$/g, '');

export function proxyAddress(value: string, port: string, mode: 'http' | 'socks5'): Omit<Exclude<ProxyRoute, { kind: 'direct' }>, 'user' | 'password'> {
  const kind = value.startsWith('https://') && mode === 'http' ? 'https' : mode;
  const address = mode === 'http' ? value.replace(/^https?:\/\//, '') : value.replace(/^socks5:\/\//, '');
  const host = bareHost(address);
  if ((!isIP(host) && !/^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/i.test(host))
    || !/^\d{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65_535) {
    throw new HostError('UNKNOWN', '请输入有效的代理主机和端口。');
  }
  return { kind, host: host.toLowerCase(), port: Number(port) };
}

export function systemProxyRoutes(pac: string): ProxyRoute[] {
  return pac.split(';').map((result) => result.trim()).flatMap<ProxyRoute>((result) => {
    if (/^DIRECT$/i.test(result)) return [DIRECT];
    const match = /^(PROXY|HTTPS?|SOCKS5)\s+(\[[^\]]+\]|[^:\s]+):(\d+)$/i.exec(result);
    if (!match) return [];
    const protocol = match[1].toUpperCase();
    try {
      return [proxyAddress(`${protocol === 'HTTPS' ? 'https://' : ''}${match[2]}`, match[3], protocol === 'SOCKS5' ? 'socks5' : 'http')];
    } catch { return []; }
  }).slice(0, 8);
}

export async function openTunnel(route: Exclude<ProxyRoute, { kind: 'direct' }>, target: LookupAddress, port: number,
  tls: { hostname: string; ca?: string[] } | undefined, signal: AbortSignal, ca?: string[]): Promise<Socket> {
  signal.throwIfAborted();
  const socket = route.kind === 'socks5' ? await socksConnect(route, target, port, signal) : await httpConnect(route, target, port, signal, ca);
  if (signal.aborted) { socket.destroy(); signal.throwIfAborted(); }
  if (!tls) return socket;
  const secure = tlsConnect({
    socket, host: tls.hostname, ...(isIP(tls.hostname) ? {} : { servername: tls.hostname }),
    ca: tls.ca, rejectUnauthorized: true,
    checkServerIdentity: (_host, cert) => checkServerIdentity(tls.hostname, cert),
  });
  try {
    await waitForSocket(secure, 'secureConnect', signal);
    return secure;
  } catch (error) {
    secure.destroy();
    throw error;
  }
}

function httpConnect(route: Exclude<ProxyRoute, { kind: 'direct' }>, target: LookupAddress, port: number,
  signal: AbortSignal, ca?: string[]): Promise<Socket> {
  const authority = `${target.family === 6 ? `[${target.address}]` : target.address}:${port}`;
  const auth = route.user !== undefined ? `Basic ${Buffer.from(`${route.user}:${route.password ?? ''}`).toString('base64')}` : undefined;
  return new Promise((resolve, reject) => {
    const send = route.kind === 'https' ? httpsRequest : httpRequest;
    const req = send({ hostname: route.host, port: route.port, method: 'CONNECT', path: authority, agent: false,
      ...(route.kind === 'https' ? { ca, rejectUnauthorized: true } : {}), signal,
      headers: { host: authority, ...(auth ? { 'proxy-authorization': auth } : {}) },
    });
    req.once('connect', (response, socket, head) => {
      if (response.statusCode === 200 && !head.length) { resolve(socket); return; }
      socket.destroy();
      reject(proxyError(response.statusCode === 407 ? '代理拒绝连接，请检查认证信息。' : `代理未建立隧道（HTTP ${response.statusCode ?? 502}）。`));
    });
    req.once('error', reject);
    req.end();
  });
}

async function socksConnect(route: Exclude<ProxyRoute, { kind: 'direct' }>, target: LookupAddress, port: number, signal: AbortSignal): Promise<Socket> {
  const socket = createConnection({ host: route.host, port: route.port });
  // Protocol reads have their own error listeners. Keep the gap between reads safe as well.
  socket.on('error', ignoreSocketError);
  try {
    await waitForSocket(socket, 'connect', signal);
    const requiresAuth = route.user !== undefined;
    socket.write(Buffer.from([5, 1, requiresAuth ? 2 : 0]));
    const selection = await readExactly(socket, 2, signal);
    if (selection[0] !== 5 || selection[1] !== (requiresAuth ? 2 : 0)) throw proxyError('SOCKS5 代理不支持所选认证方式。');
    if (requiresAuth) {
      const user = Buffer.from(route.user!);
      const password = Buffer.from(route.password ?? '');
      if (!user.length || user.length > 255 || !password.length || password.length > 255) throw proxyError('SOCKS5 用户名和密码须为 1 至 255 字节。');
      socket.write(Buffer.concat([Buffer.from([1, user.length]), user, Buffer.from([password.length]), password]));
      const status = await readExactly(socket, 2, signal);
      if (status[0] !== 1 || status[1] !== 0) throw proxyError('SOCKS5 代理认证失败。');
    }
    const address = ipaddr.parse(target.address).toByteArray();
    socket.write(Buffer.from([5, 1, 0, target.family === 6 ? 4 : 1, ...address, port >> 8, port & 255]));
    const reply = await readExactly(socket, 4, signal);
    if (reply[0] !== 5 || reply[1] !== 0 || reply[2] !== 0) throw proxyError(`SOCKS5 代理未连接目标（${reply[1]}）。`);
    const lengths = { 1: 4, 4: 16 } as Record<number, number>;
    const length = reply[3] === 3 ? (await readExactly(socket, 1, signal))[0] : lengths[reply[3]];
    if (!length) throw proxyError('SOCKS5 地址响应无效。');
    await readExactly(socket, length + 2, signal);
    return socket;
  } catch (error) {
    socket.destroy();
    throw error;
  }
}

function ignoreSocketError(): void {}

function waitForSocket(socket: Socket, event: 'connect' | 'secureConnect', signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const ready = () => finish();
    const close = () => finish(proxyError('代理连接提前关闭。'));
    const abort = () => finish(signal.reason);
    const finish = (error?: unknown) => {
      socket.off(event, ready).off('error', finish).off('close', close);
      signal.removeEventListener('abort', abort);
      if (error === undefined) resolve();
      else reject(error);
    };
    socket.once(event, ready).once('error', finish).once('close', close);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
  });
}

function readExactly(socket: Socket, size: number, signal: AbortSignal): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const read = () => {
      const bytes = socket.read(size) as Buffer | null;
      if (!bytes) return;
      clean();
      resolve(bytes);
    };
    const close = () => fail(proxyError('SOCKS5 连接提前关闭。'));
    const abort = () => fail(signal.reason);
    const fail = (error: unknown) => { clean(); reject(error); };
    const clean = () => {
      socket.off('readable', read).off('close', close).off('end', close).off('error', fail);
      signal.removeEventListener('abort', abort);
    };
    socket.on('readable', read).once('close', close).once('end', close).once('error', fail);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    else if (socket.destroyed || socket.readableEnded) close();
    else read();
  });
}

function proxyError(message: string): HostError { return new HostError('UNKNOWN', message, true); }
