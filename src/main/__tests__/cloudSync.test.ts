import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import type { AddressInfo, Socket } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { CloudApi, CLOUD_ROUTES } from '../cloud/cloudApi';
import { CloudSyncService } from '../cloud/cloudSyncService';
import { cloudSubscriptions, entityKey, parseSnapshot, planSync, type Baseline, type Entity, type Row } from '../cloud/cloudEntities';
import type { RemoteArtwork } from '../catalog/remoteArtwork';
import { LibraryService, NO_ARTWORK } from '../library/libraryService';
import { NetworkBroker } from '../plugin/network';
import { CredentialStore } from '../security/credentialStore';
import { SettingsService } from '../settings/settingsService';
import { createRendererProtocol } from '../windows/appResources';
import { trackKeyToId, type TrackKey } from '../../shared';
import { remoteTestCipher, remoteTestStorage } from './testStorage';
import type { CloudAvatar } from '../../shared/cloud';

const firstAccess = 'session-access-before-refresh';
const secondAccess = 'session-access-after-refresh';
const firstRefresh = 'session-renewal-before-refresh';
const account = { id: 'usr_album', email: 'album@example.com', nickname: '歌单账号', avatar: null, role: 'user' };
const otherAccount = { ...account, id: 'usr_reader', email: 'reader@example.com', nickname: '另一个账号' };
const otherAccess = 'reader-session-access';
const hello = { service: 'noramusic', apiVersion: 'v1', serverInstanceId: 'cloud-tests' };
const expiry = { expiresAt: '2027-01-01T08:00:00Z', refreshExpiresAt: '2027-02-01T08:00:00Z' };
const legacyForm = { id: 'pl_legacy', title: '旧云歌单', description: '', version: 1, entries: [] };
const cleanup: Array<() => void | Promise<void>> = [];
afterEach(async () => { for (const work of cleanup.splice(0).reverse()) await work(); });

function envelope(response: ServerResponse, data: unknown, status = 200) {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(status >= 400 ? { error: { code: data, retryable: status >= 500 } } : { data, requestId: 'req_test', serverTime: expiry.expiresAt }));
}

