import { createServer as httpServer } from 'node:http';
import { createServer as netServer, type AddressInfo, type Server, type Socket } from 'node:net';
import { once } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AiService } from '../ai/aiService';
import { httpsUrl, mediaUrl, NetworkBroker } from '../plugin/network';
import { openTunnel, systemProxyRoutes } from '../plugin/proxyTunnel';
import { CredentialStore } from '../security/credentialStore';
import { NetworkSettingsService } from '../settings/networkSettingsService';
import { SettingsService } from '../settings/settingsService';
import { remoteTestCipher, remoteTestStorage } from './testStorage';
import { DEFAULT_NETWORK_SETTINGS } from '../../shared/remoteSettings';

const servers: Server[] = [];
const sockets: Socket[] = [];
const signal = () => AbortSignal.timeout(2000);
async function listen(server: Server): Promise<number> {
  servers.push(server);
  server.on('connection', (socket) => sockets.push(socket));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return (server.address() as AddressInfo).port;
}
afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.destroy();
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((done) => server.close(() => done()))));
});

const pinned = { address: '192.0.2.1', family: 4 };

describe('credential storage', () => {
  it('persists only ciphertext, decrypts for the matching endpoint, and deletes on clear', async () => {
    const { storage, rows } = remoteTestStorage();
    const cipher = remoteTestCipher();
    const credentials = new CredentialStore(storage, cipher);
    await credentials.set('ai', 'https://service.test/v1', 'Secret-ABC123');
    expect(JSON.stringify([...rows.values()])).not.toContain('Secret-ABC123');
    expect(JSON.stringify([...rows.values()])).not.toContain('service.test');
    const restart = new CredentialStore(storage, cipher);
    await restart.restore();
    await restart.unlock('ai');
    expect(restart.get('ai', 'https://other.test/v1')).toBeUndefined();
    expect(restart.get('ai', 'https://service.test/v1')).toBe('Secret-ABC123');
    await restart.set('ai', '', null);
    expect(rows.size).toBe(0);
  });

  it('keeps secrets only in this process when the OS keychain is unavailable', async () => {
    const { storage, rows } = remoteTestStorage();
    const credentials = new CredentialStore(storage, remoteTestCipher(false));
    await credentials.set('proxy', 'scope', 'secret');
    expect(rows.size).toBe(0);
    expect(credentials.isPersistent('proxy', 'scope')).toBe(false);
    expect(credentials.get('proxy', 'scope')).toBe('secret');
  });
});

