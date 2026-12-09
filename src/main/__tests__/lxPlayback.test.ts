import { afterEach, expect, it, vi } from 'vitest';
import { trackKeyToId, type TrackKey } from '../../shared';
import { CatalogService } from '../catalog/catalogService';
import { applyCloudCollections } from '../cloud/applyCloudCollections';
import { parseSnapshot, projectLibrary } from '../cloud/cloudEntities';
import { LibraryService, NO_ARTWORK } from '../library/libraryService';
import { LxService } from '../plugin/lxService';
import type { NmpPlaybackSourceDeclaration } from '../plugin/manifest';
import { NetworkBroker } from '../plugin/network';
import { sourceTrackRequest } from '../plugin/sourcePackage';
import { remoteTestStorage } from './testStorage';

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0)) await close(); });

const hash = '0123456789ABCDEF0123456789ABCDEF';
const highHash = 'ABCDEF0123456789ABCDEF0123456789';

async function fixture() {
  const { storage } = remoteTestStorage();
  const library = new LibraryService(storage, '/unused', () => {});
  const catalog = new CatalogService(library);
  const sourceId = 'fixture-lx';
  const platforms: NmpPlaybackSourceDeclaration['platforms'] = { kg: ['320k', '128k'], tx: ['128k'] };
  const declaration: NmpPlaybackSourceDeclaration = { protocol: 'lx', platforms, mediaPermission: 'media' };
  const musicInfo = vi.fn();
  const plugin = new LxService({
    root: '/unused', storage, library, catalog, network: new NetworkBroker(),
    transport: () => { throw new Error('Unexpected script runner'); },
    plugins: {
      lxImporter: () => undefined,
      playbackSources: () => [{
        id: sourceId, name: 'Fixture LX', short: 'LX', version: '1.0.0', author: 'Fixture', description: '',
        protocol: 'lx', supportedInV1: true, originType: 'plugin', scriptDigest: 'fixture', pluginState: 'ready',
        active: false, handshakeStatus: 'ready', approvedOrigins: [], pendingOrigins: [],
        platforms: Object.keys(platforms), qualities: ['320k', '128k'],
      }],
      preparePlaybackSource: async () => {},
      preflightPlaybackSource: (id, track, quality, binding) => {
        sourceTrackRequest(declaration, id, track, quality, binding);
      },
      resolvePlaybackSource: async (id, track, preferred, binding) => {
        const request = sourceTrackRequest(declaration, id, track, preferred, binding);
        musicInfo(request.musicInfo);
        return { quality: request.choices[0], media: { kind: 'remote', sourceId, open: async () => new Response('fixture') } };
      },
      testPlaybackSource: async () => undefined,
      uninstallPlugin: async () => ({ plugins: [], repos: [] }),
    },
    changed: () => {}, activeChanged: () => {},
  });
  await storage.write([{ namespace: 'lxActive', id: 'active', value: { id: sourceId } }]);
  await plugin.restore();
  cleanup.push(() => plugin.close());
  return { library, catalog, plugin, musicInfo };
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