interface SentOperation { operationId: string; entityType: string; entityId: string; operation: string; baseVersion: number; payload: unknown }
interface ServerRow { entityType: string; entityId: string; version: number; payload?: unknown }
async function startBackend() {
  const calls: Array<{ path: string; method?: string; payload: unknown; token?: string }> = [];
  const rows = new Map<string, ServerRow>();
  const otherRows = new Map<string, ServerRow>();
  const ledger = new Set<string>();
  const legacy = new Map<string, object>([[legacyForm.id, legacyForm]]);
  const sockets = new Set<Socket>();
  let avatar: CloudAvatar | null = null;
  let photo: Buffer | undefined;
  let batchesUnavailable = false;
  const revoked = new Set<string>();
  let batchGate: { arrived: () => void; wait: Promise<void> } | undefined;
  const handler = async (request: IncomingMessage, response: ServerResponse) => {
    const buffers: Buffer[] = [];
    for await (const part of request) buffers.push(part);
    const payload = buffers.length ? JSON.parse(Buffer.concat(buffers).toString()) : undefined;
    const path = request.url ?? '/';
    const token = request.headers.authorization;
    calls.push({ path, method: request.method, payload, token });
    if (path === CLOUD_ROUTES.health || path === CLOUD_ROUTES.capabilities) return envelope(response, hello);
    if (path === CLOUD_ROUTES.login || path === CLOUD_ROUTES.register) {
      if (path === CLOUD_ROUTES.register && payload.inviteCode !== 'test-invite') return envelope(response, 'INVITE_CODE_INVALID', 403);
      if (payload.email === otherAccount.email) {
        revoked.delete(`Bearer ${otherAccess}`);
        return envelope(response, { account: otherAccount, session: { ...expiry, accessToken: otherAccess, refreshToken: 'reader-session-refresh' } });
      }
      revoked.delete(`Bearer ${secondAccess}`);
      return envelope(response, { account: { ...account, avatar }, session: { ...expiry, accessToken: firstAccess, refreshToken: firstRefresh } }, path === CLOUD_ROUTES.register ? 201 : 200);
    }
    if (path === CLOUD_ROUTES.refresh) return envelope(response, { accountId: account.id, session: {
      ...expiry, accessToken: secondAccess, refreshToken: 'session-renewal-after-refresh',
    } });
    if (!token || ![`Bearer ${secondAccess}`, `Bearer ${otherAccess}`].includes(token) || revoked.has(token)) return envelope(response, 'AUTH_EXPIRED', 401);
    const isOther = token === `Bearer ${otherAccess}`;
    const entities = isOther ? otherRows : rows;
    if (path === CLOUD_ROUTES.account) return envelope(response, isOther ? otherAccount : { ...account, avatar });
    if (path === CLOUD_ROUTES.avatar && !isOther && photo) {
      response.writeHead(200, { 'content-type': 'image/png' }).end(photo);
      return;
    }
    if (path === CLOUD_ROUTES.logout) { revoked.add(token); response.writeHead(204).end(); return; }
    const cursor = () => Math.max(0, ...[...entities.values()].map((row) => row.version));
    if (path === CLOUD_ROUTES.summary) return envelope(response, { serverCursor: cursor(), entityCount: entities.size, habitEventCount: 0 });
    if (path === CLOUD_ROUTES.snapshot) return envelope(response, { cursor: cursor(), schemaVersion: 1,
      entities: [...entities.values()].filter((row) => 'payload' in row), tombstones: [...entities.values()].filter((row) => !('payload' in row)) });
    if (path === CLOUD_ROUTES.batch) {
      if (batchesUnavailable) return envelope(response, 'SERVICE_UNAVAILABLE', 503);
      const gate = batchGate;
      if (gate) {
        batchGate = undefined;
        gate.arrived();
        await gate.wait;
      }
      const operations = payload.operations as SentOperation[];
      for (const op of operations) {
        if (ledger.has(op.operationId)) continue;
        ledger.add(op.operationId);
        const key = `${op.entityType}/${op.entityId}`;
        entities.set(key, { entityType: op.entityType, entityId: op.entityId, version: (entities.get(key)?.version ?? 0) + 1,
          ...(op.operation === 'upsert' && { payload: op.payload }) });
      }
      return envelope(response, { ackedOperationIds: operations.map((op) => op.operationId), ackedEventIds: [], nextCursor: cursor(), changes: [], conflicts: [] });
    }
    if (path === CLOUD_ROUTES.playlists) return envelope(response, isOther ? [] : [...legacy.values()]);
    if (path === `${CLOUD_ROUTES.playlists}/${legacyForm.id}` && request.method === 'PUT') {
      if (payload.baseVersion !== 1) return envelope(response, 'VERSION_CONFLICT', 409);
      const result = { ...legacyForm, ...payload, version: 2 };
      legacy.set(legacyForm.id, result);
      return envelope(response, result);
    }
    if (path === `${CLOUD_ROUTES.playlists}/${legacyForm.id}` && request.method === 'DELETE') {
      if (payload.baseVersion !== 2) return envelope(response, 'VERSION_CONFLICT', 409);
      legacy.delete(legacyForm.id);
      response.writeHead(204).end(); return;
    }
    envelope(response, 'NOT_FOUND', 404);
  };
  const http = createServer((request, response) => void handler(request, response).catch(() => envelope(response, 'BAD_REQUEST', 400)));
  http.on('connection', (socket) => { sockets.add(socket); socket.once('close', () => sockets.delete(socket)); });
  http.listen(0, '127.0.0.1');
  await once(http, 'listening');
  cleanup.push(() => new Promise<void>((done) => { for (const socket of sockets) socket.destroy(); http.close(() => done()); }));
  return {
    base: `http://127.0.0.1:${(http.address() as AddressInfo).port}`, calls, rows, otherRows,
    setAvatar(value: CloudAvatar, image?: Buffer) { avatar = value; photo = image; },
    failBatches(value: boolean) { batchesUnavailable = value; },
    holdNextBatch() {
      let notify!: () => void;
      let release!: () => void;
      const arrived = new Promise<void>((resolve) => { notify = resolve; });
      const wait = new Promise<void>((resolve) => { release = resolve; });
      batchGate = { arrived: notify, wait };
      cleanup.push(release);
      return { arrived, release };
    },
  };
}

