import { once } from 'node:events';
import { createServer, type ServerResponse } from 'node:http';
import { connect, type AddressInfo, type Socket } from 'node:net';
import { afterEach, expect, it, vi } from 'vitest';
import type WebSocket from 'ws';
import { WebSocketServer } from 'ws';
import { trackKeyToId, type TrackKey, type TrackSummary } from '../../shared';
import type { CreateRoomInput } from '../../shared/together';
import { CloudApi, CLOUD_ROUTES } from '../cloud/cloudApi';
import { CloudSyncService } from '../cloud/cloudSyncService';
import type { AudioCommand } from '../contracts/audio';
import { LibraryService, NO_ARTWORK } from '../library/libraryService';
import { MediaBroker } from '../playback/mediaBroker';
import { PlaybackCoordinator } from '../playback/playbackCoordinator';
import { NetworkBroker } from '../plugin/network';
import { createEmptyBootstrapSnapshot } from '../runtime/defaultSnapshot';
import { CredentialStore } from '../security/credentialStore';
import { SettingsService } from '../settings/settingsService';
import { ROOMS, type WireCommand, type WireEvent } from '../together/roomProtocol';
import { TogetherService } from '../together/togetherService';
import { remoteTestCipher, remoteTestStorage } from './testStorage';

const roomId = 'room_fixture';
const roomPath = `${ROOMS}/${roomId}`;
const account = { id: 'user_desktop', email: 'desktop@example.test', nickname: '桌面' };
const mobile = { id: 'user_mobile', nickname: '手机' };
const initialToken = 'initial-room-access-token';
const rotatedToken = 'rotated-room-access-token';
const secret = '测试码';
const options: CreateRoomInput = {
  name: '通勤歌单', type: 'multi', joinPolicy: 'code_required', accessCode: secret,
  playbackPermission: 'owner_admin', songRequestPolicy: 'approval',
};
const key: TrackKey = { kind: 'remote', platform: 'kw', trackId: "歌单/夏+!?%:()'" };
const wireKey = "kw:%E6%AD%8C%E5%8D%95%2F%E5%A4%8F%2B!%3F%25%3A()'";
const track: TrackSummary = { id: trackKeyToId(key), key, title: '夏天', artists: ['小王'], artistText: '小王', durationMs: 90_000, artwork: NO_ARTWORK };
const wireTrack = { schemaVersion: 1, key: wireKey, title: track.title, artistNames: track.artists, durationMs: track.durationMs };
const secondKey: TrackKey = { kind: 'remote', platform: 'kw', trackId: 'mobile-track' };
const secondWireTrack = { ...wireTrack, key: 'kw:mobile-track', title: '手机选的歌' };
const item = { roomItemId: 'item_desktop', track: wireTrack, requestedBy: account.id, position: 0 };
const mobileItem = { roomItemId: 'item_mobile', track: secondWireTrack, requestedBy: mobile.id, position: 1 };
const request = { requestId: 'request_fixture', track: mobileItem.track, requestedBy: mobile.id };
const time = () => Date.now() + 5000;
const cleanup: Array<() => void | Promise<void>> = [];
afterEach(async () => { for (const dispose of cleanup.splice(0).reverse()) await dispose(); });

function envelope(response: ServerResponse, data: unknown, status = 200) {
  response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(status < 400
    ? { data, requestId: 'req_fixture', serverTime: new Date(time()).toISOString() }
    : { error: { code: data, retryable: status >= 500 } }));
}

