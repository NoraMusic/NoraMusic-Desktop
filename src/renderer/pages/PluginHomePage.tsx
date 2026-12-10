import { pageRequest } from '../client/pagePreload';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { HomeActionDTO, HomePageDTO, HomeRoute, PluginDTO } from '../../shared';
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
    return <ProviderHome key={pageKey(plugin, route)} route={route} pluginName={plugin.name} pageHeader={{ fallback: plugin.short, sourcePicker }} />;
  }
  const feeds = catalogs.filter(({ id }) => source === 'all' || source === id).flatMap((plugin) => {
    if (plugin.customUi) {
      return [<PluginCustomView key={`ui:${plugin.id}:${plugin.artifactSha256}`} plugin={plugin} />];
    }
    return (plugin.homeProviders ?? []).map((providerKey) => {
      const route = { pluginId: plugin.id, providerKey, pageId: 'home' };
      return <ProviderHome key={pageKey(plugin, route)} route={route} pluginName={plugin.name} providerName={source === 'all' ? plugin.name : undefined} />;
    });
  });
  return feeds.length ? feeds : <div className="plug-empty">当前曲库未提供主页</div>;
}

function pageKey(plugin: PluginDTO, route: HomeRoute): string {
  return JSON.stringify([route.pluginId, route.providerKey, route.pageId, route.selection,
    plugin.artifactSha256, plugin.permissions.filter(({ granted }) => granted).map(({ key }) => key)]);
}

type LoadedPage = { page: HomePageDTO; cursor: string | null };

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
  const [pages, setPages] = useState<LoadedPage[]>([]);
  const [pending, setPending] = useState<{ cursor: string | null } | null>(embedded ? null : { cursor: null });
  const [failure, setFailure] = useState<{ cursor: string | null; message: string }>();

  useEffect(() => {
    if (!embedded || !container.current) return;
    if (typeof IntersectionObserver === 'undefined') {
      setPending({ cursor: null });
      return;
    }
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some(({ isIntersecting }) => isIntersecting)) return;
      observer.disconnect();
      setPending({ cursor: null });
    });
    observer.observe(container.current);
    return () => observer.disconnect();
  }, [embedded]);

  useEffect(() => {
    if (!pending) return;
    let alive = true;
    const { cursor } = pending;
    const run = () => client.catalog.getHome({ pluginId, providerKey, pageId, selection, cursor });
    const request = cursor === null ? pageRequest(client, ['home', pluginId, providerKey, pageId, selection], run) : run();
    void request.then((result) => {
      if (!alive) return;
      if (result.ok) {
        setPages((previous) => [...previous, { page: result.data, cursor }]);
      } else {
        setFailure({ cursor, message: result.error.message });
      }
      setPending(null);
    }, () => {
      if (!alive) return;
      setFailure({ cursor, message: '曲库页面加载失败。' });
      setPending(null);
    });
    return () => { alive = false; };
  }, [client, pending, pageId, pluginId, providerKey, selection]);

  const next = pages.at(-1)?.page.nextCursor;
  const canLoadMore = next != null && !pages.some(({ cursor }) => cursor === next);

  useEffect(() => {
    if (!canLoadMore || pending || failure || !loadMoreRef.current) return;
    if (typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some(({ isIntersecting }) => isIntersecting)) return;
        observer.disconnect();
        setPending({ cursor: next });
      },
      { rootMargin: '320px 0px' }
    );
    observer.observe(loadMoreRef.current);
    return () => observer.disconnect();
  }, [canLoadMore, failure, next, pending]);
  const title = pages[0]?.page.title ?? providerName;
  const hasNavTabs = pages.some(({ page }) =>
    page.nodes.some((n) => n.type === 'choices' && n.id === 'home-tabs')
  );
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
      <section ref={container} className={embedded ? 'home-feed' : 'home-provider'} aria-label={title ?? providerName ?? feedLabel}>
        {!pageHeader && !hasNavTabs && (providerName || title) && <div className="home-provider-heading">
          {providerName && title !== providerName && <span className="home-tone-muted">{providerName}</span>}
          {title && <h2 className="h2">{title}</h2>}
        </div>}
        {pages.map(({ page, cursor }) => (
          <HomeContent
            key={JSON.stringify(cursor)}
            nodes={page.nodes}
            sourceLabel={!embedded ? pluginName : undefined}
            run={(action) => void run(action)}
            renderFeed={embedded ? undefined : (feed) => feed.pageId === pageId && feed.selection === selection ? null : (
              <ProviderHome key={JSON.stringify([feed.pageId, feed.selection])}
                route={{ pluginId, providerKey, pageId: feed.pageId, selection: feed.selection }}
                feedLabel={feed.label ?? '栏目'} />
            )}
          />
        ))}
        {failure ? (
          <div className="plug-empty" role="alert">
            {failure.message}
            <button type="button" className="btn" onClick={() => {
              setPending({ cursor: failure.cursor });
              setFailure(undefined);
            }}>重试</button>
          </div>
        ) : pending ? (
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
