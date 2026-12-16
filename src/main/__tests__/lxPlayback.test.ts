import { mkdtempDisposable } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { trackKeyToId, type Quality, type TrackKey, type TrackSummary } from '../../shared';
import { CatalogService } from '../catalog/catalogService';
import { applyCloudCollections } from '../cloud/applyCloudCollections';
import { parseSnapshot, projectLibrary } from '../cloud/cloudEntities';
import type { HostMusicSourceDTO } from '../contracts/plugin';
import { LibraryService, NO_ARTWORK } from '../library/libraryService';
import { MediaBroker } from '../playback/mediaBroker';
import { PlaybackCoordinator } from '../playback/playbackCoordinator';
import { LxService } from '../plugin/lxService';
import { startGuestRunner } from '../plugin/guestRunner';
import type { NmpPlaybackSourceDeclaration } from '../plugin/manifest';
import { NetworkBroker } from '../plugin/network';
import type { GuestTransportFactory } from '../plugin/runnerClient';
import { sourceTrackRequest } from '../plugin/sourcePackage';
import { createEmptyBootstrapSnapshot } from '../runtime/defaultSnapshot';
import { HostError } from '../runtime/hostError';
import { remoteTestStorage } from './testStorage';

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0)) await close(); });

const hash = '0123456789ABCDEF0123456789ABCDEF';
const highHash = 'ABCDEF0123456789ABCDEF0123456789';
const primary = 'fixture-lx';

function audioResponse() {
  return new Response('ID3fixture', { status: 206, headers: { 'Content-Type': 'audio/mpeg' } });
}

function onlineTrack(platform: string, trackId = '12345'): TrackSummary {
  const key = { kind: 'remote', platform, trackId } as const;
  return { key, id: trackKeyToId(key), title: 'Fixture song', artists: ['Fixture artist'],
    artistText: 'Fixture artist', durationMs: null, artwork: NO_ARTWORK };
}

function pluginSource(id: string, platforms: string[], protocol: 'lx' | 'ceru' = 'lx'): HostMusicSourceDTO {
  return {
    id, name: id, short: id, version: '1.0.0', author: 'Fixture', description: '',
    protocol, supportedInV1: true, originType: 'plugin', scriptDigest: 'same-fixture-digest', pluginState: 'ready',
    active: false, handshakeStatus: 'ready', approvedOrigins: [], pendingOrigins: [], platforms, qualities: ['320k', '128k'],
  };
}

async function fixture(extraSources: HostMusicSourceDTO[] = []) {
  const { storage } = remoteTestStorage();
  const library = new LibraryService(storage, '/unused', () => {});
  const catalog = new CatalogService(library);
  const sources = [pluginSource(primary, ['kg', 'tx']), ...extraSources];
  const declaration = (id: string): NmpPlaybackSourceDeclaration => {
    const source = sources.find((item) => item.id === id)!;
    const platforms = Object.fromEntries(source.platforms.map((platform) => [platform, source.qualities]));
    return source.protocol === 'lx' ? { protocol: 'lx', platforms, mediaPermission: 'media' }
      : { protocol: 'ceru-v3', platforms, mediaPermission: 'media', providerId: id };
  };
  const musicInfo = vi.fn();
  const preflight = vi.fn((id: string, track: TrackSummary, quality: Quality, binding?: Record<string, unknown>) => {
    sourceTrackRequest(declaration(id), id, track, quality, binding);
  });
  const open = vi.fn(async (_id: string) => audioResponse());
  const resolve = vi.fn(async (id: string, track: TrackSummary, preferred: Quality, binding: Record<string, unknown> | undefined, _signal: AbortSignal) => {
    const request = sourceTrackRequest(declaration(id), id, track, preferred, binding);
    musicInfo(request.musicInfo);
    return { quality: request.choices[0], media: { kind: 'remote' as const, sourceId: id, open: async () => open(id) } };
  });
  const activeChanged = vi.fn();
  const createService = () => new LxService({
    root: '/unused', storage, library, catalog, network: new NetworkBroker(),
    transport: () => { throw new Error('Unexpected script runner'); },
    plugins: {
      lxImporter: () => undefined,
      playbackSources: () => sources,
      preparePlaybackSource: async () => {},
      preflightPlaybackSource: preflight,
      resolvePlaybackSource: resolve,
      testPlaybackSource: async () => undefined,
      uninstallPlugin: async () => ({ plugins: [], repos: [] }),
    },
    changed: () => {}, activeChanged,
  });
  await storage.write([{ namespace: 'lxActive', id: 'active', value: { id: primary } }]);
  const plugin = createService();
  await plugin.restore();
  cleanup.push(() => plugin.close());
  return { storage, library, catalog, plugin, musicInfo, preflight, resolve, open, createService, activeChanged, sources };
}

