import { pageRequest } from '../client/pagePreload';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { HomeActionDTO, HomeNodeDTO, HomePageDTO, HomeRoute, PluginDTO } from '../../shared';
import { useDesktopClient } from '../client';
import { HomeContent } from '../components/HomeContent';
import { PluginCustomView } from '../components/PluginCustomView';
import { useNavigation } from '../state/NavigationContext';
import { useUI } from '../state/UIContext';

export function PluginHomePage({ catalogs, source, route, sourcePicker }: {
  catalogs: PluginDTO[];
  source: string;
  route: HomeRoute | null;
  sourcePicker?: ReactNode;
}) {
  if (route) {
    const plugin = catalogs.find(({ id }) => id === route.pluginId);
    if (!plugin?.homeProviders?.includes(route.providerKey)) {
      return <>
        <div className="page-header"><h1 className="h1">曲库</h1>{sourcePicker}</div>
        <div className="plug-empty">该页面的曲库已停用或不可用</div>
      </>;
    }
    return <ProviderHome key={providerInstanceKey(plugin, route)} route={route} pluginName={plugin.name} pageHeader={{ fallback: plugin.short, sourcePicker }} />;
  }
  const feeds = catalogs.filter(({ id }) => source === 'all' || source === id).flatMap((plugin) => {
    if (plugin.customUi) {
      return [<PluginCustomView key={`ui:${plugin.id}:${plugin.artifactSha256}`} plugin={plugin} />];
    }
    return (plugin.homeProviders ?? []).map((providerKey) => {
      const route = { pluginId: plugin.id, providerKey, pageId: 'home' };
      return <ProviderHome key={providerInstanceKey(plugin, route)} route={route} pluginName={plugin.name} providerName={source === 'all' ? plugin.name : undefined} />;
    });
  });
  return feeds.length === 1 ? feeds[0] : feeds.length ? feeds : <div className="plug-empty">当前曲库未提供主页</div>;
}

function providerInstanceKey(plugin: PluginDTO, route: HomeRoute): string {
  return JSON.stringify([route.pluginId, route.providerKey,
    plugin.artifactSha256, plugin.permissions.filter(({ granted }) => granted).map(({ key }) => key)]);
}

function routeCacheKey(route: HomeRoute): string {
  return JSON.stringify([route.pluginId, route.providerKey, route.pageId, route.selection ?? null]);
}

const HOME_PAGE_CACHE_TTL_MS = 60_000;
const HOME_PAGE_CACHE_LIMIT = 24;
const homePageCaches = new WeakMap<object, Map<string, { page: HomePageDTO; at: number }>>();

function getClientHomeCache(client: object): Map<string, { page: HomePageDTO; at: number }> {
  let cache = homePageCaches.get(client);
  if (!cache) {
    cache = new Map();
    homePageCaches.set(client, cache);
  }
  return cache;
}

function readCachedHomePage(client: object, key: string): HomePageDTO | undefined {
  const cache = getClientHomeCache(client);
  const entry = cache.get(key);
  if (!entry) return undefined;
  if (Date.now() - entry.at > HOME_PAGE_CACHE_TTL_MS) {
    cache.delete(key);
    return undefined;
  }
  cache.delete(key);
  cache.set(key, entry);
  return entry.page;
}

function writeCachedHomePage(client: object, key: string, page: HomePageDTO): void {
  const cache = getClientHomeCache(client);
  cache.delete(key);
  cache.set(key, { page, at: Date.now() });
  if (cache.size > HOME_PAGE_CACHE_LIMIT) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
}

type LoadedPage = { page: HomePageDTO; cursor: string | null };

function scopeNodeIds(node: HomeNodeDTO, prefix: string): HomeNodeDTO {
  const id = `${prefix}:${node.id}`;
  if (node.type === 'group') {
    return { ...node, id, children: node.children.map((child) => scopeNodeIds(child, prefix)) };
  }
  if (node.type === 'section') {
    return { ...node, id, children: node.children.map((child) => scopeNodeIds(child, prefix)) };
  }
  return { ...node, id };
}

function mergeLoadedPages(pages: LoadedPage[]): HomeNodeDTO[] {
  const merged: HomeNodeDTO[] = [];
  for (let pageIdx = 0; pageIdx < pages.length; pageIdx++) {
    const prefix = `p${pageIdx}`;
    for (const rawNode of pages[pageIdx].page.nodes) {
      const prev = merged.at(-1);
      if (
        pageIdx > 0 &&
        prev?.type === 'group' &&
        rawNode.type === 'group' &&
        prev.layout === 'grid' &&
        rawNode.layout === 'grid' &&
        prev.columns === rawNode.columns &&
        !prev.filter &&
        !rawNode.filter &&
        prev.presentation === rawNode.presentation
      ) {
        merged[merged.length - 1] = {
          ...prev,
          children: [
            ...prev.children,
            ...rawNode.children.map((child) => scopeNodeIds(child, prefix)),
          ],
        };
      } else {
        merged.push(pageIdx === 0 ? rawNode : scopeNodeIds(rawNode, prefix));
      }
    }
  }
  return merged;
}

