import React, { useCallback, useEffect, useRef } from 'react';
import {
  useCatalogSearchState,
  useDesktopClient,
  usePluginsSnapshot,
} from '../client';
import { useNavigation } from '../state/NavigationContext';
import { TrackList } from '../components/TrackList';

const HOT_TAGS = ['周杰伦', '林俊杰', '田馥甄', '薛之谦', '七里香', '国风'];
let searchSequence = 0;

export const SearchPage: React.FC = () => {
  const client = useDesktopClient();
  const snapshot = useCatalogSearchState();
  const pluginsSnap = usePluginsSnapshot();
  const nav = useNavigation();
  const lastInitialSearch = useRef('');

  const activeCatalogs = pluginsSnap.plugins.filter(
    (p) => p.kind === 'catalog' && p.installed && p.desiredEnabled && p.state === 'ready'
  );
  const selectedPlugin = activeCatalogs.find((p) => p.id === nav.searchSource);
  const source = selectedPlugin?.id ?? 'all';
  const query = nav.searchQuery.trim();
  const catalogKey = selectedPlugin?.id ?? JSON.stringify(activeCatalogs.map(({ id }) => id).sort());
  const searchState = snapshot?.query === query && (snapshot.scope.kind === 'all'
    ? source === 'all'
    : snapshot.scope.kind === 'plugin' && snapshot.scope.pluginId === source) ? snapshot : null;

  const runSearch = useCallback((cursor: string | null = null, retryPluginId?: string) => {
    const scope =
      source === 'all'
        ? ({ kind: 'all' } as const)
        : ({ kind: 'plugin', pluginId: source } as const);
    void client.catalog.search({
      query,
      scope,
      cursor,
      requestId: `search_page_${Date.now()}_${++searchSequence}`,
      retryPluginId,
    });
  }, [client, query, source]);

  useEffect(() => {
    if (nav.searchSource !== source) nav.setSearchSource(source);
    const key = JSON.stringify([query, source, catalogKey]);
    if (lastInitialSearch.current === key) return;
    lastInitialSearch.current = key;
    runSearch();
  }, [nav.searchSource, nav.setSearchSource, source, query, catalogKey, runSearch]);

  const items = searchState?.items ?? [];
  const providers = searchState?.providers ?? [];

  return (
    <>
      <div className="page-header">
        <h1 className="h1">{nav.searchQuery ? `“${nav.searchQuery}”` : '搜索曲库'}</h1>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {nav.searchSource !== 'all' && (
            <button
              type="button"
              className="var-chip"
              onClick={() => nav.setSearchSource('all')}
              title="点击恢复全部曲库"
            >
              已筛选：{selectedPlugin?.short || '指定曲库'} ×
            </button>
          )}
          <span className="mono" style={{ fontSize: '12.5px', color: 'var(--text-3)' }}>
            {items.length} 首曲目
          </span>
        </div>
      </div>

      {/* Screen-reader polite status announcement (only when finished to avoid noisy chatter) */}
      <div className="sr-only" role="status" aria-live="polite">
        {searchState?.finished
          ? `搜索完成，共找到 ${items.length} 首曲目${searchState.partialError ? '，部分曲库查询失败' : ''}`
          : '正在跨曲库检索'}
      </div>

      {!nav.searchQuery && (
        <div className="chips" style={{ marginTop: -12 }}>
          <span style={{ fontSize: 12, color: 'var(--text-3)', marginRight: 4 }}>快捷检索</span>
          {HOT_TAGS.map((tag) => (
            <button
              key={tag}
              type="button"
              className="var-chip"
              onClick={() => nav.setSearchQuery(tag)}
            >
              {tag}
            </button>
          ))}
        </div>
      )}

      {activeCatalogs.length === 0 ? (
        <div className="plug-empty">
          <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-1)' }}>
            没有已启用的曲库插件
          </div>
          <div>请前往「设置 → 插件中心」启用至少一个曲库插件以搜索线上曲目</div>
          <button
            type="button"
            className="btn primary"
            onClick={() => nav.openSettingsTab('plugins', 'installed')}
          >
            前往插件中心
          </button>
        </div>
      ) : (
        <>
          {providers.length > 0 && (
            <div className="search-provider-strip" aria-label="各曲库搜索状态">
              {providers.map((prov) => (
                <div
                  key={prov.pluginId}
                  className={`provider-status-pill ${prov.status}`}
                >
                  <span>{prov.pluginName}</span>
                  <span className="mono" style={{ fontSize: 11 }}>
                    {prov.status === 'loading'
                      ? '检索中…'
                      : prov.status === 'error'
                        ? '超时/失败'
                        : prov.status === 'empty'
                          ? '0 首'
                          : `${prov.resultCount} 首`}
                  </span>
                  {prov.status === 'error' && (
                    <button
                      type="button"
                      className="provider-retry-btn"
                      onClick={() =>
                        runSearch(null, prov.pluginId)
                      }
                    >
                      重试
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}

          {searchState?.partialError && (
            <div className="route-row" role="alert">
              <span style={{ fontSize: '12.5px', color: 'var(--accent-text)' }}>
                {searchState.partialError.message}
              </span>
              <button
                type="button"
                className="btn"
                onClick={() => runSearch()}
              >
                全部重试
              </button>
            </div>
          )}

          <TrackList
            key={JSON.stringify([nav.searchQuery, nav.searchSource])}
            tracks={items}
            showSourceTag
            emptyText={
              searchState?.finished
                ? `未找到与“${nav.searchQuery}”匹配的曲目，可尝试切换关键词或检查已启用的曲库插件`
                : '正在跨曲库检索…'
            }
          />

          {searchState?.hasMore && (
            <div style={{ display: 'flex', justifyContent: 'center', marginTop: 6 }}>
              <button
                type="button"
                className="btn"
                onClick={() =>
                  runSearch(searchState.nextCursor)
                }
              >
                加载更多结果
              </button>
            </div>
          )}
        </>
      )}
    </>
  );
};