it('plays an old synced Kugou favorite and uses the mobile hashes when they arrive', async () => {
  const { library, plugin, musicInfo } = await fixture();
  const key: TrackKey = { kind: 'remote', platform: 'kg', trackId: hash };
  const wireKey = `kg:${hash}`;
  const favorite = { entityType: 'favorite', entityId: wireKey, version: 1, payload: {
    track: { schemaVersion: 1, key: wireKey, title: 'Fixture song', artistNames: ['Fixture artist'] },
  } };
  const apply = (entities: unknown[]) => library.applyCloudCollections(() => {
    const local = projectLibrary(library);
    const snapshot = parseSnapshot({ schemaVersion: 1, cursor: 1, entities, tombstones: [] });
    return applyCloudCollections(library, local, local, snapshot.rows, new Map(), (value) => ({ namespace: 'test', id: 'mirror', value }));
  });
  await apply([favorite]);
  const track = library.track(key)!;
  const signal = new AbortController().signal;
  await plugin.preflightDownload(track, '128k', false);
  await plugin.resolve(track, '128k', signal);
  expect(musicInfo).toHaveBeenLastCalledWith(expect.objectContaining({ hash, songmid: hash }));

  await apply([favorite, { entityType: 'favorite-lx', entityId: wireKey, version: 1, payload: { lxBindings: {
    [wireKey]: { songmid: hash, hash, qualityHashes: { '320k': highHash }, playableUrl: 'https://media.example.org/private' },
  } } }]);
  expect(library.remoteTrack(key)?.cloudLxBinding).toEqual({ songmid: hash, hash, qualityHashes: { '320k': highHash } });
  await plugin.resolve(track, '320k', signal);
  expect(musicInfo).toHaveBeenLastCalledWith(expect.objectContaining({
    meta: expect.objectContaining({ _qualitys: expect.objectContaining({ '320k': { type: '320k', hash: highHash } }) }),
  }));
});

it('recovers QQ metadata from the same platform and exact song ID', async () => {
  const { library, catalog, plugin, musicInfo } = await fixture();
  const key = { kind: 'remote', platform: 'tx', trackId: '0039MnYb0qxYhV' } as const;
  const track = { key, id: trackKeyToId(key), title: 'Fixture song', artists: ['Fixture artist'],
    artistText: 'Fixture artist', durationMs: null, artwork: NO_ARTWORK };
  await library.rememberRemote([{ track }]);
  const search = vi.fn(async () => ({ items: [
    { platform: 'tx', trackId: 'other-song', sourceBindings: { lx: { songId: 1 } } },
    { platform: 'tx', trackId: key.trackId, sourceBindings: { lx: { songmid: key.trackId, songId: 42, strMediaMid: 'fixture-media-mid' } } },
  ] }));
  catalog.register({
    registration: { pluginId: 'test.qq', pluginName: 'Fixture QQ', providerKey: 'qq', platforms: ['tx'],
      methods: ['search'], generation: 1 },
    search, discover: async () => ({}), getPlaylist: async () => ({}),
  });
  await plugin.resolve(track, '128k', new AbortController().signal);
  expect(search).toHaveBeenCalledOnce();
  expect(musicInfo).toHaveBeenLastCalledWith(expect.objectContaining({ songId: 42, strMediaMid: 'fixture-media-mid' }));
  expect(library.remoteTrack(key)?.sourceBindingProviderId).toBe('test.qq');
});