function ProviderHome({ route, pluginName, providerName, feedLabel, pageHeader }: {
  route: HomeRoute;
  pluginName?: string;
  providerName?: string;
  feedLabel?: string;
  pageHeader?: { fallback: string; sourcePicker?: ReactNode };
}) {
  const client = useDesktopClient();
  const { openHomePage, openPlaylist, openSettingsTab } = useNavigation();
  const { showToast } = useUI();
  const { pluginId, providerKey, pageId, selection } = route;
  const embedded = feedLabel !== undefined;
  const container = useRef<HTMLElement>(null);
  const loadMoreRef = useRef<HTMLDivElement>(null);
  const currentRouteKey = routeCacheKey(route);
  const initialCached = !embedded ? readCachedHomePage(client, currentRouteKey) : undefined;
  const [pages, setPages] = useState<LoadedPage[]>(() => (initialCached ? [{ page: initialCached, cursor: null }] : []));
  const [displayedRouteKey, setDisplayedRouteKey] = useState(currentRouteKey);
  const [pending, setPending] = useState<{ cursor: string | null; routeKey: string } | null>(
    embedded ? null : initialCached ? null : { cursor: null, routeKey: currentRouteKey }
  );
  const [failure, setFailure] = useState<{ cursor: string | null; message: string }>();
  const activeRouteKeyRef = useRef(currentRouteKey);
  const activePageIdRef = useRef(pageId);
  const requestSeqRef = useRef(0);

  useEffect(() => {
    if (embedded) return;
    if (activeRouteKeyRef.current === currentRouteKey) return;
    const pageChanged = activePageIdRef.current !== pageId;
    activeRouteKeyRef.current = currentRouteKey;
    activePageIdRef.current = pageId;
    setFailure(undefined);
    if (pageChanged) {
      const viewport = container.current?.closest('.viewport');
      if (viewport && viewport.scrollTop > 0) viewport.scrollTo({ top: 0, behavior: 'smooth' });
    }
    const cached = readCachedHomePage(client, currentRouteKey);
    if (cached) {
      setPages([{ page: cached, cursor: null }]);
      setDisplayedRouteKey(currentRouteKey);
      setPending(null);
      return;
    }
    // Keep previous nav tabs & content mounted while fetching the new tab/selection to prevent layout flicker.
    setPending({ cursor: null, routeKey: currentRouteKey });
  }, [client, embedded, currentRouteKey, pageId]);

  useEffect(() => {
    if (!embedded || !container.current) return;
    if (typeof IntersectionObserver === 'undefined') {
      setPending({ cursor: null, routeKey: currentRouteKey });
      return;
    }
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some(({ isIntersecting }) => isIntersecting)) return;
      observer.disconnect();
      setPending({ cursor: null, routeKey: currentRouteKey });
    });
    observer.observe(container.current);
    return () => observer.disconnect();
  }, [embedded, currentRouteKey]);

  useEffect(() => {
    if (!pending) return;
    let alive = true;
    const seq = ++requestSeqRef.current;
    const { cursor, routeKey: reqRouteKey } = pending;
    const run = () => client.catalog.getHome({ pluginId, providerKey, pageId, selection, cursor });
    const request = cursor === null ? pageRequest(client, ['home', pluginId, providerKey, pageId, selection], run) : run();
    void request.then((result) => {
      if (!alive || seq !== requestSeqRef.current) return;
      if (result.ok) {
        if (!embedded && cursor === null) writeCachedHomePage(client, reqRouteKey, result.data);
        setPages((previous) => (cursor === null ? [{ page: result.data, cursor }] : [...previous, { page: result.data, cursor }]));
        if (cursor === null) setDisplayedRouteKey(reqRouteKey);
      } else {
        setFailure({ cursor, message: result.error.message });
      }
      setPending(null);
    }, () => {
      if (!alive || seq !== requestSeqRef.current) return;
      setFailure({ cursor, message: '曲库页面加载失败。' });
      setPending(null);
    });
    return () => { alive = false; };
  }, [client, embedded, pending, pageId, pluginId, providerKey, selection]);

  const isSwitchingRoute = Boolean(pending && pending.cursor === null && pages.length > 0);
  const next = isSwitchingRoute ? null : pages.at(-1)?.page.nextCursor;
  const canLoadMore = next != null && !pages.some(({ cursor }) => cursor === next);

  useEffect(() => {
    if (!canLoadMore || pending || failure || !loadMoreRef.current) return;
    if (typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some(({ isIntersecting }) => isIntersecting)) return;
        observer.disconnect();
        setPending({ cursor: next, routeKey: currentRouteKey });
      },
      { rootMargin: '320px 0px' }
    );
    observer.observe(loadMoreRef.current);
    return () => observer.disconnect();
  }, [canLoadMore, currentRouteKey, failure, next, pending]);
  const title = pages[0]?.page.title ?? providerName;
  const mergedNodes = useMemo(() => {
    const nodes = mergeLoadedPages(pages);
    if (!isSwitchingRoute) return nodes;
    // Optimistically highlight the target tab while keeping the previous page mounted.
    return nodes.map((node) =>
      node.type === 'choices' && node.id === 'home-tabs' && node.options.some((o) => o.id === pageId)
        ? { ...node, selected: pageId }
        : node
    );
  }, [isSwitchingRoute, pageId, pages]);
  const { navNodes, bodyNodes } = useMemo(() => {
    const nav: HomeNodeDTO[] = [];
    const body: HomeNodeDTO[] = [];
    for (const node of mergedNodes) {
      if (!embedded && node.type === 'choices' && node.id === 'home-tabs') nav.push(node);
      else body.push(node);
    }
    return { navNodes: nav, bodyNodes: body };
  }, [embedded, mergedNodes]);
  const hasNavTabs = navNodes.length > 0;
  const run = async (action: HomeActionDTO) => {
    if (action.type === 'openPage') {
      openHomePage({ pluginId, providerKey, pageId: action.pageId, selection: action.selection });
      return;
    }
    if (action.type === 'openPlaylist') {
      openPlaylist(action.playlistId);
      return;
    }
    const result = action.type === 'playPlaylist'
      ? await client.player.playPlaylist({ playlistId: action.playlistId, shuffle: action.shuffle })
      : await client.player.playTrack({ key: action.key });
    if (!result.ok) {
      showToast(result.error.message);
      if (result.error.action === 'chooseSource') openSettingsTab('sources');
    }
  };

  return (
    <>
      {pageHeader && !hasNavTabs && <div className="page-header">
        <h1 className="h1">{title ?? pageHeader.fallback}</h1>
        {pageHeader.sourcePicker}
      </div>}
      <section ref={container} className={`${embedded ? 'home-feed' : 'home-provider'}${isSwitchingRoute ? ' home-switching' : ''}`} aria-label={title ?? providerName ?? feedLabel}>
        {!pageHeader && !hasNavTabs && (providerName || title) && <div className="home-provider-heading">
          {providerName && title !== providerName && <span className="home-tone-muted">{providerName}</span>}
          {title && <h2 className="h2">{title}</h2>}
        </div>}
        {navNodes.length > 0 && (
          <HomeContent
            nodes={navNodes}
            sourceLabel={!embedded ? pluginName : undefined}
            run={(action) => void run(action)}
          />
        )}
        {bodyNodes.length > 0 && (
          <div key={embedded ? 'embedded' : displayedRouteKey} className={embedded ? 'home-feed-stage' : 'home-page-stage'}>
            <HomeContent
              nodes={bodyNodes}
              sourceLabel={!embedded ? pluginName : undefined}
              run={(action) => void run(action)}
              renderFeed={embedded ? undefined : (feed) => feed.pageId === pageId && feed.selection === selection ? null : (
                <ProviderHome key={JSON.stringify([feed.pageId, feed.selection])}
                  route={{ pluginId, providerKey, pageId: feed.pageId, selection: feed.selection }}
                  feedLabel={feed.label ?? '栏目'} />
              )}
            />
          </div>
        )}
        {failure ? (
          <div className="plug-empty" role="alert">
            {failure.message}
            <button type="button" className="btn" onClick={() => {
              setPending({ cursor: failure.cursor, routeKey: currentRouteKey });
              setFailure(undefined);
            }}>重试</button>
          </div>
        ) : pending && !isSwitchingRoute ? (
          pages.length ? (
            <div className="home-scroll-loading" role="status">正在加载…</div>
          ) : (
            <div className="plug-empty" role="status">正在加载{feedLabel ?? '曲库页面'}…</div>
          )
        ) : canLoadMore ? (
          <div ref={loadMoreRef} className="home-scroll-sentinel" data-testid="home-scroll-sentinel" aria-hidden="true" />
        ) : pages.length > 0 && !pages.some(({ page }) => page.nodes.length) && (
          <div className="plug-empty">当前页面暂无内容</div>
        )}
      </section>
    </>
  );
}
