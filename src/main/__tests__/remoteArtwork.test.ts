import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { trackKeyToId, type TrackSummary } from '../../shared';
import { sizedArtworkUrl } from '../../shared/playlistArtwork';
import { CatalogService, type CatalogProvider } from '../catalog/catalogService';
import { RemoteArtwork } from '../catalog/remoteArtwork';
import { applyCloudCollections } from '../cloud/applyCloudCollections';
import { cloudTrack, libraryTrack, parseSnapshot, projectLibrary } from '../cloud/cloudEntities';
import { LibraryService } from '../library/libraryService';
import { MediaBroker } from '../playback/mediaBroker';
import { PlaybackCoordinator } from '../playback/playbackCoordinator';
import { NetworkBroker } from '../plugin/network';
import { createEmptyBootstrapSnapshot } from '../runtime/defaultSnapshot';
import { audioCoverUrl, createAudioProtocol, createRendererProtocol } from '../windows/appResources';
import { remoteTestStorage } from './testStorage';

const lookup = 'https://lookup.example.com/cover?song=42';
const cover = 'https://covers.example.com/album/example.jpg';
const rewrites = { 'images.example.com': 'https://covers.example.com' };
const jpeg = Buffer.from('ffd8ffe000104a464946000101000000', 'hex');

function coverProvider(allowsArtworkOrigin: (origin: string) => boolean, search: CatalogProvider['search']): CatalogProvider {
  return {
    registration: { pluginId: 'catalog.example', pluginName: 'Example', providerKey: 'example', generation: 1,
      platforms: ['qs', 'tx'], methods: ['search'] },
    artworkPrincipal: 'unsigned:original',
    search, searchArtwork: search, allowsArtworkOrigin,
    async discover() { return {}; }, async getPlaylist() { return {}; },
  };
}

class ArtworkNetwork extends NetworkBroker {
  requests: string[] = [];
  offline = false;

  override async request({ url, authorize }: Parameters<NetworkBroker['request']>[0]) {
    this.requests.push(url);
    authorize(new URL(url).origin);
    if (this.offline) throw new Error('offline');
    return url === lookup
      ? new Response('http://images.example.com:81/album/example.jpg')
      : new Response(jpeg);
  }
}

it('upgrades a synced Kuwo thumbnail for playback, reuses it across windows and falls back offline', async () => {
  const thumb = 'https://img2.kuwo.cn/star/albumcover/120/a/b/cover.jpg';
  const large = thumb.replace('/120/', '/1000/');
  const card = thumb.replace('/120/', '/500/');
  const network = new ArtworkNetwork();
  const remote = new RemoteArtwork(network);
  const library = new LibraryService(remoteTestStorage().storage, '/unused', () => {});
  const saved = cloudTrack({ schemaVersion: 1, key: 'kw:42', title: 'Song', artistNames: ['Singer'], coverUrl: thumb });
  await library.rememberRemote([saved]);
  const catalog = new CatalogService(library, undefined, remote);
  const provider = coverProvider(origin => origin === new URL(thumb).origin, vi.fn());
  provider.registration.platforms = ['kw'];
  const stop = catalog.register(provider);
  const render = createRendererProtocol('/unused', '/unused', remote, undefined, (id, size) => catalog.readTrackArtwork(id, size));
  const url = library.trackById(saved.track.id)!.artwork.url;
  const audio = audioCoverUrl(url)!;
  const media = createAudioProtocol('/unused', { current: () => audio, read: render });
  await render(new Request(url));
  await Promise.all([render(new Request(sizedArtworkUrl(url, 'large'))), media(new Request(audio))]);
  expect(network.requests).toEqual([thumb, large]);
  network.offline = true;
  expect((await render(new Request(sizedArtworkUrl(url, 'card')))).headers.get('content-type')).toBe('image/jpeg');
  expect(network.requests).toEqual([thumb, large, card]);
  stop();
  expect((await render(new Request(sizedArtworkUrl(url, 'large')))).headers.get('content-type')).toBe('image/svg+xml');
});

