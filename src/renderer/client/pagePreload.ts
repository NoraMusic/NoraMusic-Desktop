import { useEffect, useRef } from 'react';
import type { DesktopClient, DiscoverSnapshot, HomeNodeDTO, HomePageDTO, PlaylistDetail, Result } from '../../shared';
import { useDesktopClient, useDesktopSettings, usePluginsSnapshot } from './DesktopContext';

type RequestStore = Map<string, { pending: Promise<unknown>; expiresAt: number }>;
const warming = new WeakMap<DesktopClient, RequestStore>();

// Pages consume a warmed request once. Explicit refreshes always contact the host.
export function pageRequest<T>(client: DesktopClient, key: readonly unknown[], run: () => Promise<T>): Promise<T> {
  const store = warming.get(client);
  const cacheKey = JSON.stringify(key);
  const entry = store?.get(cacheKey);
  store?.delete(cacheKey);
  return entry && entry.expiresAt > Date.now() ? entry.pending as Promise<T> : run();
}

export function usePagePreload(source: string, section: string): void {
  const client = useDesktopClient();
  const currentSection = useRef(section);
  currentSection.current = section;
  const { pagePreload } = useDesktopSettings();
  const { plugins } = usePluginsSnapshot();
  const readyCatalogs = plugins.filter(
    ({ kind, installed, desiredEnabled, state }) =>
      kind === 'catalog' && installed && desiredEnabled && state === 'ready'
  );
  const effectiveSource =
    (source && readyCatalogs.some(({ id }) => id === source) ? source : readyCatalogs[0]?.id) ?? '';
  const revision = JSON.stringify(readyCatalogs.filter(({ id }) => id === effectiveSource)
    .map(({ id, artifactSha256, homeProviders, discoverSections }) => [id, artifactSha256, homeProviders ?? [], discoverSections ?? []]));
  useEffect(() => {
    if (!pagePreload || typeof window.requestIdleCallback !== 'function') return;
    const catalogs = JSON.parse(revision) as Array<[string, string, string[], string[]]>;
    if (!catalogs.length) return;
    const store: RequestStore = new Map();
    warming.set(client, store);
    let active = true;
    const assets = new Set<string>();
    const artwork = (url: string) => {
      if (!active || assets.size >= 24 || assets.has(url) || !/^(?:app:\/\/noramusic\/|\/assets\/)/.test(url)) return;
      assets.add(url);
      const image = new Image();
      image.src = url;
    };
    const warm = <T,>(key: readonly unknown[], run: () => Promise<Result<T>>, visit: (data: T) => void) => {
      const cacheKey = JSON.stringify(key);
      const pending = run();
      store.set(cacheKey, { pending, expiresAt: Date.now() + 2 * 60_000 });
      void pending.then((result) => {
        if (result.ok && active) visit(result.data);
        else store.delete(cacheKey);
      }, () => store.delete(cacheKey));
    };
    const details = new Set<string>();
    const detail = (id: string) => {
      if (details.size >= 3 || details.has(id) || !id.startsWith('catalog:')) return;
      details.add(id);
      warm<PlaylistDetail>(['playlist', id], () => client.catalog.getPlaylist({ playlistId: id, cursor: null }),
        (result) => result.tracks.slice(0, 5).forEach((track) => artwork(track.artwork.url)));
    };
    const homeNodes = (nodes: HomeNodeDTO[]) => {
      for (const node of nodes) {
        if ('children' in node) homeNodes(node.children);
        if (node.type === 'playlist') { artwork(node.playlist.artwork.url); detail(node.playlist.id); }
        if (node.type === 'image') { artwork(node.artwork.url); if (node.action?.type === 'openPlaylist') detail(node.action.playlistId); }
        if (node.type === 'track') artwork(node.track.artwork.url);
      }
    };
    const idle = window.requestIdleCallback(() => {
      if (!effectiveSource) return;
      const scope = { kind: 'plugin', pluginId: effectiveSource } as const;
      for (const next of ['ranks', 'playlists'] as const) {
        if (currentSection.current === next || !catalogs.some(([, , , supported]) => supported.includes(next))) continue;
        warm<DiscoverSnapshot>(['discover', next, effectiveSource, undefined], () => client.catalog.getDiscover({ section: next, scope }), (result) => {
          result.playlists.slice(0, 8).forEach((playlist) => { artwork(playlist.artwork.url); detail(playlist.id); });
          result.ranks.slice(0, 6).forEach((rank) => { artwork(rank.artwork.url); detail(rank.playlistId); });
        });
      }
      if (currentSection.current !== 'recommend') {
        for (const [pluginId, , providers] of catalogs.slice(0, 2)) {
          const providerKey = providers[0];
          if (!providerKey) continue;
          warm<HomePageDTO>(['home', pluginId, providerKey, 'home', undefined], () => client.catalog.getHome({ pluginId, providerKey, pageId: 'home', cursor: null }), (page) => homeNodes(page.nodes));
        }
      }
    });
    return () => { active = false; window.cancelIdleCallback(idle); warming.delete(client); };
  }, [client, effectiveSource, pagePreload, revision]);
}
