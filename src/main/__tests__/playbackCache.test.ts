import { mkdtempDisposable, mkdir, readdir, readFile, realpath, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { trackKeyToId, type Quality, type TrackSummary } from '../../shared';
import type { AudioCommand } from '../contracts/audio';
import { LibraryService, NO_ARTWORK } from '../library/libraryService';
import { AUDIO_CACHE_DIR, walkAudio } from '../library/localFiles';
import { MediaBroker, type RemoteMedia } from '../playback/mediaBroker';
import { PlaybackCoordinator, type ResolveRemote } from '../playback/playbackCoordinator';
import { createEmptyBootstrapSnapshot } from '../runtime/defaultSnapshot';
import { SettingsService } from '../settings/settingsService';
import { CacheService } from '../storage/cacheService';
import { DownloadService } from '../storage/downloadService';
import { StorageManagerService } from '../storage/storageManagerService';
import { remoteTestStorage } from './testStorage';

function track(trackId: string): TrackSummary {
  const key = { kind: 'remote', platform: 'wy', trackId } as const;
  return { key, id: trackKeyToId(key), title: trackId, artistText: 'Artist', artists: ['Artist'], durationMs: 180000, artwork: NO_ARTWORK };
}
const songs = ['1', '2', '3'].map(track);
const [song] = songs;
const mpeg = Buffer.concat(Array.from({ length: 16 }, () => Buffer.concat([Buffer.from('fffb9064', 'hex'), Buffer.alloc(413)])));
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });

function partial(start: number, end: number) {
  return new Response(mpeg.subarray(start, end), {
    status: 206, headers: { 'Content-Type': 'audio/mpeg', 'Content-Range': `bytes ${start}-${end - 1}/${mpeg.length}`,
      'Content-Length': String(end - start), ETag: '"v1"' },
  });
}

async function fixture() {
  const directory = await mkdtempDisposable(join(tmpdir(), 'nora-playback-cache-'));
  cleanup.push(() => directory.remove());
  const root = await realpath(directory.path);
  const { storage } = remoteTestStorage();
  const settings = new SettingsService(storage);
  await settings.patch({ prefQuality: '320k' });
  const library = new LibraryService(storage, root, () => {});
  await library.rememberRemote(songs.map(track => ({ track })));
  const open = vi.fn<RemoteMedia['open']>(async ({ range }) => {
    if (!range) return new Response(mpeg, { headers: { 'Content-Type': 'audio/mpeg', 'Content-Length': String(mpeg.length) } });
    const [, start, end] = /^bytes=(\d+)-(\d*)$/.exec(range)!;
    return partial(Number(start), end ? Number(end) + 1 : mpeg.length);
  });
  const resolve = vi.fn<ResolveRemote>(async (_track, quality) => ({ quality, media: { kind: 'remote', sourceId: 'test', open } }));
  const media = new MediaBroker();
  let manager: StorageManagerService;
  const cache = new CacheService(storage, settings, () => manager.path('cache'), () => manager.publish(), path => media.inUse(path));
  const downloads = new DownloadService(storage, library, settings, () => root, resolve, async () => [], async () => undefined, () => {}, async () => {});
  manager = new StorageManagerService(settings, { cache: root, download: root }, cache, downloads, () => {}, () => {});
  cleanup.push(() => manager.close());
  await manager.restore();
  const makePlayer = () => {
    let load!: Extract<AudioCommand, { type: 'load' }>;
    const player = new PlaybackCoordinator({
      storage, library, media, initial: createEmptyBootstrapSnapshot().player,
      changed: () => {}, position: () => {}, send: cmd => { if (cmd.type === 'load') load = cmd; },
      preferred: () => settings.snapshot().prefQuality, offline: t => manager.lookup(t), cache: (t, r) => cache.capture(t, r),
    });
    player.setResolver(resolve);
    cleanup.push(() => player.close());
    const event = (type: 'loaded' | 'playing' | 'ended' | 'error' | 'position', positionMs = 0) => player.audioEvent({
      type, playId: load.playId, generation: load.generation, positionMs, durationMs: 180000, seekable: true,
    });
    const get = (range?: string) => media.handle(new Request(load.mediaUrl, { headers: range ? { range } : {} }));
    return { player, event, get, load: () => load };
  };
  const current = makePlayer();
  async function seed(quality: Quality = '320k') {
    await settings.patch({ prefQuality: quality });
    await current.player.playTrack(song.key, true);
    await (await current.get()).arrayBuffer();
    current.event('loaded');
    current.event('playing');
    await vi.waitFor(() => expect(cache.size).toBe(mpeg.length));
    return (await cache.lookup(song))!.media.path;
  }
  return { root, storage, settings, cache, manager, makePlayer, seed, resolve, open, ...current };
}

