import { randomUUID } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { networkInterfaces } from 'node:os';
import { isIPv4 } from 'node:net';
import ipaddr from 'ipaddr.js';
import type { DlnaSnapshot, PlayerSnapshot } from '../../shared';
import { boundedBody } from '../plugin/network';
import { HostError } from '../runtime/hostError';
import type { MediaBroker } from './mediaBroker';

interface Renderer { id: string; name: string; address: string; url: URL; service: string; localAddress: string }
const AV_TRANSPORT = /^urn:schemas-upnp-org:service:AVTransport:\d{1,3}$/i;
const DISCOVERY_ADDRESS = '239.255.255.250';
const XML_LIMIT = 512 * 1024;

function lanIPv4(address: string): boolean {
  return isIPv4(address) && ['private', 'linkLocal', 'carrierGradeNat'].includes(ipaddr.parse(address).range());
}

export function deviceUrl(value: string, address: string, base?: URL): URL {
  const url = new URL(value, base);
  if (url.protocol !== 'http:' || url.hostname !== address || !lanIPv4(address) || url.username || url.password || url.hash) {
    throw new Error('DLNA address is outside the responding device.');
  }
  return url;
}

function tag(xml: string, name: string): string | undefined {
  return new RegExp(`<(?:[\\w-]+:)?${name}\\b[^>]*>([^<]*)<\\/(?:[\\w-]+:)?${name}\\s*>`, 'i').exec(xml)?.[1]?.trim()
    .replace(/&(amp|lt|gt|quot|apos);/g, (_, key: string) => ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[key]!));
}

export function parseDescription(xml: string, location: URL, localAddress: string): Renderer | undefined {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) return;
  const services = xml.matchAll(/<(?:[\w-]+:)?service\b[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?service\s*>/gi);
  for (const [, block] of services) {
    const service = tag(block, 'serviceType');
    const control = tag(block, 'controlURL');
    if (!service || !AV_TRANSPORT.test(service) || !control) continue;
    const root = tag(xml, 'URLBase');
    const base = root ? deviceUrl(root, location.hostname) : location;
    const url = deviceUrl(control, location.hostname, base);
    return { id: `${url.host}${url.pathname}${url.search}`, name: (tag(xml, 'friendlyName') || url.host).slice(0, 128), address: url.hostname, url, service, localAddress };
  }
}

const escapeXml = (value: string) => value.replace(/[<>&'"\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, (char) =>
  ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[char] ?? ''));

export function soapBody(service: string, action: string, args: Record<string, string>): string {
  const params = Object.entries({ InstanceID: '0', ...args }).map(([key, value]) => `<${key}>${escapeXml(value)}</${key}>`).join('');
  return `<?xml version="1.0" encoding="utf-8"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body><u:${action} xmlns:u="${service}">${params}</u:${action}></s:Body></s:Envelope>`;
}

export function seekTime(positionMs: number): string {
  const seconds = Math.floor(Math.max(0, positionMs) / 1000);
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60].map((value) => String(value).padStart(2, '0')).join(':');
}

interface Session {
  device: Renderer;
  server: Server;
  port: number;
  controller: AbortController;
  mediaAbort?: AbortController;
  media?: { token: string; reference: string };
  reference?: string;
  playing?: boolean;
}

export class DlnaService {
  private devices = new Map<string, Renderer>();
  private session?: Session;
  private scanWork?: Promise<DlnaSnapshot>;
  private scanAbort?: AbortController;
  private chain: Promise<unknown> = Promise.resolve();
  private error?: string;

  constructor(private readonly media: MediaBroker, private readonly changed: (state: DlnaSnapshot) => void,
    private readonly muteLocal: (muted: boolean) => void) {}

  snapshot(): DlnaSnapshot {
    return {
      devices: [...this.devices.values()].map(({ id, address, name }) => ({ id, address, name })),
      scanning: Boolean(this.scanWork), selected: this.session?.device.id ?? null, error: this.error,
    };
  }