it('routes by platform and skips unapproved sources, including during download preflight', async () => {
  const standby = pluginSource('standby', ['wy'], 'ceru');
  const blocked = pluginSource('blocked', ['wy'], 'ceru');
  const { plugin, resolve, preflight } = await fixture([blocked, standby]);
  await plugin.activate({ sourceId: blocked.id });
  await plugin.activate({ sourceId: standby.id });
  blocked.pendingOrigins = ['https://needs-approval.example'];
  const track = onlineTrack('wy');
  expect(plugin.list().activeSourceIds).toEqual([primary, blocked.id, standby.id]);
  expect(plugin.list().sources.filter((source) => source.active)).toHaveLength(3);
  await plugin.preflightDownload(track, '128k', false);
  expect(preflight.mock.calls.map(([id]) => id)).toEqual([standby.id]);
  expect(resolve).not.toHaveBeenCalled();
  expect((await plugin.resolve(track, '128k', new AbortController().signal)).media.sourceId).toBe(standby.id);
  expect(resolve.mock.calls.map(([id]) => id)).toEqual([standby.id]);
  await expect(plugin.resolve(onlineTrack('mg'), '128k', new AbortController().signal))
    .rejects.toMatchObject({ code: 'SOURCE_UNSUPPORTED_PLATFORM' });
  await plugin.deactivate({ sourceId: standby.id });
  await expect(plugin.preflightDownload(track, '128k', false))
    .rejects.toMatchObject({ code: 'PLUGIN_PERMISSION_REQUIRED', targetId: blocked.id });
});

it('recovers an LX binding once when a bad media response needs a fallback and reports the last failure', async () => {
  const standby = pluginSource('standby', ['tx']);
  const { plugin, catalog, resolve, open } = await fixture([standby]);
  await plugin.activate({ sourceId: standby.id });
  const recover = vi.spyOn(catalog, 'recoverLxBinding').mockResolvedValue({ strMediaMid: 'other-id' });
  const track = onlineTrack('tx', '0039MnYb0qxYhV');
  open.mockImplementation(async (id) => id === primary
    ? new Response('Not audio', { headers: { 'Content-Type': 'text/html' } }) : audioResponse());
  await plugin.preflightDownload(track, '128k', true);
  expect(resolve.mock.calls.map(([id]) => id)).toEqual([primary, standby.id]);
  expect(resolve.mock.calls.every(([, , , binding]) => binding?.strMediaMid === 'other-id')).toBe(true);
  expect(recover).toHaveBeenCalledOnce();

  open.mockImplementation(async (id) => new Response(null, { status: id === primary ? 503 : 404 }));
  await expect(plugin.resolve(track, '128k', new AbortController().signal, true))
    .rejects.toMatchObject({ code: 'SOURCE_RESOLVE_FAILED', targetId: standby.id, message: expect.stringContaining('404') });
});

it('refreshes an expired URL once when playback has no fallback source', async () => {
  const { plugin, storage, library, open, resolve } = await fixture();
  const track = onlineTrack('kg', hash);
  await library.rememberRemote([{ track }]);
  const playback = new PlaybackCoordinator({
    storage, library, media: new MediaBroker(), send: () => {}, changed: () => {}, position: () => {},
    preferred: () => '128k', initial: createEmptyBootstrapSnapshot().player,
  });
  cleanup.push(() => playback.close());
  playback.setResolver(plugin.resolve);
  open.mockResolvedValueOnce(new Response(null, { status: 403 }));
  expect(await playback.playTrack(track.key, true)).toMatchObject({ status: 'loading', error: null });
  expect(resolve).toHaveBeenCalledTimes(2);

  resolve.mockClear();
  open.mockImplementation(async () => new Response(null, { status: 403 }));
  const another = onlineTrack('kg', highHash);
  await library.rememberRemote([{ track: another }]);
  await expect(playback.playTrack(another.key, true)).rejects.toMatchObject({ code: 'MEDIA_EXPIRED' });
  expect(resolve).toHaveBeenCalledTimes(2);
});