it('shares the playback GET and resumes from disk after restart even with a higher preference', async () => {
  const { seed, makePlayer, settings, player, resolve, open, event } = await fixture();
  await seed();
  expect(open).toHaveBeenCalledOnce();
  event('position', 12345);
  await player.close();
  await settings.patch({ prefQuality: 'flac' });
  resolve.mockRejectedValue(new Error('offline'));
  const second = makePlayer();
  await second.player.restore();
  await second.player.resume();
  expect(second.load().positionMs).toBe(12345);
  expect(Buffer.from(await (await second.get()).arrayBuffer())).toEqual(mpeg);
  expect(resolve).toHaveBeenCalledOnce();
  expect(open).toHaveBeenCalledOnce();
});

it('defers deletion while paused and keeps seeking until the file is released', async () => {
  const { seed, player, manager, get, event, cache } = await fixture();
  const path = await seed();
  await player.playTrack(song.key, true);
  await (await get('bytes=0-10')).arrayBuffer();
  event('loaded');
  event('playing');
  player.pause();
  const cleared = await manager.clear();
  expect(cleared.cached).toEqual([]);
  expect(cleared.pendingCacheBytes).toBe(mpeg.length);
  expect(await cache.lookup(song)).toBeUndefined();
  const next = await get('bytes=11-20');
  expect(next.status).toBe(206);
  expect(Buffer.from(await next.arrayBuffer())).toEqual(mpeg.subarray(11, 21));
  await player.playTrack(songs[1].key, true);
  await vi.waitFor(() => expect(cache.size).toBe(0));
  await expect(readFile(path)).rejects.toMatchObject({ code: 'ENOENT' });
});

it('assembles out-of-order, overlapping responses and never commits a hole', async () => {
  const { player, get, cache } = await fixture();
  await player.playTrack(song.key, true);
  for (const range of ['bytes=2000-', 'bytes=0-99', 'bytes=50-199']) await (await get(range)).arrayBuffer();
  expect(await cache.lookup(song)).toBeUndefined();
  await (await get('bytes=200-2048')).arrayBuffer();
  await vi.waitFor(() => expect(cache.size).toBe(mpeg.length));
  expect(await readFile((await cache.lookup(song))!.media.path)).toEqual(mpeg);
});

it('retains the prefix already read when Chromium cancels a range to seek', async () => {
  const { player, open, get, cache } = await fixture();
  open.mockResolvedValueOnce(new Response(new ReadableStream({
    start(controller) { controller.enqueue(mpeg.subarray(0, 256)); },
  }), { status: 206, headers: partial(0, mpeg.length).headers }));
  await player.playTrack(song.key, true);
  const reader = (await get('bytes=0-')).body!.getReader();
  expect((await reader.read()).value?.length).toBe(256);
  await reader.cancel();
  await (await get('bytes=256-')).arrayBuffer();
  await vi.waitFor(() => expect(cache.size).toBe(mpeg.length));
  expect(await readFile((await cache.lookup(song))!.media.path)).toEqual(mpeg);
});

it('does not splice bytes from different versions of a song', async () => {
  const { player, open, get, manager } = await fixture();
  await player.playTrack(song.key, true);
  await (await get('bytes=0-255')).arrayBuffer();
  const changed = partial(256, mpeg.length);
  changed.headers.set('etag', '"v2"');
  open.mockResolvedValueOnce(changed);
  await (await get('bytes=256-')).arrayBuffer();
  expect(manager.snapshot()).toMatchObject({ cached: [], cacheError: expect.any(String) });
});

it('drops the partials from skipped songs without losing the third song', async () => {
  const { player, get, cache, open, event, root } = await fixture();
  for (const item of songs) {
    await player.playTrack(item.key, true);
    await (await get(item === songs[2] ? 'bytes=0-' : 'bytes=0-49')).arrayBuffer();
    event('loaded');
    event('playing');
  }
  event('ended');
  await vi.waitFor(() => expect(cache.tracks().map(t => t.id)).toEqual([songs[2].id]));
  expect(open).toHaveBeenCalledTimes(3);
  await vi.waitFor(async () => expect(await readdir(join(root, AUDIO_CACHE_DIR))).toHaveLength(1));
});