it('shares a cover lookup across sizes without leaking or requesting ungranted variants', async () => {
  const large = 'https://covers.example.com/album/large.webp';
  const network = new ArtworkNetwork();
  const remote = new RemoteArtwork(network);
  const library = new LibraryService(remoteTestStorage().storage, '/unused', () => {});
  const saved = cloudTrack({ schemaVersion: 1, key: 'qs:42', title: 'Song', artistNames: ['Singer'] });
  await library.rememberRemote([saved]);
  const search = vi.fn(async () => ({ items: [
    { platform: 'qs', trackId: '42', artworkUrl: cover, artworkLargeUrl: large },
  ] }));
  const catalog = new CatalogService(library, undefined, remote);
  const allowed = (origin: string) => origin === new URL(cover).origin;
  catalog.register(coverProvider(allowed, search));
  const { id } = saved.track;
  await Promise.all([catalog.readTrackArtwork(id), catalog.readTrackArtwork(id, 'large')]);
  expect(search).toHaveBeenCalledOnce();
  expect(network.requests).toEqual([cover, large]);
  expect(library.remoteTrackById(id)?.artworkSource?.largeUrl).toBe(large);
  expect(JSON.stringify(library.trackById(id))).not.toContain('covers.example.com');

  const ref = remote.issueWithSource(cover, 'denied', new AbortController().signal, allowed, false, undefined,
    { largeUrl: 'https://ungranted.example.com/large.webp' })!;
  expect(ref.source.largeUrl).toBeUndefined();
  expect((await remote.read(ref.artwork.url.split('/').at(-1)!, { size: 'large' }))?.bytes).toEqual(jpeg);
  expect(network.requests).toEqual([cover, large, cover]);
});