it('passes a resolver error through to fallback and keeps cache entries specific to the source and version', async () => {
  const standby = pluginSource('standby', ['kg']);
  const { plugin, resolve, activeChanged } = await fixture([standby]);
  const track = onlineTrack('kg', hash);
  const signal = new AbortController().signal;
  await plugin.activate({ sourceId: standby.id });
  resolve.mockRejectedValueOnce(new HostError('SOURCE_RESOLVE_FAILED', '曲目暂不可用。', true));
  expect((await plugin.resolve(track, '128k', signal)).media.sourceId).toBe(standby.id);
  expect((await plugin.resolve(track, '128k', signal)).media.sourceId).toBe(primary);
  expect(resolve.mock.calls.map(([id]) => id)).toEqual([primary, standby.id, primary]);

  await plugin.reorderActive({ sourceIds: [standby.id, primary] });
  const carried = await plugin.resolve(track, '128k', signal);
  expect(carried.media.sourceId).toBe(standby.id);
  expect(resolve).toHaveBeenCalledTimes(3);
  await plugin.deactivate({ sourceId: primary });
  expect(activeChanged).toHaveBeenLastCalledWith(expect.objectContaining({ revokedSourceIds: [primary], unavailable: false }));
  expect((await plugin.resolve(track, '128k', signal)).media).toBe(carried.media);
  standby.scriptDigest = 'updated-version';
  plugin.pluginInvalidated(standby.id, true);
  expect(plugin.list().activeSourceIds).toEqual([standby.id]);
  await expect(carried.media.open({ method: 'GET', signal })).rejects.toMatchObject({ name: 'AbortError' });
  await plugin.resolve(track, '128k', signal);
  expect(resolve).toHaveBeenCalledTimes(4);
});

it('migrates the legacy ID and restores the usable sources in the saved order', async () => {
  const backup = pluginSource('backup', ['wy'], 'ceru');
  const unavailable = pluginSource('removed', ['wy'], 'ceru');
  const { plugin, storage, createService } = await fixture([backup, unavailable]);
  expect(plugin.list().activeSourceIds).toEqual([primary]);
  expect(await storage.read('lxActive')).toEqual([{ ids: [primary] }]);
  await plugin.activate({ sourceId: backup.id });
  await plugin.activate({ sourceId: unavailable.id });
  await plugin.reorderActive({ sourceIds: [backup.id, unavailable.id, primary] });
  await plugin.close();
  unavailable.pluginState = 'installedDisabled';
  const restored = createService();
  cleanup.push(() => restored.close());
  await restored.restore();
  expect(restored.list()).toMatchObject({ activeSourceIds: [backup.id, primary], activeSourceId: backup.id });
  expect(await storage.read('lxActive')).toEqual([{ ids: [backup.id, primary] }]);
  restored.pluginInvalidated(backup.id, false);
  expect(restored.list().activeSourceIds).toEqual([primary]);
  await vi.waitFor(async () => expect(await storage.read('lxActive')).toEqual([{ ids: [primary] }]));
});