it('tries a quality upgrade, falls back on network failure, and reuses higher quality offline', async () => {
  const { seed, settings, player, resolve, get, event, load } = await fixture();
  await seed();
  await settings.patch({ prefQuality: '128k' });
  expect((await player.playTrack(song.key, true)).quality).toBe('320k');
  expect(resolve).toHaveBeenCalledOnce();
  await settings.patch({ prefQuality: 'flac' });
  resolve.mockRejectedValueOnce(new Error('offline'));
  expect((await player.playTrack(song.key, true)).quality).toBe('320k');
  expect((await player.playTrack(song.key, true)).quality).toBe('flac');
  const initial = load();
  event('error');
  await vi.waitFor(() => expect(load().generation).toBeGreaterThan(initial.generation));
  expect(player.snapshot().quality).toBe('320k');
  expect(Buffer.from(await (await get()).arrayBuffer())).toEqual(mpeg);
  expect(resolve).toHaveBeenCalledTimes(3);
});

it('uses the resolved stream if the user cleared the fallback during a quality upgrade', async () => {
  const { seed, settings, player, manager, resolve, open, get } = await fixture();
  await seed();
  await settings.patch({ prefQuality: 'flac' });
  resolve.mockImplementationOnce(async () => {
    await manager.clear();
    return { quality: '128k', media: { kind: 'remote', sourceId: 'test', open } };
  });
  expect((await player.playTrack(song.key, true)).quality).toBe('128k');
  expect(Buffer.from(await (await get()).arrayBuffer())).toEqual(mpeg);
  expect(open).toHaveBeenCalledTimes(2);
});

it('does not fetch a second stream above the cap, or save the disabled in-flight request', async () => {
  const { player, settings, get, open, cache, resolve } = await fixture();
  await settings.patch({ cacheQualityCap: '128k' });
  expect((await player.playTrack(song.key, true)).quality).toBe('320k');
  await (await get()).arrayBuffer();
  await settings.patch({ cacheQualityCap: 'flac' });
  await player.playTrack(songs[1].key, true);
  await (await get('bytes=0-99')).arrayBuffer();
  await settings.patch({ autoCache: false });
  cache.settingsChanged();
  await settings.patch({ autoCache: true });
  await (await get('bytes=100-')).arrayBuffer();
  await player.close();
  expect(open).toHaveBeenCalledTimes(3);
  expect(resolve).toHaveBeenCalledTimes(2);
  expect(cache.tracks()).toEqual([]);
});

it('replaces truncated files and retries a decoder failure only once', async () => {
  const { seed, player, get, cache, event, load, resolve } = await fixture();
  const path = await seed();
  await truncate(path, 0);
  await player.playTrack(song.key, true);
  expect(cache.tracks()).toEqual([]);
  await (await get()).arrayBuffer();
  await vi.waitFor(() => expect(cache.size).toBe(mpeg.length));
  expect(await readFile(path)).toEqual(mpeg);
  await player.playTrack(song.key, true);
  const initial = load();
  event('error');
  await vi.waitFor(() => expect(load().generation).toBeGreaterThan(initial.generation));
  expect(resolve).toHaveBeenCalledTimes(3);
  expect(cache.tracks()).toEqual([]);
  event('error');
  expect(player.snapshot().status).toBe('error');
});

it('validates legacy cache entries without a timestamp before upgrading their index', async () => {
  const { seed, storage, settings, root, manager, player } = await fixture();
  const path = await seed();
  await player.close();
  await manager.close();
  const [entry] = await storage.read<{ id: string; mtimeMs?: number }>('audio-cache');
  delete entry.mtimeMs;
  const restoreLegacy = async () => {
    await storage.write([{ namespace: 'audio-cache', id: entry.id, value: entry }]);
    const restored = new CacheService(storage, settings, () => root, () => {}, () => false);
    await restored.restore();
    const hit = await restored.lookup(song);
    hit?.media.acquired?.();
    await restored.close();
    return hit;
  };
  expect((await restoreLegacy())?.media.path).toBe(path);
  expect(await storage.read('audio-cache')).toMatchObject([{ mtimeMs: expect.any(Number) }]);
  await writeFile(path, Buffer.alloc(mpeg.length));
  expect(await restoreLegacy()).toBeUndefined();
  expect(await storage.read('audio-cache')).toEqual([]);
});