async function host() {
  const { storage, rows } = remoteTestStorage();
  const cipher = remoteTestCipher();
  const settings = new SettingsService(storage);
  const credentials = new CredentialStore(storage, cipher);
  const library = new LibraryService(storage, '/unused', () => {});
  const service = new CloudSyncService(new CloudApi(new NetworkBroker()), settings, credentials, storage, library,
    () => [{ kind: 'source', name: '公开订阅', url: 'https://catalog.example.org/music.js' },
      { kind: 'source', name: '私人订阅', url: 'https://catalog.example.org/music.js?token=do-not-upload' }], () => {});
  cleanup.push(() => service.close());
  await service.restore();
  return { settings, service, library, storage, cipher, rows };
}

const music: TrackKey = { kind: 'remote', platform: 'kw', trackId: '12345' };
const song = { id: trackKeyToId(music), key: music, title: '北方', artists: ['歌手'], artistText: '歌手', durationMs: 21_000,
  artwork: NO_ARTWORK, localDisplayPath: '/private/music/source.mp3' };
const auth = { email: account.email, password: 'nonproduction-password' };

function mobileRecent(key: string, playedAt: string): ServerRow {
  return { entityType: 'recent', entityId: key, version: 1,
    payload: { track: { schemaVersion: 1, key, title: `手机曲目 ${key}`, artistNames: ['歌手'] }, playedAt } };
}