it('discards a late result and stops the old fallback sequence when sources are reordered', async () => {
  const backup = pluginSource('backup', ['kg']);
  const { plugin, resolve } = await fixture([backup]);
  await plugin.activate({ sourceId: backup.id });
  let reportStarted!: (signal: AbortSignal) => void;
  const started = new Promise<AbortSignal>((done) => { reportStarted = done; });
  let finishResolve!: (result: Awaited<ReturnType<typeof resolve>>) => void;
  const late = new Promise<Awaited<ReturnType<typeof resolve>>>((done) => { finishResolve = done; });
  resolve.mockImplementationOnce(async (_id, _track, _quality, _binding, signal) => {
    reportStarted(signal);
    return late;
  });
  const track = onlineTrack('kg', hash);
  const pending = plugin.resolve(track, '128k', new AbortController().signal);
  const expectCancelled = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  const oldSignal = await started;
  await plugin.reorderActive({ sourceIds: [backup.id, primary] });
  expect(oldSignal.aborted).toBe(true);
  const openLateMedia = vi.fn(async () => audioResponse());
  finishResolve({ quality: '128k', media: { kind: 'remote', sourceId: primary, open: openLateMedia } });
  await expectCancelled;
  expect(openLateMedia).not.toHaveBeenCalled();
  expect(resolve).toHaveBeenCalledOnce();
  expect((await plugin.resolve(track, '128k', new AbortController().signal)).media.sourceId).toBe(backup.id);
});

it('isolates script runners and revokes playback only when the actual source is removed', async () => {
  const temp = await mkdtempDisposable(join(tmpdir(), 'nora-lx-'));
  const { storage } = remoteTestStorage();
  const library = new LibraryService(storage, temp.path, () => {});
  const media = new MediaBroker();
  const send = vi.fn();
  const playback = new PlaybackCoordinator({
    storage, library, media, send, changed: () => {}, position: () => {}, preferred: () => '128k',
    initial: createEmptyBootstrapSnapshot().player,
  });
  const runners = new Map<string, { kill: ReturnType<typeof vi.fn>; requests: ReturnType<typeof vi.fn> }>();
  const transport: GuestTransportFactory = () => {
    let receive: (message: unknown) => void;
    let name: string;
    const kill = vi.fn();
    const requests = vi.fn();
    return {
      onExit: () => {}, onMessage: (listener) => { receive = listener; }, kill,
      post: (raw) => {
        const { type, info, id, session, wire } = raw as { type: string; info: string; id: number; session: string; wire: number };
        let reply: unknown;
        if (type === 'load') {
          name = JSON.parse(info).name;
          runners.set(name, { kill, requests });
          reply = { sources: { wy: { type: 'music', actions: ['musicUrl'], qualitys: ['128k'] } } };
        } else {
          requests();
          reply = name === 'first' ? '' : `https://${name}.example/track.mp3`;
        }
        queueMicrotask(() => receive({ type: 'result', id, session, wire, encoded: JSON.stringify(reply) }));
      },
    };
  };
  const network = new NetworkBroker();
  vi.spyOn(network, 'request').mockImplementation(async ({ url, authorize }) => {
    authorize(new URL(url).origin);
    return audioResponse();
  });
  const service = new LxService({
    root: temp.path, storage, library, network, transport,
    plugins: {
      lxImporter: () => ({ pluginId: 'importer', importOnly: true, state: 'ready' }),
      playbackSources: () => [pluginSource('extra-plugin', ['kg'], 'ceru')], preparePlaybackSource: async () => {},
      preflightPlaybackSource: () => {}, resolvePlaybackSource: async () => { throw new Error('Unexpected plugin resolver'); },
      testPlaybackSource: async () => undefined, uninstallPlugin: async () => ({ plugins: [], repos: [] }),
    },
    changed: () => {},
    activeChanged: (change) => {
      for (const id of change.revokedSourceIds ?? []) media.revokeSource(id);
      playback.sourceChanged(change);
    },
  });
  cleanup.push(async () => { await playback.close(); await service.close(); await temp.remove(); });
  playback.setResolver(service.resolve);
  const script = (name: string) => Buffer.from(`/* @name ${name}\n*/\nlx.on('request', () => '');`);
  const first = await service.importVerified('first.js', script('first'));
  const backup = await service.importVerified('backup.js', script('backup'));
  await Promise.all([service.activate({ sourceId: first.id }), service.activate({ sourceId: backup.id })]);
  await service.activate({ sourceId: 'extra-plugin' });
  await service.reorderActive({ sourceIds: [first.id, backup.id, 'extra-plugin'] });
  const track = onlineTrack('wy');
  await library.rememberRemote([{ track }]);
  await playback.playTrack(track.key, true);
  expect(runners.get('first')?.requests).toHaveBeenCalledOnce();
  expect(runners.get('backup')?.requests).toHaveBeenCalledOnce();
  expect(send).toHaveBeenCalledWith(expect.objectContaining({ type: 'load' }));

  await service.deactivate({ sourceId: first.id });
  expect(runners.get('first')?.kill).toHaveBeenCalledOnce();
  expect(runners.get('backup')?.kill).not.toHaveBeenCalled();
  expect(send.mock.calls.some(([command]) => command.type === 'unload')).toBe(false);
  const signal = new AbortController().signal;
  expect((await service.resolve(track, '128k', signal)).media.sourceId).toBe(backup.id);
  expect(runners.get('backup')?.requests).toHaveBeenCalledOnce();
  await service.deactivate({ sourceId: 'extra-plugin' });
  await service.removeSource({ sourceId: backup.id });
  expect(runners.get('backup')?.kill).toHaveBeenCalledOnce();
  expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'unload' }));
  expect(playback.snapshot().status).toBe('paused');
});

