import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { trackKeyToId, type TrackSummary } from '../../shared';
import { CatalogService, type CatalogProvider } from '../catalog/catalogService';
import { RemoteArtwork } from '../catalog/remoteArtwork';
import { libraryTrack } from '../cloud/cloudEntities';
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
    const read = async () => {
      const library = new LibraryService(storage, join(directory, 'library-art'), () => {});
      await library.restore();
      const remote = new RemoteArtwork(network, join(directory, 'cache'));
      const catalog = new CatalogService(library, undefined, remote);
      const stop = catalog.register(provider);
      const protocol = createRendererProtocol(directory, join(directory, 'library-art'), remote, undefined, (id) => catalog.readTrackArtwork(id));
      return { library, stop, request: (url: string) => protocol(new Request(url)), protocol };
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
    const provider: CatalogProvider = {
      registration: { pluginId: 'catalog.example', pluginName: 'Example', providerKey: 'example', generation: 1,
        platforms: ['qs', 'tx'], methods: ['search'] },
      artworkPrincipal: 'publisher.example',
      search, searchArtwork: search, allowsArtworkOrigin: (origin) => allowed.has(origin),
      async discover() { return {}; }, async getPlaylist() { return {}; },
    };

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
    const reopened = await read();
    const audio = audioCoverUrl(recentCover)!;
    const serveAudio = createAudioProtocol(directory, { current: () => audio, read: reopened.protocol });
    expect((await serveAudio(new Request(audio))).headers.get('content-type')).toBe('image/jpeg');
    expect((await reopened.request(favoriteCover)).headers.get('content-type')).toBe('image/jpeg');
    expect(search).not.toHaveBeenCalled();
    expect(network.requests).toEqual([lookup, cover]);
    allowed.clear();
    expect((await reopened.request(favoriteCover)).headers.get('content-type')).toBe('image/svg+xml');
  } finally { await rm(directory, { recursive: true, force: true }); }
});