describe('proxy dialing and network policy', () => {
  it('allows playback media URLs that use an explicit port or IP-form host', () => {
    expect(() => httpsUrl('https://203.0.113.10:8443/audio.flac')).toThrow(/公开域名/);
    expect(mediaUrl('https://203.0.113.10:8443/audio.flac')).toMatchObject({
      protocol: 'https:',
      hostname: '203.0.113.10',
      port: '8443',
    });
    expect(mediaUrl('http://203.0.113.10:8080/audio.flac').protocol).toBe('https:');
  });

  it('interprets recognized system routes in order', () => {
    expect(systemProxyRoutes('PROXY proxy.lan:8150; HTTPS secure.lan:443; SOCKS5 [::1]:1080; DIRECT')).toEqual([
      { kind: 'http', host: 'proxy.lan', port: 8150 }, { kind: 'https', host: 'secure.lan', port: 443 },
      { kind: 'socks5', host: '::1', port: 1080 }, { kind: 'direct' },
    ]);
  });

  it('sends only the pinned address and proxy authentication to the HTTP CONNECT hop', async () => {
    const server = httpServer();
    const connect = vi.fn((request, socket: Socket) => { socket.write('HTTP/1.1 200 Connection established\r\n\r\n'); });
    server.on('connect', connect);
    const port = await listen(server);
    const socket = await openTunnel({ kind: 'http', host: '127.0.0.1', port, user: 'proxy', password: 'xyz' }, pinned, 443, undefined, signal());
    socket.destroy();
    expect(connect).toHaveBeenCalledWith(expect.objectContaining({ url: '192.0.2.1:443', headers: expect.objectContaining({ 'proxy-authorization': 'Basic cHJveHk6eHl6' }) }), expect.anything(), expect.anything());
  });

  it('authenticates SOCKS5 and consumes a split protocol response', async () => {
    const frames: Buffer[] = [];
    const port = await listen(netServer((socket) => {
      socket.on('data', (data) => {
        frames.push(data);
        if (frames.length === 1) socket.write(Buffer.from([5, 2]));
        if (frames.length === 2) socket.write(Buffer.from([1, 0]));
        if (frames.length === 3) {
          socket.write(Buffer.from([5, 0, 0, 3]));
          setImmediate(() => socket.write(Buffer.from([3, 97, 98, 99, 0, 0])));
        }
      });
    }));
    const socket = await openTunnel({ kind: 'socks5', host: '127.0.0.1', port, user: 'u', password: 'p' }, pinned, 443, undefined, signal());
    socket.destroy();
    expect(frames.map((frame) => [...frame])).toEqual([[5, 1, 2], [1, 1, 117, 1, 112], [5, 1, 0, 1, 192, 0, 2, 1, 1, 187]]);
  });

  it('rejects a non-public plugin target and refuses a redirect from a configured service', async () => {
    const called = vi.fn();
    const port = await listen(httpServer((req, res) => {
      called(req.url);
      if (req.url === '/redirect') res.writeHead(307, { Location: '/other-service' });
      res.end('healthy');
    }));
    const broker = new NetworkBroker();
    await expect(broker.request({ url: 'https://localhost', authorize: () => {} })).rejects.toThrow(/授权地址/);
    const base = `http://127.0.0.1:${port}`;
    const request = { endpoint: 'configured' as const, authorize: (origin: string) => expect(origin).toBe(base), followRedirects: false as const };
    expect(await (await broker.request({ ...request, url: `${base}/health` })).text()).toBe('healthy');
    await expect(broker.request({ ...request, url: `${base}/redirect` })).rejects.toThrow(/重定向/);
    expect(called.mock.calls).toEqual([['/health'], ['/redirect']]);
  });

  it('tests a draft without changing the configured mode or leaking a saved password to a new proxy', async () => {
    const { storage } = remoteTestStorage();
    const settings = new SettingsService(storage);
    const credentials = new CredentialStore(storage, remoteTestCipher(false));
    const broker = new NetworkBroker();
    const system = vi.fn(async () => 'PROXY 127.0.0.1:9090');
    const service = new NetworkSettingsService(settings, credentials, broker, system);
    const drafts = { ...DEFAULT_NETWORK_SETTINGS, proxyMode: 'http' as const, proxyHost: 'localhost', proxyPort: '8080', proxyUser: 'user' };
    await service.save({ ...drafts, password: 'password' });
    const request = vi.spyOn(broker, 'request').mockImplementation(async (options) => {
      expect(await options.routing?.routes(new URL(options.url), signal())).toEqual([{ kind: 'http', host: 'new-proxy', port: 8080, user: 'user', password: undefined }]);
      return new Response(null, { status: 204 });
    });
    expect(await service.test({ ...drafts, proxyHost: 'new-proxy' })).toEqual({ latencyMs: expect.any(Number) });
    expect(settings.snapshot()).toMatchObject({ proxyHost: 'localhost', proxyMode: 'http' });
    expect(request).toHaveBeenCalledOnce();
  });
});

describe('AI service', () => {
  it('sends the configured key, music context and multiple turns to the selected compatible route', async () => {
    const seen: Array<{ url?: string; auth?: string; data: Record<string, unknown> }> = [];
    const port = await listen(httpServer(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      seen.push({ url: req.url, auth: req.headers.authorization, data: JSON.parse(Buffer.concat(chunks).toString()) });
      res.end(JSON.stringify({ choices: [{ message: { content: '试试弦乐。' } }] }));
    }));
    const { storage } = remoteTestStorage();
    const settings = new SettingsService(storage);
    await settings.patch({ proEqOn: true, prefQuality: 'flac24bit' });
    const service = new AiService(new NetworkBroker(), settings, new CredentialStore(storage, remoteTestCipher()), () => null);
    const config = { aiProvider: 'custom', aiBaseUrl: `http://127.0.0.1:${port}/v1`, aiModel: 'test-model' };
    expect(await service.save({ ...config, apiKey: 'test-key-value' })).toEqual({ configured: true, hasApiKey: true, persistent: true });
    expect(await service.test()).toEqual({ latencyMs: expect.any(Number) });
    const messages = [{ role: 'user', content: '推荐' }, { role: 'assistant', content: '好的' }, { role: 'user', content: '有哪些配器' }];
    expect(await service.chat({ messages })).toEqual({ role: 'assistant', content: '试试弦乐。' });
    expect(seen[1]).toMatchObject({ url: '/v1/chat/completions', auth: 'Bearer test-key-value', data: {
      model: 'test-model', messages: [{ role: 'system', content: expect.stringContaining('flac24bit') }, ...messages],
    } });
    await expect(service.test({ ...config, aiBaseUrl: `${config.aiBaseUrl}/other` })).rejects.toThrow(/API Key/);
    expect(seen).toHaveLength(2);
    expect(JSON.stringify(settings.snapshot())).not.toContain('test-key-value');
  });
});