it('preserves existing favorites when hiding cache files indexed by old library scans', async () => {
  const { root, storage, seed } = await fixture();
  const path = await seed();
  const key = { kind: 'local', fileId: 'legacy' } as const;
  const track = { ...song, key, id: trackKeyToId(key) };
  await storage.write([
    { namespace: 'file', id: track.id, value: { track, path, rootId: 'old' } },
    { namespace: 'favorite', id: track.id, value: track.id },
  ]);
  const restored = new LibraryService(storage, root, () => {});
  await restored.restore();
  expect(restored.snapshot().local.tracks).toEqual([]);
  expect(restored.track(key)?.title).toBe(track.title);
  expect((await restored.favorite(key, false)).favoriteTrackIds).toEqual([]);
});

it('keeps cache files out of library scans and separates active and inactive directory cleanup', async () => {
  const { root, manager, seed } = await fixture();
  const old = await seed();
  const local = join(root, 'local.mp3');
  await writeFile(local, mpeg);
  const found: string[] = [];
  for await (const path of walkAudio(root, new AbortController().signal)) found.push(path);
  expect(found).toEqual([local]);
  const next = join(root, 'other');
  await mkdir(next);
  expect(await manager.setDirectory('cache', next)).toMatchObject({ cacheBytes: 0, inactiveCacheBytes: mpeg.length });
  const current = await seed();
  await manager.clearTracks([song.key]);
  await expect(readFile(current)).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await readFile(old)).toEqual(mpeg);
  await manager.clearOther('inactive');
  await expect(readFile(old)).rejects.toMatchObject({ code: 'ENOENT' });
  expect(manager.snapshot().inactiveCacheBytes).toBe(0);
  expect(await readFile(local)).toEqual(mpeg);
});

it('finishes deferred deletion after a restart even if the cache directory changed', async () => {
  const { seed, storage, manager, settings, root, player } = await fixture();
  const old = await seed();
  await player.playTrack(song.key, true);
  const next = join(root, 'new');
  await mkdir(next);
  await manager.setDirectory('cache', next);
  expect((await manager.clearOther('inactive')).pendingCacheBytes).toBe(mpeg.length);
  expect(await readFile(old)).toEqual(mpeg);

  // Simulate restarting with the persisted index but without the old process's media lease.
  const restored = new CacheService(storage, settings, () => next, () => {}, () => false);
  await restored.restore();
  await restored.close();
  expect(restored.inactiveSize).toBe(0);
  expect(await storage.read('audio-cache')).toEqual([]);
  await expect(readFile(old)).rejects.toMatchObject({ code: 'ENOENT' });
});

it('rejects a truncated response without breaking the player and reports cache failure', async () => {
  const { player, get, manager, open } = await fixture();
  open.mockResolvedValueOnce(new Response(mpeg, { headers: { 'Content-Length': String(mpeg.length + 1) } }));
  await player.playTrack(song.key, true);
  expect(Buffer.from(await (await get()).arrayBuffer())).toEqual(mpeg);
  expect(manager.snapshot()).toMatchObject({ cacheBytes: 0, cached: [], cacheError: expect.any(String) });
});

it('reports disk write failures without disrupting the response or leaving an indexed partial', async () => {
  const { storage, player, get, manager, root } = await fixture();
  const original = storage.write;
  vi.spyOn(storage, 'write').mockImplementation(async entries => {
    if (entries.some(e => e.namespace === 'audio-cache' && e.value)) throw Object.assign(new Error(), { code: 'ENOSPC' });
    await original(entries);
  });
  await player.playTrack(song.key, true);
  expect(Buffer.from(await (await get()).arrayBuffer())).toEqual(mpeg);
  await vi.waitFor(() => expect(manager.snapshot().cacheError).toContain('磁盘空间不足'));
  expect(manager.snapshot().cacheBytes).toBe(0);
  await vi.waitFor(async () => expect(await readdir(join(root, AUDIO_CACHE_DIR))).toEqual([]));
});

it('keeps referenced tracks while bounding temporary metadata across restarts', async () => {
  const { storage } = remoteTestStorage();
  const library = new LibraryService(storage, '/unused', () => {});
  await library.rememberRemote(songs.map(track => ({ track })));
  await library.favorite(song.key, true);
  await library.createPlaylist('Keep', [songs[1].key]);
  await library.limitBrowsedTracks(() => [songs[2].id]);
  const older = track('old');
  await library.rememberRemote([{ track: older }]);
  await library.rememberRemote(Array.from({ length: 5000 }, (_, i) => ({ track: track('new' + i) })));
  const restored = new LibraryService(storage, '/unused', () => {});
  await restored.restore();
  expect(restored.track(older.key)).toBeUndefined();
  for (const t of songs) expect(restored.track(t.key)?.id).toBe(t.id);
  expect(restored.knownTracks()).toHaveLength(5003);
});