it('reuses a resolved cover across app sessions and respects both artwork origins', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'nora-cover-test-'));
  try {
    const network = new ArtworkNetwork();
    const first = new RemoteArtwork(network, directory);
    const signal = new AbortController();
    const origins = new Set([new URL(lookup).origin, new URL(cover).origin]);
    const issue = (artwork: RemoteArtwork, scope: string) =>
      artwork.issue(lookup, scope, signal.signal, (origin) => origins.has(origin), true, rewrites).url.split('/').at(-1)!;
    const key = issue(first, 'first registration');
    expect((await first.read(key))?.bytes).toEqual(jpeg);
    expect(network.requests).toEqual([lookup, cover]);

    network.offline = true;
    const reopened = new RemoteArtwork(network, directory);
    const reopenedKey = issue(reopened, 'new registration');
    expect(reopenedKey).not.toBe(key);
    expect((await reopened.read(reopenedKey))?.bytes).toEqual(jpeg);
    expect(network.requests).toEqual([lookup, cover]);

    origins.delete(new URL(cover).origin);
    expect(await reopened.read(reopenedKey)).toBeUndefined();
    signal.abort();
    const requestCount = network.requests.length;
    expect(await reopened.read(reopenedKey)).toBeUndefined();
    expect(network.requests).toHaveLength(requestCount);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it('counts and clears both disk and memory copies of online artwork', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'nora-cover-clear-'));
  try {
    const network = new ArtworkNetwork();
    const artwork = new RemoteArtwork(network, directory);
    const issue = (service: RemoteArtwork) => service.issue(cover, 'cover', new AbortController().signal, () => true).url.split('/').at(-1)!;
    const id = issue(artwork);
    await artwork.read(id);
    expect(artwork.cacheBytes).toBeGreaterThan(jpeg.length);
    await artwork.clearCache();
    expect(artwork.cacheBytes).toBe(0);
    expect(await artwork.read(id, { cacheOnly: true })).toBeUndefined();
    const reopened = new RemoteArtwork(network, directory);
    expect(await reopened.read(issue(reopened), { cacheOnly: true })).toBeUndefined();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it('returns a home page before resolving its JSON artwork and reuses the downloaded image after restart', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'nora-home-cover-test-'));
  try {
    const endpoint = 'https://lookup.example.com/artist';
    const fallback = 'https://covers.example.com/artist/thumbnail.jpg';
    const large = 'https://covers.example.com/artist/400.jpg';
    const broken = `${endpoint}?missing=1`;
    const userAgent = 'Example catalog mobile browser';
    let recovered = false;
    const network = new NetworkBroker();
    const request = vi.spyOn(network, 'request').mockImplementation(async ({ url, headers, authorize }) => {
      authorize(new URL(url).origin);
      if (url === endpoint || url === broken) {
        if (headers?.['user-agent'] !== userAgent) return new Response('<html></html>');
        if (url === broken && !recovered) return new Response('', { status: 503 });
        return Response.json({ blocks: [
          { type: 'related', thumbnail: fallback },
          { type: 'artist', large: 'https://ungranted.example.com/large.jpg', thumbnail: '//covers.example.com/artist/{size}.jpg' },
        ] });
      }
      expect(headers?.['user-agent']).toBeUndefined();
      expect([large, fallback]).toContain(url);
      return new Response(jpeg);
    });
    const provider = coverProvider((origin) => ['https://lookup.example.com', 'https://covers.example.com'].includes(origin),
      async () => ({}));
    const create = () => {
      const artwork = new RemoteArtwork(network, directory);
      const { storage } = remoteTestStorage();
      const library = new LibraryService(storage, '/unused', () => {});
      const catalog = new CatalogService(library, undefined, artwork);
      const stop = catalog.register({
        ...provider, registration: { ...provider.registration, methods: ['home'] },
        async home({ selection, artworkJsonLookup }) {
          expect(artworkJsonLookup).toBe(true);
          return { nodes: [{
            type: 'image', id: 'avatar', artworkUrl: fallback, artworkLookupUrl: selection === 'missing' ? broken : endpoint,
            artworkLookupJson: {
              path: 'blocks.*', match: { field: 'type', value: 'artist' }, fields: ['large', 'thumbnail'], size: 400, userAgent,
            },
          }] };
        },
      });
      return {
        stop,
        async open(selection?: string) {
          const page = await catalog.home({ pluginId: 'catalog.example', providerKey: 'example', pageId: 'artists', selection }, null);
          const node = page.nodes[0];
          if (node.type !== 'image') throw new Error('Expected artist artwork');
          const id = node.artwork.url.split('/').at(-1)!;
          return () => artwork.read(id);
        },
      };
    };
    const first = create();
    const photo = await first.open();
    expect(request).not.toHaveBeenCalled();
    expect((await photo())?.bytes).toEqual(jpeg);
    expect(request.mock.calls.map(([options]) => options.url)).toEqual([endpoint, large]);
    first.stop();

    const reopened = create();
    const cachedPhoto = await reopened.open();
    expect((await cachedPhoto())?.bytes).toEqual(jpeg);
    expect(request).toHaveBeenCalledTimes(2);
    const unavailable = await reopened.open('missing');
    expect((await unavailable())?.bytes).toEqual(jpeg);
    expect(request.mock.calls.slice(2).map(([options]) => options.url)).toEqual([broken, fallback]);
    reopened.stop();

    const beforeExpiry = create();
    expect((await (await beforeExpiry.open('missing'))())?.bytes).toEqual(jpeg);
    expect(request).toHaveBeenCalledTimes(4);
    beforeExpiry.stop();

    recovered = true;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 6 * 60_000);
    try {
      const afterExpiry = create();
      const refreshed = await afterExpiry.open('missing');
      expect((await refreshed())?.bytes).toEqual(jpeg);
      expect(request.mock.calls.slice(4).map(([options]) => options.url)).toEqual([broken, large]);
      afterExpiry.stop();
    } finally {
      clock.mockRestore();
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it('repairs legacy and cloud tracks on their first cover request and restores cached covers offline', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'nora-track-cover-test-'));
  try {
    const { storage } = remoteTestStorage();
    const cloudTrack = libraryTrack({
      schemaVersion: 1, key: 'qs:1', title: 'Your Eyes', artistNames: ['Singer'], albumTitle: 'Album', durationMs: 251_000,
    });
    const legacyKey = { kind: 'remote', platform: 'qs', trackId: '2' } as const;
    const legacy: TrackSummary = {
      ...cloudTrack, key: legacyKey, id: trackKeyToId(legacyKey), title: 'The Wind Rises',
      artwork: { kind: 'remote', url: `app://noramusic/catalog-art/${'a'.repeat(64)}` },
    };
    const read = async (principal = provider.artworkPrincipal, duringStartup = false) => {
      const library = new LibraryService(storage, join(directory, 'library-art'), () => {});
      await library.restore();
      const remote = new RemoteArtwork(network, join(directory, 'cache'));
      const catalog = new CatalogService(library, undefined, remote);
      let ready!: () => void;
      const activation = new Promise<void>((resolve) => { ready = resolve; });
      let stop: (() => void) | undefined;
      const start = () => {
        stop = catalog.register({ ...provider, artworkPrincipal: principal });
        ready();
      };
      if (duringStartup) catalog.trackProviderStartup(provider.registration.platforms, activation);
      else start();
      const protocol = createRendererProtocol(directory, join(directory, 'library-art'), remote, undefined, (id) => catalog.readTrackArtwork(id));
      return { library, start, stop: () => stop?.(), request: (url: string) => protocol(new Request(url)), protocol };
    };
    const network = new ArtworkNetwork();
    const allowed = new Set([new URL(cover).origin, new URL(lookup).origin]);
    const search = vi.fn(async ({ query }: { query: string }) => {
      const trackId = query.startsWith(cloudTrack.title) ? '1' : '2';
      return { items: [
        { platform: 'qs', trackId: 'wrong', artworkUrl: 'https://covers.example.com/wrong.jpg' },
        { platform: 'tx', trackId, artworkUrl: 'https://covers.example.com/wrong-platform.jpg' },
        { platform: 'qs', trackId, artworkLookupUrl: lookup, artworkLookupOrigins: rewrites },
      ] };
    });
    const provider = coverProvider((origin) => allowed.has(origin), search);

    const initial = new LibraryService(storage, join(directory, 'library-art'), () => {});
    await initial.rememberRemote([{ track: cloudTrack }, { track: legacy }]);
    const playlist = await initial.createPlaylist('Cloud playlist', [cloudTrack.key]);
    await initial.favorite(cloudTrack.key, true);
    await initial.played('recent', legacy);
    const { player } = createEmptyBootstrapSnapshot();
    await storage.write([{ namespace: 'player', id: 'active', value: {
      current: { track: legacy, queueItemId: 'restored' },
      upcoming: [], back: [], positionMs: 1000, mode: player.mode, volume: player.volume, muted: player.muted,
    } }]);
    expect(search).not.toHaveBeenCalled();

    const first = await read();
    const restoredPlayer = new PlaybackCoordinator({
      initial: player, storage, library: first.library, media: new MediaBroker(),
      preferred: () => 'flac', send: () => {}, changed: () => {}, position: () => {},
    });
    await restoredPlayer.restore();
    const recentCover = first.library.snapshot().recentHistory[0].track.artwork.url;
    const favoriteCover = first.library.playlist('pl_fav')!.tracks[0].artwork.url;
    const playlistCover = first.library.snapshot().playlists.find(({ id }) => id === playlist.id)!.artwork.url;
    expect(recentCover).toBe(restoredPlayer.snapshot().track?.artwork.url);
    expect(playlistCover).toBe(favoriteCover);
    expect(search).not.toHaveBeenCalled();
    expect((await first.request(legacy.artwork.url)).headers.get('content-type')).toBe('image/svg+xml');
    const [recent, favorite, card] = await Promise.all([first.request(recentCover), first.request(favoriteCover), first.request(playlistCover)]);
    for (const response of [recent, favorite, card]) {
      expect(response.headers.get('content-type')).toBe('image/jpeg');
      expect(Buffer.from(await response.arrayBuffer())).toEqual(jpeg);
    }
    expect(search.mock.calls.map(([{ query }]) => query).sort()).toEqual(['The Wind Rises Singer', 'Your Eyes Singer']);
    expect(network.requests).toEqual([lookup, cover]);
    expect(first.library.track(cloudTrack.key)).toMatchObject({ title: cloudTrack.title, album: 'Album', durationMs: 251_000 });
    await first.library.rememberRemote([{ track: cloudTrack }]);
    first.stop();

    network.offline = true;
    search.mockRejectedValue(new Error('offline'));
    search.mockClear();
    const reopened = await read('unsigned:updated', true);
    const audio = audioCoverUrl(recentCover)!;
    const serveAudio = createAudioProtocol(directory, { current: () => audio, read: reopened.protocol });
    const requestedDuringStartup = serveAudio(new Request(audio));
    reopened.start();
    expect((await requestedDuringStartup).headers.get('content-type')).toBe('image/jpeg');
    expect((await reopened.request(favoriteCover)).headers.get('content-type')).toBe('image/jpeg');
    expect(search).not.toHaveBeenCalled();
    expect(network.requests).toEqual([lookup, cover]);
    allowed.delete(new URL(cover).origin);
    expect((await reopened.request(favoriteCover)).headers.get('content-type')).toBe('image/svg+xml');
    expect(network.requests).toEqual([lookup, cover]);
    reopened.stop();
  } finally { await rm(directory, { recursive: true, force: true }); }
});

