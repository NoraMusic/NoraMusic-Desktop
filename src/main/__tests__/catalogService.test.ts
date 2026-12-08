import { expect, it } from 'vitest';
import type { LibraryService } from '../library/libraryService';
import { CatalogService, type CatalogProvider } from '../catalog/catalogService';

function catalogFixture() {
  const calls: Array<string | null> = [];
  const remembered: string[][] = [];
  const provider: CatalogProvider = {
    registration: {
      pluginId: 'com.noramusic.catalog.test',
      pluginName: '测试曲库',
      providerKey: 'test',
      platforms: ['test'],
      methods: ['search', 'discover', 'getPlaylist'],
      discoverSections: ['recommend', 'ranks'],
      generation: 1,
    },
    async search() { return { items: [], nextCursor: null }; },
    async discover() {
      return {
        items: [{
          playlistId: 'chart-1',
          title: '测试榜单',
          previewTracks: [{ title: '榜单试听', artistText: '测试艺人' }],
        }],
      };
    },
    async getPlaylist({ cursor }) {
      calls.push(cursor);
      const offset = cursor == null ? 0 : Number(cursor);
      const count = Math.min(50, 101 - offset);
      return {
        playlist: { playlistId: 'list-1', title: '测试歌单', trackCount: 101 },
        items: Array.from({ length: count }, (_, index) => ({
          platform: 'test',
          trackId: `track-${offset + index}`,
          title: `歌曲 ${offset + index}`,
          artists: ['测试艺人'],
        })),
        nextCursor: offset + count < 101 ? String(offset + count) : null,
      };
    },
  };
  const library = {
    async rememberRemote(items: Array<{ track: { id: string } }>) {
      remembered.push(items.map(({ track }) => track.id));
    },
  } as unknown as LibraryService;
  const service = new CatalogService(library);
  const unregister = service.register(provider);
  return { service, provider, unregister, calls, remembered };
}

it('loads and remembers one playlist page while full playlist requests keep collecting every page', async () => {
  const { service, calls, remembered } = catalogFixture();
  const playlistId = 'catalog:com.noramusic.catalog.test:test:list-1';

  const firstPage = await service.playlistPage({ kind: 'all' }, playlistId);
  expect(firstPage.tracks).toHaveLength(50);
  expect(firstPage.nextCursor).toBe('50');
  expect(calls).toEqual([null]);
  expect(remembered[0]).toHaveLength(50);

  const secondPage = await service.playlistPage({ kind: 'all' }, playlistId, firstPage.nextCursor!);
  expect(secondPage.tracks).toHaveLength(50);
  expect(secondPage.nextCursor).toBe('100');
  expect(calls).toEqual([null, '50']);
  expect(await service.playlistPage({ kind: 'all' }, playlistId)).toBe(firstPage);
  expect(calls).toEqual([null, '50']);

  calls.length = 0;
  const wholePlaylist = await service.playlist({ kind: 'all' }, playlistId);
  expect(wholePlaylist.tracks).toHaveLength(101);
  expect(calls).toEqual([null, '50', '100']);
});

it('keeps display-only rank previews separate from playable tracks', async () => {
  const { service } = catalogFixture();
  const result = await service.discover('ranks', { kind: 'all' });

  expect(result.ranks[0].previewTracks).toEqual([
    expect.objectContaining({ title: '榜单试听', artistText: '测试艺人' }),
  ]);
  expect(result.tracks).toEqual([]);
});

it('routes arbitrary home pages, scopes media to the provider, and drops pages when it is replaced', async () => {
  const { service, provider, unregister, remembered } = catalogFixture();
  const { pluginId, providerKey } = provider.registration;
  const home = { pluginId, providerKey, pageId: 'home' };
  const legacy = await service.home(home, null);
  expect(legacy.nodes[0]).toMatchObject({ type: 'playlist', playlist: { name: '测试榜单' } });
  unregister();

  const requests: unknown[] = [];
  let title = '夜行放映室';
  const stopModern = service.register({
    ...provider,
    registration: { ...provider.registration, methods: ['home'], generation: 2 },
    async home({ pageId, selection, cursor }) {
      requests.push([pageId, selection, cursor]);
      if (pageId === 'home') {
        return { nodes: [
          { type: 'feed', id: 'late', pageId: 'night-cinema' },
          { type: 'button', id: 'open', label: '打开', action: { type: 'openPage', pageId: 'night-cinema', selection: 'soundtrack' } },
        ] };
      }
      const song = { platform: 'test', trackId: 'track-1', title: '片尾曲', artists: ['测试艺人'] };
      return { title, nodes: [
        { type: 'track', id: 'song', track: song },
        { type: 'button', id: 'playlist', label: '原声歌单', action: { type: 'openPlaylist', playlistId: 'score' } },
      ], nextCursor: cursor ? null : 'cursor-2' };
    },
  });
  expect((await service.home(home, null)).nodes[0]).toMatchObject({ type: 'feed', pageId: 'night-cinema' });
  const route = { ...home, pageId: 'night-cinema', selection: 'soundtrack' };
  const [first, duplicate] = await Promise.all([service.home(route, null), service.home(route, null)]);
  expect(duplicate).toBe(first);
  expect(first.nodes[1]).toMatchObject({
    action: { type: 'openPlaylist', playlistId: `catalog:${pluginId}:${providerKey}:score` },
  });
  expect(remembered).toHaveLength(1);
  expect((await service.home(route, first.nextCursor)).nextCursor).toBeNull();
  expect(requests).toEqual([
    ['home', undefined, null], ['night-cinema', 'soundtrack', null], ['night-cinema', 'soundtrack', 'cursor-2'],
  ]);
  stopModern();
  await expect(service.home(route, null)).rejects.toThrow('已停用或不可用');
  title = '重新启用';
  service.register({
    ...provider,
    registration: { ...provider.registration, methods: ['home'], generation: 3 },
    async home() { return { title, nodes: [] }; },
  });
  expect((await service.home(route, null)).title).toBe('重新启用');
});