describe('NoraMusic cloud adapter', () => {
  it('checks both service routes and uses invite registration, 401 rotation, account, and server logout', async () => {
    const backend = await startBackend();
    const { service, settings, rows } = await host();
    expect(await service.testServer({ url: backend.base })).toMatchObject({ serverInstanceId: hello.serverInstanceId, latencyMs: expect.any(Number) });
    expect(settings.snapshot().cloudServerUrl).toBe('');
    await service.saveServer({ url: backend.base });
    await expect(service.signIn({ ...auth, inviteCode: 'wrong' }, true)).rejects.toThrow('邀请码无效');
    expect((await service.signIn({ ...auth, inviteCode: 'test-invite' }, true)).account?.id).toBe(account.id);
    expect((await service.account()).account?.nickname).toBe(account.nickname);
    expect(backend.calls.filter(({ path }) => path === CLOUD_ROUTES.refresh)).toEqual([
      expect.objectContaining({ payload: { refreshToken: firstRefresh }, token: undefined }),
    ]);
    expect(backend.calls).toContainEqual(expect.objectContaining({ path: CLOUD_ROUTES.account, token: `Bearer ${secondAccess}` }));
    expect(JSON.stringify([...rows.values()])).not.toMatch(/session-access|session-renewal|nonproduction-password|test-invite/);
    expect(JSON.stringify(service.snapshot())).not.toMatch(/accessToken|refreshToken/);
    expect((await service.signOut()).account).toBeNull();
    expect(backend.calls).toContainEqual(expect.objectContaining({ path: CLOUD_ROUTES.logout, method: 'POST' }));
    expect(rows.has('desktop-credentials:cloud')).toBe(false);
  });

  it('refreshes an avatar-only change, reads the authenticated crop, and drops it when the account changes', async () => {
    const backend = await startBackend();
    const { service } = await host();
    const preset = { kind: 'preset', presetId: 'headphones_sky' } as const;
    backend.setAvatar(preset);
    await service.saveServer({ url: backend.base });
    expect((await service.signIn(auth)).account?.avatar).toEqual(preset);

    const photo = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aP1sAAAAASUVORK5CYII=', 'base64');
    const custom = { kind: 'custom', hash: createHash('sha256').update(photo).digest('hex') } as const;
    backend.setAvatar(custom, Buffer.from('an earlier image'));
    expect(await service.syncNow()).toMatchObject({ phase: 'synced', account: { avatar: custom }, avatarUrl: null });

    backend.setAvatar(custom, photo);
    const { avatarUrl } = await service.account();
    expect(avatarUrl).toMatch(/^app:\/\/noramusic\/account-avatar\//);
    const protocol = createRendererProtocol('/unused', '/unused', {} as RemoteArtwork, undefined, undefined,
      (id) => service.readAccountAvatar(id));
    const response = await protocol(new Request(avatarUrl!));
    expect(response.headers.get('content-type')).toBe('image/png');
    expect(Buffer.from(await response.arrayBuffer())).toEqual(photo);
    expect(backend.calls).toContainEqual(expect.objectContaining({ path: CLOUD_ROUTES.avatar, token: `Bearer ${secondAccess}` }));

    const avatarRequests = backend.calls.filter(({ path }) => path === CLOUD_ROUTES.avatar).length;
    expect((await service.syncNow()).avatarUrl).toBe(avatarUrl);
    expect(backend.calls.filter(({ path }) => path === CLOUD_ROUTES.avatar)).toHaveLength(avatarRequests);
    expect((await service.signIn({ ...auth, email: otherAccount.email })).avatarUrl).toBeNull();
    expect((await protocol(new Request(avatarUrl!))).status).toBe(404);
  });

  it('retries with the same operation IDs after a restart, applies tombstones, and updates/deletes legacy playlists', async () => {
    const backend = await startBackend();
    const { service, library, storage, cipher, settings } = await host();
    await library.rememberRemote([{ track: song, sourceBinding: { providerPayload: 'private-session-data' } }]);
    await library.favorite(music, true);
    const playlist = await library.createPlaylist('远程收藏');
    await library.editPlaylist(playlist.id, music, true);
    await service.saveServer({ url: backend.base });
    await service.signIn(auth);
    backend.failBatches(true);
    await expect(service.syncNow()).rejects.toThrow(/暂不可用/);
    const first = backend.calls.find(({ path }) => path === CLOUD_ROUTES.batch)!;
    expect(JSON.stringify(first.payload)).not.toMatch(/private-session-data|localDisplayPath|do-not-upload/);
    const firstOps = (first.payload as { operations: SentOperation[] }).operations;
    expect(firstOps.map(({ entityType }) => entityType)).toEqual(['favorite', 'library-playlist', 'source-subscription']);
    await service.close();
    backend.failBatches(false);
    const restarted = new CredentialStore(storage, cipher);
    await restarted.restore();
    const service2 = new CloudSyncService(new CloudApi(new NetworkBroker()), settings, restarted, storage, library,
      () => [{ kind: 'source', name: '公开订阅', url: 'https://catalog.example.org/music.js' }], () => {});
    cleanup.push(() => service2.close());
    await service2.restore();
    expect(await service2.syncNow()).toMatchObject({ phase: 'synced', pendingCount: 0, lastSyncedAt: expect.any(String) });
    const second = backend.calls.filter(({ path }) => path === CLOUD_ROUTES.batch)[1];
    expect(second.payload).toEqual(first.payload);
    expect(library.playlist('cloud-v1-pl_legacy')?.playlist.name).toBe('旧云歌单');
    expect(service2.snapshot().subscriptions).toEqual([{ kind: 'source', name: '公开订阅', url: 'https://catalog.example.org/music.js', installed: true }]);
    await library.editPlaylist('cloud-v1-pl_legacy', music, true);
    await service2.syncNow();
    expect(backend.calls.find(({ method }) => method === 'PUT')?.payload).toMatchObject({ baseVersion: 1, title: '旧云歌单', entries: [{ trackKey: 'kw:12345' }] });
    await library.deletePlaylist('cloud-v1-pl_legacy');
    backend.rows.set('favorite/kw:12345', { entityType: 'favorite', entityId: 'kw:12345', version: 2 });
    await service2.syncNow();
    expect(backend.calls.find(({ method }) => method === 'DELETE')?.payload).toMatchObject({ baseVersion: 2 });
    expect(library.snapshot().favoriteTrackIds).not.toContain(song.id);
    expect(library.remoteTrack(music)?.sourceBinding).toEqual({ providerPayload: 'private-session-data' });
    expect(library.playlist('cloud-v1-pl_legacy')).toBeUndefined();
  });

  it('pauses both categories, preserves the library, and picks up changes after re-enabling', async () => {
    const backend = await startBackend();
    const { service, settings, library } = await host();
    await service.saveServer({ url: backend.base });
    await service.signIn(auth);
    await settings.patch({ cloudSyncPlaylists: false, cloudSyncPlugins: false });
    service.settingsChanged();
    const playlist = await library.createPlaylist('休息一下');
    expect(() => service.syncNow()).toThrow(/开启一种/);
    expect(backend.calls.filter(({ path }) => path === CLOUD_ROUTES.batch)).toHaveLength(0);
    expect(library.playlist(playlist.id)).toBeDefined();
    await settings.patch({ cloudSyncPlaylists: true });
    service.settingsChanged();
    await service.syncNow();
    expect(backend.rows.get(`library-playlist/${playlist.id}`)).toMatchObject({ payload: { title: '休息一下' } });
    expect([...backend.rows.keys()]).toHaveLength(1);
  });

  it('merges mobile recents with desktop plays by their original time and removes cloud tombstones', async () => {
    const backend = await startBackend();
    const { service, library } = await host();
    await library.rememberRemote([{
      track: song,
      artworkSource: { url: 'https://covers.example.com/song.jpg', lookup: false, provider: 'catalog.example' },
    }]);
    await library.played('desktop-play', song);
    const [desktopPlay] = library.snapshot().recentHistory;
    const older = '2025-03-01T03:04:05.123456Z';
    backend.rows.set('recent/kw:phone', mobileRecent('kw:phone', older));
    backend.rows.set('recent/kw:12345', mobileRecent('kw:12345', older));
    backend.rows.set('recent/kw:legacy', mobileRecent('kw:legacy', '1970-01-01T00:00:01.000Z'));
    backend.rows.set('recent/kw:invalid', mobileRecent('kw:invalid', 'unknown'));
    await service.saveServer({ url: backend.base });
    await service.signIn(auth);
    await service.syncNow();

    const history = () => library.snapshot().recentHistory;
    expect(history()).toEqual([
      expect.objectContaining({ playId: desktopPlay.playId, playedAtMs: desktopPlay.playedAtMs }),
      expect.objectContaining({ playedAtMs: Date.parse(older), track: expect.objectContaining({ title: '手机曲目 kw:phone' }) }),
      expect.objectContaining({ playedAtLabel: '时间未知', track: expect.objectContaining({ title: '手机曲目 kw:legacy' }) }),
    ]);
    expect(library.track({ kind: 'remote', platform: 'kw', trackId: 'phone' })?.title).toBe('手机曲目 kw:phone');
    const first = history();
    expect(backend.rows.get('recent/kw:12345')).toMatchObject({
      entityType: 'recent',
      entityId: 'kw:12345',
      payload: {
        track: { schemaVersion: 1, key: 'kw:12345', title: '北方', artistNames: ['歌手'], coverUrl: 'https://covers.example.com/song.jpg' },
        playedAt: new Date(desktopPlay.playedAtMs).toISOString(),
      },
    });
    const batchCountAfterFirst = backend.calls.filter(({ path }) => path === CLOUD_ROUTES.batch).length;
    await service.syncNow();
    expect(history()).toEqual(first);
    expect(backend.calls.filter(({ path }) => path === CLOUD_ROUTES.batch)).toHaveLength(batchCountAfterFirst);

    backend.rows.set('recent/kw:phone', { entityType: 'recent', entityId: 'kw:phone', version: 2 });
    backend.rows.set('recent/kw:12345', { entityType: 'recent', entityId: 'kw:12345', version: 3 });
    await service.syncNow();
    expect(history()).toEqual([first[0], first[2]]);
  });

  it('keeps the newest 200 synced songs, restores them offline, and hides them outside their account', async () => {
    const backend = await startBackend();
    const { service, library, settings, storage, cipher } = await host();
    for (let index = 0; index < 201; index++) {
      const key = `kw:phone-${index}`;
      backend.rows.set(`recent/${key}`, mobileRecent(key, new Date(Date.UTC(2025, 2, 1, 0, index)).toISOString()));
    }
    backend.otherRows.set('recent/kw:other', mobileRecent('kw:other', '2025-03-02T00:00:00Z'));
    await service.saveServer({ url: backend.base });
    await service.signIn(auth);
    await service.syncNow();

    const history = library.snapshot().recentHistory;
    expect(history).toHaveLength(200);
    expect(history[0].track.title).toBe('手机曲目 kw:phone-200');
    expect(history.at(-1)?.track.title).toBe('手机曲目 kw:phone-1');
    await service.close();

    const credentials = new CredentialStore(storage, cipher);
    const restoredLibrary = new LibraryService(storage, '/unused', () => {});
    await Promise.all([credentials.restore(), restoredLibrary.restore()]);
    const restored = new CloudSyncService(new CloudApi(new NetworkBroker()), settings, credentials, storage, restoredLibrary, () => [], () => {});
    cleanup.push(() => restored.close());
    const beforeRestore = backend.calls.length;
    await restored.restore();
    expect(backend.calls).toHaveLength(beforeRestore);
    expect(restoredLibrary.snapshot().recentHistory).toEqual(history);

    await settings.patch({ cloudSyncPlaylists: false });
    restored.settingsChanged();
    expect(restoredLibrary.snapshot().recentHistory).toEqual([]);
    await restored.syncNow();
    expect(restoredLibrary.snapshot().recentHistory).toEqual([]);
    await settings.patch({ cloudSyncPlaylists: true });
    restored.settingsChanged();
    expect(restoredLibrary.snapshot().recentHistory).toEqual(history);

    await restored.signIn({ ...auth, email: otherAccount.email });
    expect(restoredLibrary.snapshot().recentHistory).toEqual([]);
    await restored.syncNow();
    expect(restoredLibrary.snapshot().recentHistory.map(({ track }) => track.title)).toEqual(['手机曲目 kw:other']);
    await restored.signOut();
    expect(restoredLibrary.snapshot().recentHistory).toEqual([]);
  });

  it('syncs a mobile Qishui import beside a self-created playlist and preserves its source on edit', async () => {
    const backend = await startBackend();
    const { service, library } = await host();
    const importedId = 'catalog-playlist:qs:7340000000000000000';
    const customId = 'local-123456';
    const tracks = Array.from({ length: 437 }, (_, index) => ({
      schemaVersion: 1, key: `qs:${index + 1}`, title: `曲目 ${index + 1}`, artistNames: ['歌手'],
      ...(index === 0 ? { coverUrl: 'https://covers.example.com/track.jpg' } : {}),
    }));
    const source = { platform: 'qs', origins: ['imported'], coverUrl: 'https://covers.example.com/qishui.jpg' };
    const importedKey = `library-playlist/${importedId}`;
    backend.rows.set(importedKey, { entityType: 'library-playlist', entityId: importedId, version: 1,
      payload: { id: importedId, title: '我喜欢', ...source, tracks } });
    backend.rows.set(`library-playlist/${customId}`, { entityType: 'library-playlist', entityId: customId, version: 1,
      payload: { id: customId, title: '自建歌单', origins: ['local'], tracks: [] } });
    await service.saveServer({ url: backend.base });
    await service.signIn(auth);
    await service.syncNow();

    expect(library.snapshot().playlists.filter(({ custom }) => custom)).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: importedId, name: '我喜欢', trackCount: 437 }),
      expect.objectContaining({ id: customId, name: '自建歌单' }),
    ]));
    expect(library.playlist(importedId)?.tracks.map(({ key }) => key)).toEqual(
      tracks.map((_, index) => ({ kind: 'remote', platform: 'qs', trackId: String(index + 1) })),
    );
    expect(backend.rows.get(importedKey)?.version).toBe(1);

    await library.updatePlaylist(importedId, { name: '汽水歌单' });
    await service.syncNow();
    expect(backend.rows.get(importedKey)).toMatchObject({ version: 2,
      payload: { id: importedId, title: '汽水歌单', ...source, tracks } });

    backend.rows.set(importedKey, { entityType: 'library-playlist', entityId: importedId, version: 3 });
    await service.syncNow();
    expect(library.playlist(importedId)).toBeUndefined();
    expect(library.playlist(customId)?.playlist.name).toBe('自建歌单');
  });

  it('keeps edits made during an upload and sends them on the next sync', async () => {
    const backend = await startBackend();
    const { service, library } = await host();
    await library.rememberRemote([{
      track: song,
      artworkSource: { url: 'https://covers.example.com/song.jpg', lookup: false, provider: 'catalog.example' },
    }]);
    await library.favorite(music, true);
    await service.saveServer({ url: backend.base });
    await service.signIn(auth);
    const gate = backend.holdNextBatch();
    const running = service.syncNow();
    void running.catch(() => {});
    try {
      await gate.arrived;
      await library.favorite(music, false);
    } finally {
      gate.release();
    }
    await running;
    expect(library.cloudCollections().favoriteTrackIds).not.toContain(song.id);
    await service.syncNow();
    const saved = backend.rows.get('favorite/kw:12345');
    expect(saved?.version).toBe(2);
    expect(saved).not.toHaveProperty('payload');
  });

  it('leaves inherited local collections and subscriptions out of a different account', async () => {
    const backend = await startBackend();
    const { service, library } = await host();
    await library.rememberRemote([{
      track: song,
      artworkSource: { url: 'https://covers.example.com/song.jpg', lookup: false, provider: 'catalog.example' },
    }]);
    await library.favorite(music, true);
    const previous = await library.createPlaylist('第一个账号的歌单');
    await service.saveServer({ url: backend.base });
    await service.signIn(auth);
    await service.syncNow();
    await service.signOut();

    await service.signIn({ ...auth, email: otherAccount.email });
    await service.syncNow();
    expect(backend.otherRows.size).toBe(0);
    expect(library.playlist(previous.id)).toBeDefined();
    expect(library.cloudCollections().favoriteTrackIds).toContain(song.id);

    const added = await library.createPlaylist('第二个账号的歌单');
    await service.syncNow();
    expect([...backend.otherRows.keys()]).toEqual([`library-playlist/${added.id}`]);
    await service.signOut();
    await service.signIn(auth);
    await service.syncNow();
    expect(backend.rows.has(`library-playlist/${previous.id}`)).toBe(true);
    expect(backend.rows.has(`library-playlist/${added.id}`)).toBe(false);
  });
});

