import { lstat, mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { trackKeyToId, type MusicSourceDTO, type TrackKey, type TrackSummary } from '../../shared';
import { CatalogService } from '../catalog/catalogService';
import { CommandRegistry } from '../commands/commandRegistry';
import { LibraryService, NO_ARTWORK } from '../library/libraryService';
import { MediaBroker } from '../playback/mediaBroker';
import { PlaybackCoordinator } from '../playback/playbackCoordinator';
import { LxService } from '../plugin/lxService';
import { NetworkBroker } from '../plugin/network';
import { createEmptyBootstrapSnapshot } from '../runtime/defaultSnapshot';
import { DesktopRuntime } from '../runtime/desktopRuntime';
import { SettingsService } from '../settings/settingsService';
import { CacheService } from '../storage/cacheService';
import { DownloadService } from '../storage/downloadService';
import { StorageManagerService } from '../storage/storageManagerService';
import { WindowManager } from '../windows/windowManager';
import { remoteTestStorage } from './testStorage';

function trackFor(key: TrackKey, artwork = NO_ARTWORK as TrackSummary['artwork']): TrackSummary {
  return { id: trackKeyToId(key), key, artwork, title: 'Test title', artists: ['Artist'], artistText: 'Artist', durationMs: null };
}

const online = trackFor({ kind: 'remote', platform: 'wy', trackId: '12345' });
const origin = 'app://noramusic';

async function commandFixture(root: string, mode: 'none' | 'unselected' | 'unsupported' | 'needsPermission' = 'none') {
  const { storage } = remoteTestStorage();
  const library = new LibraryService(storage, root, () => {});
  const settings = new SettingsService(storage);
  const sources = new LxService({
    storage, library, network: new NetworkBroker(), root,
    transport: () => { throw new Error('The runner must not start'); },
    plugins: {
      lxImporter: () => mode === 'none' ? undefined : { pluginId: 'importer', state: 'ready', importOnly: true },
      playbackSources: () => [], preparePlaybackSource: async () => {}, preflightPlaybackSource: () => {},
      resolvePlaybackSource: async () => { throw new Error('Unexpected plugin resolver'); },
      testPlaybackSource: async () => undefined, uninstallPlugin: async () => ({ plugins: [], repos: [] }),
    },
    changed: () => {}, activeChanged: () => {},
  });
  if (mode === 'unsupported' || mode === 'needsPermission') {
    const dto: MusicSourceDTO = {
      id: 'lx-test', name: 'Test source', short: 'Test', protocol: 'lx', supportedInV1: true, version: '1.0.0', author: 'Fixture',
      description: '', originType: 'file', scriptDigest: 'fixture', active: false, handshakeStatus: 'ready',
      approvedOrigins: [], pendingOrigins: mode === 'needsPermission' ? ['https://media.example'] : [],
      platforms: mode === 'unsupported' ? ['tx'] : ['wy'], qualities: ['flac'],
    };
    await storage.write([
      { namespace: 'lxActive', id: 'active', value: { id: dto.id } },
      { namespace: 'lxSource', id: dto.id, value: { dto, fileName: 'test.js', pendingApiOriginsOnly: true } },
    ]);
  }
  await sources.restore();
  await library.rememberRemote([{ track: online }]);
  const runtime = new DesktopRuntime({ initialSnapshot: createEmptyBootstrapSnapshot() });
  const windows = new WindowManager({ createWindow: () => { throw new Error('Unexpected window'); }, onStateChanged: () => {} });
  const playback = new PlaybackCoordinator({ initial: runtime.snapshot().player, library, storage, media: new MediaBroker(),
    preferred: () => 'flac', send: () => {}, changed: () => {}, position: () => {} });
  const cache = new CacheService(storage, settings, sources.resolve, () => root, () => {}, () => false);
  const downloads = new DownloadService(storage, library, settings, () => root,
    sources.resolve, async () => [], async () => undefined, () => {}, sources.preflightDownload);
  const manager = new StorageManagerService(settings, { download: root, cache: root }, cache, downloads, () => {}, () => {});
  const showItemInFolder = vi.fn();
  const registry = new CommandRegistry({ runtime, windows, library, playback, settings, catalog: new CatalogService(library),
    storageManager: manager, showItemInFolder, roleForSender: (id) => id === 1 ? 'main' : id === 2 ? 'mini' : 'lyric' });
  return { storage, library, downloads, showItemInFolder,
    invoke: (channel: string, payload: unknown, sender = 1) => registry.invoke(sender, channel, payload, origin, true),
    close: async () => { await sources.close(); await manager.close(); registry.dispose(); windows.dispose(); } };
}

it.each([
  ['none', 'SOURCE_REQUIRED', 'openPlugins'],
  ['unselected', 'SOURCE_REQUIRED', 'chooseSource'],
  ['unsupported', 'SOURCE_UNSUPPORTED_PLATFORM', 'chooseSource'],
  ['needsPermission', 'PLUGIN_PERMISSION_REQUIRED', 'grantPermission'],
] as const)('rejects a download with source state %s before writing a task', async (mode, code, action) => {
  const fixture = await commandFixture(tmpdir(), mode);
  try {
    const result = await fixture.invoke('storage:download', { key: online.key, quality: 'flac' });
    expect(result).toMatchObject({ ok: false, error: { code, action, retryable: true } });
    expect(fixture.downloads.list()).toEqual([]);
    expect(await fixture.storage.read('downloads')).toEqual([]);
  } finally { await fixture.close(); }
});

it('creates a playlist with its initial track atomically and keeps the auto cover in sync', async () => {
  const fixture = await commandFixture(tmpdir());
  try {
    const { library, storage, invoke } = fixture;
    const covers = ['a', 'b'].map((trackId) => trackFor({ kind: 'remote', platform: 'wy', trackId }, { kind: 'remote', url: `app://noramusic/remote-art/${trackId}` }));
    await library.rememberRemote(covers.map((track) => ({ track })));
    const [first, second] = covers;
    expect(await invoke('library:createPlaylist', { name: 'Invalid', initialTrackKey: { kind: 'local', fileId: 'missing' } })).toMatchObject({ ok: false });
    expect(await storage.read('playlist')).toEqual([]);
    expect(await invoke('library:createPlaylist', { name: 'Initial track', initialTrackKey: first.key })).toMatchObject({ ok: true,
      data: { trackIds: [first.id], trackCount: 1, artwork: first.artwork, artworkTrackId: first.id } });

    let playlist = await library.createPlaylist('Cover transitions', [online.key]);
    const automatic = library.track(online.key)!.artwork;
    expect(playlist).toMatchObject({ artwork: automatic, artworkTrackId: online.id });
    expect(await storage.read('playlist')).toContainEqual(expect.objectContaining({ id: playlist.id, artwork: NO_ARTWORK }));
    playlist = await library.editPlaylist(playlist.id, first.key, true);
    expect(playlist.artwork).toEqual(first.artwork);
    await library.editPlaylist(playlist.id, second.key, true);
    await library.restore();
    playlist = await library.editPlaylist(playlist.id, first.key, false);
    expect(playlist.artwork).toEqual(second.artwork);
    playlist = await library.editPlaylist(playlist.id, second.key, false);
    expect(playlist).toMatchObject({ artwork: automatic, artworkTrackId: online.id });

    const explicit = { ...playlist, artwork: { kind: 'asset', url: '/custom.svg' }, artworkTrackId: undefined };
    await storage.write([{ namespace: 'playlist', id: explicit.id, value: explicit }]);
    await library.restore();
    expect((await library.editPlaylist(explicit.id, first.key, true)).artwork).toEqual(explicit.artwork);
  } finally { await fixture.close(); }
});

it('reveals only a verified main-window download or scoped local file and rejects replaced files', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'nora-reveal-')));
  const fixture = await commandFixture(root);
  try {
    const stableRoot = join(root, 'music');
    const album = join(stableRoot, 'album');
    await mkdir(album, { recursive: true });
    const localPath = join(album, 'local.mp3');
    const downloadPath = join(root, 'download.mp3');
    await writeFile(localPath, 'audio fixture');
    await writeFile(downloadPath, 'download fixture');
    const local = trackFor({ kind: 'local', fileId: 'file-1' });
    const info = await lstat(downloadPath);
    await fixture.storage.write([
      { namespace: 'root', id: 'root-1', value: { path: stableRoot, dto: { rootId: 'root-1' } } },
      { namespace: 'file', id: local.id, value: { track: local, rootId: 'root-1', path: localPath } },
      { namespace: 'downloads', id: 'task-1', value: { id: 'task-1', root, track: online, status: 'completed', quality: '320k', requested: 'flac',
        receivedBytes: info.size, totalBytes: info.size, audio: { name: 'download.mp3', size: info.size, created: info.birthtimeMs } } },
    ]);
    await fixture.library.restore();
    await fixture.downloads.restore();
    const { invoke, showItemInFolder } = fixture;
    const downloadPayload = { taskId: 'task-1' };
    const localPayload = { key: local.key };
    for (const [channel, payload] of [['storage:revealDownload', downloadPayload], ['library:revealLocalFile', localPayload]] as const) {
      for (const sender of [2, 3]) expect(await invoke(channel, payload, sender)).toMatchObject({ ok: false });
      expect(await invoke(channel, { ...payload, path: downloadPath })).toMatchObject({ ok: false });
    }
    expect(await invoke('storage:revealDownload', { taskId: downloadPath })).toMatchObject({ ok: false });
    expect(await invoke('library:revealLocalFile', { key: { kind: 'local', fileId: 'file-1', path: localPath } })).toMatchObject({ ok: false });
    expect(await invoke('library:revealLocalFile', { key: online.key })).toMatchObject({ ok: false });
    expect(showItemInFolder).not.toHaveBeenCalled();

    expect(await invoke('storage:revealDownload', downloadPayload)).toMatchObject({ ok: true });
    expect(await invoke('library:revealLocalFile', localPayload)).toMatchObject({ ok: true });
    expect(showItemInFolder.mock.calls).toEqual([[downloadPath], [localPath]]);
    expect(fixture.downloads.list()[0]).toMatchObject({ quality: '320k', requestedQuality: 'flac' });
    await rename(downloadPath, join(root, 'retained.mp3'));
    if (process.platform === 'win32') {
      // Directory junctions exercise the same path replacement without requiring Windows symlink privileges.
      const outside = join(root, 'moved-album');
      await rename(album, outside);
      await symlink(outside, album, 'junction');
      await symlink(outside, downloadPath, 'junction');
    } else {
      await symlink(join(root, 'retained.mp3'), downloadPath);
      await rm(localPath);
      await symlink(downloadPath, localPath);
    }
    expect(await invoke('storage:revealDownload', downloadPayload)).toMatchObject({ ok: false, error: { code: 'LOCAL_FILE_MISSING' } });
    expect(await invoke('library:revealLocalFile', localPayload)).toMatchObject({ ok: false, error: { code: 'LOCAL_FILE_MISSING' } });
    expect(showItemInFolder).toHaveBeenCalledTimes(2);
  } finally {
    await fixture.close();
    await rm(root, { recursive: true, force: true });
  }
});