async function startBackend() {
  const peers = new WebSocketServer({ noServer: true });
  const sockets = new Set<Socket>();
  const calls: Array<{ path: string; method?: string; body?: Record<string, unknown> }> = [];
  const commands: WireCommand[] = [];
  const upgrades: Array<string | undefined> = [];
  const committed = new Map<string, { command: WireCommand; result: WireEvent }>();
  const state = {
    room: { roomId, ownerId: account.id, name: '已有房间', status: 'active', version: 1,
      type: 'multi', joinPolicy: 'code_required', playbackPermission: 'owner_admin', songRequestPolicy: 'approval' },
    playback: {} as Record<string, unknown>,
    members: [{ userId: account.id, role: 'owner', nickname: account.nickname }, { userId: mobile.id, role: 'member', nickname: mobile.nickname }],
    messages: [] as Record<string, unknown>[],
    queue: [] as typeof item[],
    requests: [] as typeof request[],
    serverTimeMs: 0,
  };
  const behavior: {
    expireOnUpgrade: boolean; forbidden: boolean; closed: boolean; rateLimit: boolean;
    onCommand?: (command: WireCommand, socket: WebSocket) => boolean | void;
  } = { expireOnUpgrade: false, forbidden: false, closed: false, rateLimit: false };
  const snapshot = () => ({
    ...state, requests: ['owner', 'admin'].includes(state.members[0].role) ? state.requests : [], serverTimeMs: time(),
  });
  function commit(command: WireCommand, payload: Record<string, unknown>) {
    const event = { ...command, version: ++state.room.version, payload };
    committed.set(command.operationId, { command, result: event });
    return event;
  }
  function send(event: WireEvent) {
    for (const peer of peers.clients) peer.send(JSON.stringify(event));
  }
  function mobileEvent(type: string, payload: Record<string, unknown>) {
    send({ type, version: ++state.room.version, payload, roomId });
  }

  const server = createServer(async (req, res) => {
    const parts: Buffer[] = [];
    for await (const chunk of req) parts.push(chunk);
    const body = parts.length > 0 ? JSON.parse(Buffer.concat(parts).toString()) : undefined;
    const path = req.url?.replace(/^\/cloud(?=\/)/, '') ?? '';
    calls.push({ path, method: req.method, body });
    const { health, capabilities, login, refresh, logout } = CLOUD_ROUTES;
    if (path === health || path === capabilities) return envelope(res, { service: 'noramusic', apiVersion: 'v1', serverInstanceId: 'together-fixture' });
    const expiry = { expiresAt: '2030-01-01T00:00:00Z', refreshExpiresAt: '2030-02-01T00:00:00Z' };
    if (path === login) return envelope(res, { account, session: { ...expiry, accessToken: initialToken, refreshToken: 'room-refresh-token-before' } });
    if (path === refresh) return envelope(res, { accountId: account.id, session: {
      ...expiry, accessToken: rotatedToken, refreshToken: 'room-refresh-token-after',
    } });
    if (path === logout) { res.writeHead(204).end(); return; }
    if (![initialToken, rotatedToken].some((token) => req.headers.authorization === `Bearer ${token}`)) return envelope(res, 'AUTH_EXPIRED', 401);
    if (behavior.closed) return envelope(res, 'ROOM_CLOSED', 410);
    const connection = { websocketPath: `${roomPath.slice(1)}/ws` };
    if (path === ROOMS && req.method === 'POST') {
      const { name, type, joinPolicy, playbackPermission, songRequestPolicy } = body;
      Object.assign(state.room, { name, type, joinPolicy, playbackPermission, songRequestPolicy });
      return envelope(res, { room: { roomId, name, type, version: 1 }, connection }, 201);
    }
    if (path === `${ROOMS}/join` && req.method === 'POST') {
      if (state.room.joinPolicy === 'code_required' && body.accessCode !== secret) return envelope(res, 'ROOM_ACCESS_DENIED', 403);
      if (behavior.forbidden) state.room.version++;
      behavior.forbidden = false;
      return envelope(res, { room: snapshot(), connection });
    }
    if (path === roomPath) return behavior.forbidden ? envelope(res, 'ROOM_FORBIDDEN', 403) : envelope(res, snapshot());
    return envelope(res, 'NOT_FOUND', 404);
  });
  server.on('connection', (socket) => { sockets.add(socket); socket.once('close', () => sockets.delete(socket)); });
  server.on('upgrade', (req, socket, head) => {
    const token = req.headers.authorization;
    upgrades.push(token);
    const status = req.url !== `/cloud${roomPath}/ws` ? [404, 'NOT_FOUND']
      : token !== `Bearer ${rotatedToken}` && (behavior.expireOnUpgrade || token !== `Bearer ${initialToken}`) ? [401, 'AUTH_EXPIRED']
      : behavior.closed ? [410, 'ROOM_CLOSED'] : behavior.forbidden ? [403, 'ROOM_FORBIDDEN'] : undefined;
    if (status) {
      const body = JSON.stringify({ error: { code: status[1] } });
      socket.end(`HTTP/1.1 ${status[0]} Request Failed\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\n\r\n${body}`);
      return;
    }
    peers.handleUpgrade(req, socket, head, (peer) => {
      let joined = false;
      peer.on('message', (data) => {
        const command = JSON.parse(data.toString()) as WireCommand;
        commands.push(command);
        const reply = (event: WireEvent) => peer.send(JSON.stringify(event));
        const fail = (code: string) => reply({ ...command, type: 'room.error', error: { code, retryable: false } });
        if (!joined) {
          if (command.type !== 'room.join' || command.roomId !== roomId) return peer.close(1002);
          if (state.room.joinPolicy === 'code_required' && command.payload.accessCode !== secret) return fail('ROOM_ACCESS_DENIED');
          joined = true;
          const receipts = (command.payload.operationIds as string[]).flatMap((id) => committed.get(id)?.result ?? []);
          reply({ ...command, type: 'room.snapshot', version: state.room.version, payload: { ...snapshot(), committedOperations: receipts } });
          return;
        }
        const prior = committed.get(command.operationId);
        if (prior) {
          if (JSON.stringify(prior.command) !== JSON.stringify(command)) return fail('IDEMPOTENCY_KEY_REUSED');
          return reply(prior.result);
        }
        if (command.version !== command.payload.baseVersion || command.version !== state.room.version) return fail('VERSION_CONFLICT');
        if (command.type !== 'room.leave' && behavior.onCommand?.(command, peer)) return;
        if (command.type === 'room.chat.send') {
          if (behavior.rateLimit) return fail('ROOM_CHAT_RATE_LIMITED');
          const chat = { messageId: command.payload.messageId, text: command.payload.text, senderId: account.id };
          state.messages.push(chat);
          return reply(commit(command, chat));
        }
        if (command.type === 'room.leave') {
          reply(commit(command, { userId: account.id, members: [state.members[1]], ownerId: mobile.id }));
          return peer.close(1000, 'member left');
        }
        fail('INVALID_ROOM_OPERATION');
      });
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = (server.address() as AddressInfo).port;
  cleanup.push(async () => {
    for (const peer of peers.clients) peer.terminate();
    for (const socket of sockets) socket.destroy();
    await Promise.all([new Promise((resolve) => peers.close(resolve)), new Promise((resolve) => server.close(resolve))]);
  });
  return { port, base: `http://127.0.0.1:${port}/cloud`, calls, commands, upgrades, peers, state, behavior, commit, send, mobileEvent };
}

async function startProxy(targetPort: number) {
  const destinations: string[] = [];
  const connections = new Set<Socket>();
  const server = createServer();
  server.on('connect', (request, client, head) => {
    destinations.push(request.url ?? '');
    const target = connect(targetPort, '127.0.0.1');
    connections.add(target);
    target.on('error', () => client.destroy());
    target.once('close', () => { connections.delete(target); client.destroy(); });
    client.on('error', () => target.destroy());
    client.once('close', () => target.destroy());
    target.once('connect', () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) target.write(head);
      client.pipe(target).pipe(client);
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  cleanup.push(() => new Promise<void>((done) => { for (const socket of connections) socket.destroy(); server.close(() => done()); }));
  return { destinations, port: (server.address() as AddressInfo).port };
}

async function startClient(base: string, network = new NetworkBroker()) {
  const { storage, rows } = remoteTestStorage();
  const settings = new SettingsService(storage);
  await settings.patch({ cloudSyncPlaylists: false, cloudSyncPlugins: false });
  const credentials = new CredentialStore(storage, remoteTestCipher());
  const library = new LibraryService(storage, '/unused', () => {});
  const audio: AudioCommand[] = [];
  const playback = new PlaybackCoordinator({
    storage, library, media: new MediaBroker(), initial: createEmptyBootstrapSnapshot().player, preferred: () => 'flac',
    send: (command) => audio.push(command), changed: () => {}, position: () => {},
  });
  const cloud = new CloudSyncService(new CloudApi(network), settings, credentials, storage, library, () => [],
    () => together.cloudChanged(cloud.identity()));
  const together = new TogetherService({ cloud, network, storage, library, playback, publish: () => {}, retryBaseMs: 20 });
  playback.setRoomControls({ active: () => together.active(), submit: (intent) => together.control(intent) });
  cleanup.push(async () => { await together.close(); await cloud.close(); await playback.close(); });
  await cloud.restore();
  await together.restore();
  await expect(together.create(options)).rejects.toThrow(/登录云账号/);
  await cloud.saveServer({ url: base });
  await cloud.signIn({ email: account.email, password: 'fixture-password' });
  await library.rememberRemote([{ track, sourceBinding: { privateId: 'binding-fixture' } }]);
  return { together, cloud, library, playback, audio, rows, storage, network };
}

const connected = (service: TogetherService) => vi.waitFor(() => expect(service.snapshot().connection).toBe('connected'));
const version = (service: TogetherService, n: number) => vi.waitFor(() => expect(service.snapshot().snapshot?.room.version).toBe(n));

it('uses the shared 401 refresh through the configured tunnel, begins with room.join and persists only recent room metadata', async () => {
  const backend = await startBackend();
  const proxy = await startProxy(backend.port);
  backend.behavior.expireOnUpgrade = true;
  const network = new NetworkBroker();
  network.configure(() => ({ trustSystemCert: false, routes: async () => [{ kind: 'http', host: '127.0.0.1', port: proxy.port }] }));
  const host = await startClient(backend.base, network);
  // The same byte limits apply before any REST or WebSocket request.
  expect(() => host.together.create({ ...options, accessCode: '12345' })).toThrow(/6–64/);
  expect(() => host.together.create({ ...options, accessCode: '超'.repeat(22) })).toThrow(/6–64/);
  expect(() => host.together.join({ roomId, accessCode: '12345' })).toThrow(/6–64/);
  expect(backend.calls.some(({ path }) => path.startsWith(ROOMS))).toBe(false);
  await host.together.create({ ...options, accessCode: ` ${secret} ` });
  await connected(host.together);
  expect(proxy.destinations).toEqual([`127.0.0.1:${backend.port}`, `127.0.0.1:${backend.port}`]);
  expect(backend.upgrades).toEqual([`Bearer ${initialToken}`, `Bearer ${rotatedToken}`]);
  expect(backend.calls.filter(({ path }) => path === CLOUD_ROUTES.refresh)).toHaveLength(1);
  expect(backend.calls.find(({ path }) => path === ROOMS)?.body).toEqual({ ...options, operationId: expect.any(String) });
  expect(backend.commands).toEqual([{
    type: 'room.join', requestId: expect.any(String), operationId: expect.any(String), roomId, version: 0,
    payload: { lastKnownVersion: 0, operationIds: [], accessCode: secret },
  }]);
  await host.together.leave();
  expect(host.together.snapshot()).toMatchObject({ connection: 'idle', snapshot: null });
  expect(backend.commands.at(-1)).toMatchObject({ type: 'room.leave', version: 1, payload: { baseVersion: 1 } });
  await vi.waitFor(() => expect(backend.peers.clients.size).toBe(0));
  const restored = new TogetherService({ ...host, publish: () => {} });
  await restored.restore();
  expect(restored.snapshot().recent).toEqual([{ roomId, name: options.name, type: 'multi', joinedAtMs: expect.any(Number) }]);
  expect(JSON.stringify([...host.rows.values()])).not.toContain(secret);
});

it('dispatches versioned queue mutations, approval decisions, chat and ownership transfer', async () => {
  const backend = await startBackend();
  const { together } = await startClient(backend.base);
  await together.create(options);
  await connected(together);
  await expect(together.dispatch({ kind: 'add', key: { kind: 'local', fileId: 'private-path' } })).rejects.toThrow(/在线曲目/);
  const { state, behavior, mobileEvent, commit, send } = backend;
  const reply = (type: string, payload: Record<string, unknown>) => {
    behavior.onCommand = (command) => {
      expect(command.type).toBe(type);
      send(commit(command, payload));
      return true;
    };
  };
  reply('room.queue.add', item);
  await together.dispatch({ kind: 'add', key });
  expect(backend.commands.at(-1)?.payload).toEqual({ track: wireTrack, baseVersion: 1 });
  expect(together.snapshot().snapshot?.queue[0].track.key).toEqual(key);

  mobileEvent('room.request-song', request);
  await version(together, 3);
  expect(together.snapshot().snapshot?.requests[0]).toMatchObject({ requestId: request.requestId, requestedBy: mobile.id });
  reply('room.request-review', { requestId: request.requestId, status: 'approved', roomItemId: mobileItem.roomItemId });
  await together.dispatch({ kind: 'review', requestId: request.requestId, approve: true });
  expect(together.snapshot().snapshot?.queue.map(({ roomItemId }) => roomItemId)).toEqual([item.roomItemId, mobileItem.roomItemId]);
  expect(backend.commands.at(-1)?.payload).toEqual({ requestId: request.requestId, approve: true, baseVersion: 3 });
  mobileEvent('room.request-song', { ...request, requestId: 'request_rejected' });
  await version(together, 5);
  reply('room.request-review', { requestId: 'request_rejected', status: 'rejected' });
  await together.dispatch({ kind: 'review', requestId: 'request_rejected', approve: false });
  expect(together.snapshot().snapshot?.requests).toEqual([]);

  reply('room.queue.move', { roomItemId: mobileItem.roomItemId, afterItemId: null });
  await together.dispatch({ kind: 'move', roomItemId: mobileItem.roomItemId, afterItemId: null });
  expect(backend.commands.at(-1)?.payload).toEqual({ roomItemId: mobileItem.roomItemId, afterItemId: null, baseVersion: 6 });
  expect(together.snapshot().snapshot?.queue[0].roomItemId).toBe(mobileItem.roomItemId);
  reply('room.queue.remove', { roomItemId: item.roomItemId });
  await together.dispatch({ kind: 'remove', roomItemId: item.roomItemId });
  expect(together.snapshot().snapshot?.queue.map(({ roomItemId }) => roomItemId)).toEqual([mobileItem.roomItemId]);

  behavior.onCommand = undefined;
  await together.dispatch({ kind: 'chat', text: '  手机听得到吗？  ' });
  const message = backend.commands.at(-1)!;
  expect(message.payload).toEqual({ baseVersion: 8, text: '手机听得到吗？', messageId: expect.any(String) });
  expect(together.snapshot().snapshot?.messages).toEqual([{ messageId: message.payload.messageId, senderId: account.id, text: '手机听得到吗？' }]);
  behavior.rateLimit = true;
  await expect(together.dispatch({ kind: 'chat', text: '又一条' })).rejects.toThrow(/发送消息太快/);
  await expect(together.dispatch({ kind: 'chat', text: '嗨'.repeat(684) })).rejects.toThrow(/2048/);
  state.members[0].role = 'member';
  state.members[1].role = 'owner';
  reply('room.owner.transfer', { ownerId: mobile.id, members: state.members });
  await together.dispatch({ kind: 'transfer', targetUserId: mobile.id });
  expect(backend.commands.at(-1)?.payload).toEqual({ targetUserId: mobile.id, baseVersion: 9 });
  expect(together.snapshot().snapshot?.room.ownerId).toBe(mobile.id);
  await expect(together.control({ kind: 'toggle' })).rejects.toThrow(/房主和管理员/);
});

it('joins as a member, hides requests and refreshes a sparse approval broadcast', async () => {
  const backend = await startBackend();
  const { together } = await startClient(backend.base);
  const { state, behavior } = backend;
  state.members[0].role = 'member';
  state.members[1].role = 'owner';
  state.room.ownerId = mobile.id;
  await expect(together.join({ roomId, accessCode: 'wrong-code' })).rejects.toThrow(/不正确/);
  expect(backend.upgrades).toHaveLength(0);
  await together.join({ roomId: ` ${roomId} `, accessCode: ` ${secret} ` });
  await connected(together);
  expect(backend.calls.at(-1)).toMatchObject({ path: `${ROOMS}/join`, body: { roomId, accessCode: secret, operationId: expect.any(String) } });
  behavior.onCommand = (command) => {
    expect(command.type).toBe('room.request-song');
    const pending = { ...request, requestedBy: account.id, track: wireTrack };
    state.requests.push(pending);
    backend.send(backend.commit(command, pending));
    return true;
  };
  await together.dispatch({ kind: 'add', key });
  expect(together.snapshot().snapshot?.requests).toEqual([]);
  state.requests = [];
  state.queue.push(item);
  backend.mobileEvent('room.request-review', { requestId: request.requestId, status: 'approved', roomItemId: item.roomItemId });
  await version(together, 3);
  expect(backend.calls.at(-1)).toMatchObject({ path: roomPath, method: 'GET' });
  expect(together.snapshot().snapshot?.queue[0].track.key).toEqual(key);
  behavior.closed = true;
  await expect(together.align()).rejects.toThrow(/已关闭/);
  await vi.waitFor(() => expect(backend.peers.clients.size).toBe(0));
  expect(together.snapshot()).toMatchObject({ connection: 'idle', snapshot: null, error: expect.stringContaining('已关闭') });
});

it('refreshes conflicts, reconciles a saved receipt, and replays an uncertain envelope before rebasing', async () => {
  const backend = await startBackend();
  const { together, cloud } = await startClient(backend.base);
  await together.create(options);
  await connected(together);
  backend.state.room.version++;
  await expect(together.dispatch({ kind: 'chat', text: 'conflict' })).rejects.toMatchObject({ code: 'STALE_REVISION' });
  expect(backend.calls.at(-1)).toMatchObject({ path: roomPath, method: 'GET' });
  expect(together.snapshot().snapshot?.room.version).toBe(2);

  const { behavior } = backend;
  behavior.onCommand = (command, socket) => {
    behavior.onCommand = undefined;
    const message = { text: command.payload.text, messageId: command.payload.messageId, senderId: account.id };
    backend.state.messages.push(message);
    backend.commit(command, message);
    behavior.forbidden = true;
    socket.terminate();
    return true;
  };
  await together.dispatch({ kind: 'chat', text: 'committed before drop' });
  const committed = backend.commands.find(({ payload }) => payload.text === 'committed before drop')!;
  expect(backend.commands.at(-1)).toMatchObject({
    type: 'room.join', payload: { lastKnownVersion: 2, operationIds: [committed.operationId], accessCode: secret },
  });
  expect(backend.calls.filter(({ path }) => path === `${ROOMS}/join`)).toEqual([
    expect.objectContaining({ body: { roomId, accessCode: secret, operationId: expect.any(String) } }),
  ]);
  expect(together.snapshot().snapshot?.messages).toHaveLength(1);

  behavior.onCommand = (_command, socket) => {
    behavior.onCommand = undefined;
    backend.state.room.version++;
    socket.terminate();
    return true;
  };
  await together.dispatch({ kind: 'chat', text: 'try again' });
  const attempts = backend.commands.filter(({ payload }) => payload.text === 'try again');
  expect(attempts).toHaveLength(3);
  expect(attempts[1]).toEqual(attempts[0]);
  expect(attempts[2]).toMatchObject({
    operationId: attempts[0].operationId, version: attempts[0].version + 1,
    payload: { messageId: attempts[0].payload.messageId, baseVersion: attempts[0].version + 1 },
  });
  expect(together.snapshot().snapshot?.messages.map(({ text }) => text)).toEqual(['committed before drop', 'try again']);

  await cloud.signOut();
  expect(together.snapshot()).toMatchObject({ connection: 'idle', snapshot: null, selfId: null });
  await vi.waitFor(() => expect(backend.peers.clients.size).toBe(0));
});

it('follows a timed room snapshot and local controls without echoing audio events through the socket', async () => {
  const backend = await startBackend();
  const { together, playback, library, audio } = await startClient(backend.base);
  backend.state.queue = [mobileItem, item];
  backend.state.playback = { currentItemId: mobileItem.roomItemId, positionMs: 7000, serverTimeMs: time() - 1200, isPlaying: true };
  await together.create(options);
  await vi.waitFor(() => expect(together.snapshot().playbackError).toMatchObject({ code: 'SOURCE_REQUIRED', action: 'chooseSource' }));
  expect(together.snapshot().clockOffsetMs).toBeGreaterThan(4750);
  expect(library.track(secondKey)?.title).toBe(secondWireTrack.title);
  expect(library.remoteTrack(key)?.sourceBinding).toEqual({ privateId: 'binding-fixture' });
  await together.dispatch({ kind: 'chat', text: 'still connected' });

  playback.setResolver(async () => ({ quality: 'flac', media: { kind: 'remote', sourceId: 'fixture', open: async () => new Response() } }));
  playback.sourceChanged({ selectionChanged: true });
  await vi.waitFor(() => expect(audio.find(({ type }) => type === 'load')).toBeDefined());
  const load = audio.find((command) => command.type === 'load')!;
  expect(load).toMatchObject({ title: secondWireTrack.title });
  expect(load.positionMs).toBeGreaterThanOrEqual(8175);
  const sample = { generation: load.generation, playId: load.playId, durationMs: 90_000, positionMs: load.positionMs, seekable: true };
  playback.audioEvent({ type: 'loaded', ...sample });
  playback.audioEvent({ type: 'playing', ...sample });
  expect(audio).toContainEqual({ type: 'play', generation: load.generation });

  backend.state.playback = { currentItemId: mobileItem.roomItemId, positionMs: 16_000, serverTimeMs: time(), isPlaying: false };
  backend.mobileEvent('room.pause', backend.state.playback);
  await version(together, 3);
  expect(audio).toContainEqual({ type: 'pause', generation: load.generation });
  expect(audio).toContainEqual({ type: 'seek', generation: load.generation, positionMs: 16_000 });
  const seeks = () => audio.filter(({ type }) => type === 'seek').length;
  const beforeAlign = seeks();
  await together.align();
  expect(seeks()).toBe(beforeAlign + 1);
  expect(together.snapshot().playbackError).toBeNull();
  expect(backend.commands.map(({ type }) => type)).toEqual(['room.join', 'room.chat.send']);

  backend.behavior.onCommand = (command) => {
    const currentItemId = command.payload.roomItemId;
    backend.state.playback = { currentItemId, positionMs: command.payload.positionMs, serverTimeMs: time(),
      isPlaying: command.type === 'room.play' };
    backend.send(backend.commit(command, backend.state.playback));
    return true;
  };
  await playback.requestSeek(load.playId, 23_000);
  expect(backend.commands.at(-1)).toMatchObject({ type: 'room.seek', version: 3,
    payload: { baseVersion: 3, roomItemId: mobileItem.roomItemId, positionMs: 23_000 } });
  expect(audio).toContainEqual({ type: 'seek', generation: load.generation, positionMs: 23_000 });
  await playback.toggle();
  expect(backend.commands.at(-1)).toMatchObject({ type: 'room.play', payload: { positionMs: 23_000 } });
  await playback.requestPause();
  expect(backend.commands.at(-1)?.type).toBe('room.pause');
  await playback.next();
  expect(backend.commands.at(-1)).toMatchObject({ type: 'room.play', payload: { roomItemId: item.roomItemId, positionMs: 0 } });
  await vi.waitFor(() => expect(audio.filter(({ type }) => type === 'load')).toHaveLength(2));
});