describe('cloud merge and projection', () => {
  it('merges independent playlist edits and keeps the removal of a track in either revision', () => {
    const track = (key: string) => ({ schemaVersion: 1 as const, key, title: key, artistNames: ['A'] });
    const value = (keys: string[]): Entity => ({ type: 'library-playlist', id: 'test', value: { title: '列表', description: '', tracks: keys.map(track) } });
    const prior = value(['kw:keep', 'kw:local-removal', 'kw:remote-removal']);
    const current = value(['kw:keep', 'kw:remote-removal', 'kw:local-added']);
    const incoming = value(['kw:keep', 'kw:local-removal', 'kw:remote-added']);
    const key = entityKey(prior);
    const baseline: Baseline = { row: { ...prior, version: 4 }, local: prior };
    const remote: Row = { ...incoming, version: 5 };
    const [op] = planSync(new Map([[key, current]]), new Map([[key, remote]]), new Map([[key, baseline]]), new Map());
    expect(op).toMatchObject({ baseVersion: 5, entity: { value: { tracks: ['kw:keep', 'kw:local-added', 'kw:remote-added'].map((key) => expect.objectContaining({ key })) } } });
    expect(planSync(new Map([[key, current]]), new Map([[key, { ...remote, value: null }]]), new Map([[key, baseline]]), new Map())).toEqual([]);
  });

  it('reads the actual mobile v2 format and skips non-public subscription URLs', () => {
    const raw = parseSnapshot({ cursor: 5, schemaVersion: 1, entities: [{ entityType: 'favorite', entityId: 'kw:12345', version: 5,
      payload: { track: { schemaVersion: 1, key: 'kw:12345', title: '北方', artistNames: ['歌手'], coverUrl: 'http://localhost/private' } } }], tombstones: [] });
    expect(raw.rows.get('favorite/kw:12345')).toMatchObject({ value: { track: { title: '北方' } } });
    expect(JSON.stringify([...raw.rows.values()])).not.toContain('localhost');
    expect(cloudSubscriptions([{ kind: 'source', name: '敏感订阅', url: 'https://mirror.example.org/api?key=secret' },
      { kind: 'repository', name: '内网', url: 'https://10.0.0.8/registry.json' }])).toEqual([]);
  });
});