  scan(): Promise<DlnaSnapshot> {
    if (this.scanWork) return this.scanWork;
    this.error = undefined;
    const abort = new AbortController();
    this.scanAbort = abort;
    this.scanWork = this.discover(abort.signal).catch(() => {
      if (!abort.signal.aborted) this.error = '无法扫描局域网，请检查网络与系统局域网权限。';
    }).then(() => {
      this.scanWork = undefined;
      this.scanAbort = undefined;
      return this.publish();
    });
    this.publish();
    return this.scanWork;
  }

  async connect(id: string | null, playback: () => [PlayerSnapshot, string | undefined]): Promise<DlnaSnapshot> {
    await this.closeSession();
    this.error = undefined;
    if (id !== null) {
      const device = this.devices.get(id);
      if (!device) throw new HostError('UNKNOWN', '投屏设备已离线，请重新扫描。');
      const server = createServer((req, res) => void this.serve(req, res));
      server.maxConnections = 8;
      server.requestTimeout = 10_000;
      server.headersTimeout = 5000;
      server.listen(0, device.localAddress);
      await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') { server.close(); throw new HostError('UNKNOWN', '无法启动投屏服务。'); }
      const session = { device, server, port: address.port, controller: new AbortController() };
      this.session = session;
      try {
        await this.command(session, 'GetTransportInfo');
        await this.follow(...playback());
        if (this.session !== session) throw new HostError('UNKNOWN', this.error ?? '投屏设备无法播放当前曲目。');
      } catch (error) { if (this.session === session) await this.closeSession(); throw error; }
      this.muteLocal(true);
    }
    return this.publish();
  }

  follow(player: PlayerSnapshot, reference: string | undefined): Promise<void> {
    const session = this.session;
    if (!session) return Promise.resolve();
    return this.serial(session, async () => {
      if (this.session !== session) return;
      if (session.reference !== reference) {
        if (session.reference) await this.command(session, 'Stop');
        session.mediaAbort?.abort();
        session.media = undefined;
        session.reference = reference;
        session.playing = undefined;
        if (!reference) return;
        const token = randomUUID();
        session.media = { token, reference };
        session.mediaAbort = new AbortController();
        await this.command(session, 'SetAVTransportURI', { CurrentURI: `http://${session.device.localAddress}:${session.port}/${token}`, CurrentURIMetaData: '' });
        if (player.positionMs > 999) await this.command(session, 'Seek', { Unit: 'REL_TIME', Target: seekTime(player.positionMs) });
      }
      if (!reference) return;
      if (player.status === 'playing' && !session.playing) {
        await this.command(session, 'Play', { Speed: '1' });
        session.playing = true;
      } else if (player.status === 'paused' && session.playing) {
        await this.command(session, 'Pause');
        session.playing = false;
      } else if (['idle', 'ended', 'error'].includes(player.status) && session.playing) {
        await this.command(session, 'Stop');
        session.playing = false;
      }
    });
  }

  seek(positionMs: number): void {
    const session = this.session;
    if (session?.reference) void this.serial(session, () => this.command(session, 'Seek', { Unit: 'REL_TIME', Target: seekTime(positionMs) }));
  }

  async close(): Promise<void> { this.scanAbort?.abort(); await this.closeSession(); }

  private serial(session: Session, run: () => Promise<unknown>): Promise<void> {
    const work = this.chain.then(async () => {
      if (this.session === session) await run();
    }).catch(async () => {
      if (this.session !== session) return;
      this.error = '投屏设备没有接受播放命令，已恢复本地播放。';
      await this.closeSession();
      this.publish();
    });
    this.chain = work;
    return work;
  }

  private async closeSession(): Promise<void> {
    const session = this.session;
    this.session = undefined;
    if (!session) return;
    this.muteLocal(false);
    session.mediaAbort?.abort();
    session.server.closeAllConnections();
    session.server.close();
    session.controller.abort();
    if (session.reference) await this.command({ ...session, controller: new AbortController() }, 'Stop', {}, 1500).catch(() => {});
  }

  private async command(session: Session, action: string, params: Record<string, string> = {}, timeout = 4000): Promise<void> {
    const response = await fetch(session.device.url, {
      method: 'POST', redirect: 'error', signal: AbortSignal.any([session.controller.signal, AbortSignal.timeout(timeout)]),
      headers: { 'Content-Type': 'text/xml; charset="utf-8"', SOAPAction: `"${session.device.service}#${action}"` },
      body: soapBody(session.device.service, action, params),
    });
    const body = await boundedBody(response, XML_LIMIT);
    if (!response.ok || /<(?:[\w-]+:)?Fault\b/i.test(body.toString('utf8'))) {
      throw new HostError('UNKNOWN', `投屏设备拒绝了 ${action} 命令（${response.status}）。`);
    }
  }