it('captures lx updateAlert events from QuickJS scripts and exposes them in sources snapshot', async () => {
  const temp = await mkdtempDisposable(join(tmpdir(), 'nora-lx-alert-'));
  const { storage } = remoteTestStorage();
  const library = new LibraryService(storage, '/unused', () => {});
  const network = new NetworkBroker();
  const snapshots: ReturnType<LxService['list']>[] = [];
  const transport: GuestTransportFactory = () => {
    let listener: (message: unknown) => void = () => {};
    let alive = true;
    const handle = startGuestRunner((message) => {
      if (alive) queueMicrotask(() => listener(message));
    });
    return {
      onExit: () => {},
      onMessage: (fn) => { listener = fn; },
      post: (message) => { if (alive) queueMicrotask(() => handle(message)); },
      kill: () => { alive = false; },
    };
  };
  const service = new LxService({
    root: temp.path, storage, library, network, transport,
    plugins: {
      lxImporter: () => ({ pluginId: 'com.noramusic.source.luoxue', importOnly: true, state: 'ready' }),
      playbackSources: () => [], preparePlaybackSource: async () => {},
      preflightPlaybackSource: () => {}, resolvePlaybackSource: async () => { throw new Error('Unexpected'); },
      testPlaybackSource: async () => undefined, uninstallPlugin: async () => ({ plugins: [], repos: [] }),
    },
    changed: (snap) => { snapshots.push(snap); },
    activeChanged: () => {},
  });
  cleanup.push(async () => { await service.close(); await temp.remove(); });

  const script = Buffer.from(`/**
 * @name 聆澜测试源
 * @version 9.1.2
 */
lx.on(lx.EVENT_NAMES.request, () => Promise.resolve('https://cdn.example/song.mp3'));
lx.send(lx.EVENT_NAMES.updateAlert, {
  log: '修复酷狗与网易云接口\\n更新地址：https://example.com/lx-v9.2.0.js',
  updateUrl: 'https://example.com/lx-v9.2.0.js',
});
lx.send(lx.EVENT_NAMES.inited, {
  sources: { kg: { type: 'music', actions: ['musicUrl'], qualitys: ['128k', '320k'] } },
});
`);

  const imported = await service.importVerified('linglan.js', script);
  await service.activate({ sourceId: imported.id });
  const listed = service.list().sources.find((s) => s.id === imported.id);
  expect(listed?.updateAlert).toEqual(expect.objectContaining({
    log: '修复酷狗与网易云接口\n更新地址：https://example.com/lx-v9.2.0.js',
    updateUrl: 'https://example.com/lx-v9.2.0.js',
  }));
  expect(snapshots.some((snap) => snap.sources.some((s) => s.id === imported.id && Boolean(s.updateAlert)))).toBe(true);

  await service.removeSource({ sourceId: imported.id });
  expect(service.list().sources.find((s) => s.id === imported.id)).toBeUndefined();
});