it('backfills mobile artwork on existing playlist, favorite, and recent tracks', async () => {
  const network = new ArtworkNetwork();
  const remote = new RemoteArtwork(network);
  const { storage } = remoteTestStorage();
  const changed = vi.fn();
  const library = new LibraryService(storage, '/unused', changed);
  const catalog = new CatalogService(library, undefined, remote);
  const search = vi.fn(async () => ({ items: [] }));
  catalog.register(coverProvider((origin) => origin === new URL(cover).origin, search));
  const protocol = createRendererProtocol('/unused', '/unused', remote, undefined, (id) => catalog.readTrackArtwork(id),
    undefined, (id) => catalog.readCloudPlaylistArtwork(id));

  const track = { schemaVersion: 1, key: 'qs:42', title: 'Song', artistNames: ['Singer'] };
  const trackCover = 'https://covers.example.com/album/mobile.jpg';
  const playlistCover = 'https://covers.example.com/playlist/mobile.jpg';
  const playlistId = 'catalog-playlist:qs:123';
  const favoriteTrack = { ...track, key: 'qs:43' };
  const recentTrack = { ...track, key: 'qs:44' };
  const sync = async (version: number, trackUrl?: string, playlistUrl?: string) => {
    const { rows, recents } = parseSnapshot({ schemaVersion: 1, cursor: version, tombstones: [], entities: [
      { entityType: 'library-playlist', entityId: playlistId, version,
        payload: { title: 'Sync', tracks: [{ ...track, coverUrl: trackUrl }], coverUrl: playlistUrl } },
      { entityType: 'favorite', entityId: favoriteTrack.key, version, payload: { track: { ...favoriteTrack, coverUrl: trackUrl } } },
      { entityType: 'recent', entityId: recentTrack.key, version,
        payload: { track: { ...recentTrack, coverUrl: trackUrl }, playedAt: '2026-03-20T00:00:00Z' } },
    ] });
    const local = projectLibrary(library);
    const entries = recents.map(({ track, playedAtMs }) => ({ item: cloudTrack(track), playedAtMs }));
    await library.applyCloudCollections(() => {
      const changes = applyCloudCollections(library, local, local, rows, new Map(), (mirror) =>
        ({ namespace: 'cloud-test', id: 'mirror', value: mirror }));
      changes.tracks.push(...entries.map(({ item }) => item));
      return changes;
    });
    library.setCloudHistory(entries.map(({ item: { track }, playedAtMs }) =>
      ({ trackId: track.id, playId: 'recent', playedAtMs })));
  };

  await sync(1);
  const previous = library.playlist(playlistId)!;
  expect((await protocol(new Request(previous.tracks[0].artwork.url))).headers.get('content-type')).toBe('image/svg+xml');
  search.mockClear();
  await sync(2, trackCover.replace('https:', 'http:'), playlistCover);
  const detail = library.playlist(playlistId)!;
  expect(detail.tracks[0].artwork.url).not.toBe(previous.tracks[0].artwork.url);
  expect(detail.playlist.artwork.url).toMatch(/^app:\/\/noramusic\/playlist-art\//);
  expect(JSON.stringify(detail)).not.toContain('covers.example.com');
  for (const { url } of [detail.playlist.artwork, detail.tracks[0].artwork, library.playlist('pl_fav')!.tracks[0].artwork,
    library.snapshot().recentHistory[0].track.artwork]) {
    const response = await protocol(new Request(url));
    expect(response.headers.get('content-type')).toBe('image/jpeg');
    expect(Buffer.from(await response.arrayBuffer())).toEqual(jpeg);
  }
  expect(network.requests).toEqual([playlistCover, trackCover]);
  expect(search).not.toHaveBeenCalled();

  // Reject an ungranted playlist source and use its automatic cover instead.
  await sync(3, undefined, 'https://ungranted.example.com/playlist.jpg');
  const { artwork } = library.playlist(playlistId)!.playlist;
  expect((await protocol(new Request(artwork.url))).headers.get('content-type')).toBe('image/jpeg');
  expect(network.requests).toEqual([playlistCover, trackCover]);

  const auto = await library.updatePlaylist(playlistId, { coverToken: null });
  await sync(4, undefined, playlistCover);
  expect(library.playlist(playlistId)!.playlist.artwork.url).toBe(auto.artwork.url);
});