  private async serve(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const session = this.session;
    const info = session?.media;
    if (!session || !info || req.socket.remoteAddress !== session.device.address || req.url !== `/${info.token}`
      || (req.method !== 'GET' && req.method !== 'HEAD')) {
      res.writeHead(404).end(); return;
    }
    const request = new AbortController();
    res.once('close', () => request.abort());
    try {
      const response = await this.media.handle(new Request(info.reference, {
        method: req.method, headers: req.headers.range ? { range: req.headers.range } : {},
        signal: AbortSignal.any([request.signal, session.mediaAbort!.signal]),
      }));
      const headers = Object.fromEntries([...response.headers].filter(([key]) => key !== 'access-control-allow-origin'));
      res.writeHead(response.status, { ...headers, 'transferMode.dlna.org': 'Streaming' });
      if (!response.body || req.method === 'HEAD') res.end();
      else await pipeline(Readable.fromWeb(response.body as import('node:stream/web').ReadableStream), res);
    } catch { if (!res.headersSent) res.writeHead(502).end(); else res.destroy(); }
  }

  private async discover(signal: AbortSignal): Promise<void> {
    const interfaces = Object.values(networkInterfaces()).flatMap((list) => list ?? [])
      .filter(({ internal, family, address }) => !internal && family === 'IPv4' && lanIPv4(address)).slice(0, 8);
    if (!interfaces.length) throw new Error('No private IPv4 interfaces.');
    const discovered = new Map<string, Renderer>();
    const accepted = new Set<string>();
    const jobs: Promise<unknown>[] = [];
    const searches = interfaces.map(async ({ address: localAddress }) => {
      const socket = createSocket('udp4');
      const duration = AbortSignal.any([signal, AbortSignal.timeout(3600)]);
      const finished = new Promise<void>((resolve, reject) => {
        duration.addEventListener('abort', () => resolve(), { once: true });
        socket.on('error', reject);
      });
      socket.on('message', (packet, peer) => {
        if (duration.aborted || packet.length > 8192 || accepted.size >= 48) return;
        const text = packet.toString('latin1');
        if (!/^HTTP\/1\.[01] 200\b/i.test(text)) return;
        try {
          const location = deviceUrl(/^location:\s*(\S+)/im.exec(text)?.[1] ?? '', peer.address);
          if (accepted.has(location.href)) return;
          accepted.add(location.href);
          jobs.push((async () => {
            const response = await fetch(location, { redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(2400)]) });
            const xml = await boundedBody(response, XML_LIMIT);
            const renderer = response.ok && parseDescription(xml.toString('utf8'), location, localAddress);
            if (renderer) discovered.set(renderer.id, renderer);
          })().catch(() => {}));
        } catch { /* Nonstandard or off-device location. */ }
      });
      socket.bind(0, localAddress, () => {
        if (duration.aborted) return;
        for (const type of ['urn:schemas-upnp-org:device:MediaRenderer:1', 'urn:schemas-upnp-org:service:AVTransport:1']) {
          const message = `M-SEARCH * HTTP/1.1\r\nHOST: ${DISCOVERY_ADDRESS}:1900\r\nMAN: "ssdp:discover"\r\nMX: 2\r\nST: ${type}\r\n\r\n`;
          socket.send(message, 1900, DISCOVERY_ADDRESS);
        }
      });
      try { await finished; } finally { socket.close(); }
    });
    const results = await Promise.allSettled(searches);
    await Promise.all(jobs);
    signal.throwIfAborted();
    if (results.every(({ status }) => status === 'rejected')) throw new Error('DLNA discovery failed on all interfaces.');
    if (this.session) discovered.set(this.session.device.id, this.session.device);
    this.devices = discovered;
  }

  private publish(): DlnaSnapshot { const state = this.snapshot(); this.changed(state); return state; }
}
