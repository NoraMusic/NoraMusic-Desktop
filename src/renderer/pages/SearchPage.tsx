import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CatalogScope, TrackSummary } from '../../shared';
import {
  useCatalogSearchState,
  useDesktopClient,
  useLibrarySnapshot,
  usePlayerSnapshot,
  usePluginsSnapshot,
} from '../client';
import { useNavigation } from '../state/NavigationContext';
import { useUI } from '../state/UIContext';
import { CatalogSourceLogo, getCatalogSourceVisual } from '../components/CatalogSourceBadge';
import {
  formatDurationMs,
  HeartIcon,
  MoreIcon,
  PlayIcon,
  PlusIcon,
} from '../components/Icons';

const HOT_TAGS = ['周杰伦', '林俊杰', '陈奕迅', '田馥甄', '薛之谦', '邓紫棋', '七里香', '国风', '粤语经典'];
let searchSequence = 0;

export const SearchPage: React.FC = () => {
  const client = useDesktopClient();
  const snapshot = useCatalogSearchState();
  const pluginsSnap = usePluginsSnapshot();
  const library = useLibrarySnapshot();
  const player = usePlayerSnapshot();
  const nav = useNavigation();
  const ui = useUI();
  const lastInitialSearch = useRef('');

  const [batchMode, setBatchMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  const activeCatalogs = useMemo(
    () =>
      pluginsSnap.plugins.filter(
        (p) => p.kind === 'catalog' && p.installed && p.desiredEnabled && p.state === 'ready'
      ),
    [pluginsSnap.plugins]
  );
  const favSet = useMemo(() => new Set(library.favoriteTrackIds), [library.favoriteTrackIds]);

  const allSources = nav.searchSource === 'all';
  const selectedPlugin = allSources
    ? undefined
    : activeCatalogs.find((p) => p.id === nav.searchSource) ?? activeCatalogs[0];
  const source = selectedPlugin?.id ?? '';
  const query = nav.searchQuery.trim();
  const catalogKey = selectedPlugin?.id ?? '';
  const sourceLabel = allSources ? '全部曲库' : getCatalogSourceVisual(selectedPlugin).label;
  const scope = useMemo<CatalogScope>(
    () => (allSources ? { kind: 'all' } : { kind: 'plugin', pluginId: source }),
    [allSources, source]
  );
  const searchState =
    snapshot?.query === query &&
    (allSources
      ? snapshot.scope.kind === 'all'
      : snapshot.scope.kind === 'plugin' && snapshot.scope.pluginId === source)
      ? snapshot
      : null;

  const runSearch = useCallback(
    (cursor: string | null = null, retryPluginId?: string) => {
      if (!allSources && !source) return;
      void client.catalog.search({
        query,
        scope,
        cursor,
        requestId: `search_page_${Date.now()}_${++searchSequence}`,
        retryPluginId,
      });
    },
    [client, query, scope, allSources, source]
  );

  useEffect(() => {
    if (!allSources && nav.searchSource !== source) nav.setSearchSource(source);
    if (!allSources && !source) return;
    const key = JSON.stringify([query, allSources ? 'all' : source, catalogKey]);
    if (lastInitialSearch.current === key) return;
    lastInitialSearch.current = key;
    setSelectedIds([]);
    runSearch();
  }, [nav.searchSource, nav.setSearchSource, source, query, catalogKey, allSources, runSearch]);

  useEffect(() => {
    if (!batchMode) setSelectedIds([]);
  }, [batchMode]);

  const items = searchState?.items ?? [];
  const providers = searchState?.providers ?? [];
  const failedProvider = providers.find((p) => p.status === 'error');
  const isSearching = Boolean((allSources || source) && query && !searchState?.finished);

  const visibleIdSet = useMemo(() => new Set(items.map((t) => t.id)), [items]);
  const selectedSet = useMemo(
    () => new Set(selectedIds.filter((id) => visibleIdSet.has(id))),
    [selectedIds, visibleIdSet]
  );
  const allSelected = items.length > 0 && selectedSet.size === items.length;
  const someSelected = selectedSet.size > 0 && !allSelected;

  const handleSwitchCatalog = (pluginId: string) => {
    nav.setSearchSource(pluginId);
    nav.setDiscoverPlugin(pluginId);
  };

  const handlePlayAll = async (startIndex = 0) => {
    if (items.length === 0) return;
    const res = await client.player.playTrackList({
      keys: items.map((t) => t.key),
      startIndex,
    });
    if (!res.ok) {
      ui.showToast(res.error.message);
      if (res.error.action === 'chooseSource') nav.openSettingsTab('sources');
    }
  };

  const handleRowClick = (track: TrackSummary, index: number) => {
    if (batchMode) {
      setSelectedIds((prev) =>
        prev.includes(track.id) ? prev.filter((id) => id !== track.id) : [...prev, track.id]
      );
      return;
    }
    if (player.track?.id === track.id) {
      void client.player.togglePlay();
      return;
    }
    void handlePlayAll(index);
  };

  const handleToggleFav = async (e: React.MouseEvent, track: TrackSummary) => {
    e.stopPropagation();
    const nextFav = !favSet.has(track.id);
    await client.library.setFavorite({ key: track.key, favorite: nextFav });
    ui.showToast(nextFav ? '已添加到「喜爱的歌曲」' : '已取消喜爱');
  };

  const handleAddToPlaylist = (e: React.MouseEvent, track: TrackSummary) => {
    e.stopPropagation();
    ui.openModal({ kind: 'batchPlaylist', keys: [track.key] });
  };

  const handleToggleSelectAll = () => {
    if (allSelected) setSelectedIds([]);
    else setSelectedIds(items.map((t) => t.id));
  };

  const selectedKeys = useMemo(
    () => items.filter((t) => selectedSet.has(t.id)).map((t) => t.key),
    [items, selectedSet]
  );

  const handleBatchNext = async () => {
    if (selectedKeys.length === 0) return;
    const res = await client.queue.enqueueBatch({ keys: selectedKeys });
    ui.showToast(res.ok ? `已将 ${selectedKeys.length} 首加入下一首播放` : res.error.message);
  };

  return (
    <div className="search-page">
      {/* Compact Header Bar */}
      <div className="search-head-bar">
        <div className="search-head-left">
          <h1 className="search-head-title">
            {query ? `“${query}”` : '探索曲库'}
          </h1>
          {(allSources || source) && query && (
            <span className="search-head-count">
              {isSearching ? '正在检索…' : `${items.length} 首结果`}
            </span>
          )}
          {!allSources && source && (
            <button
              type="button"
              className="search-filter-chip"
              onClick={() => nav.setSearchSource('all')}
              title="清除曲库筛选，改为搜索全部曲库"
            >
              <span>已筛选：{sourceLabel}</span>
            </button>
          )}
        </div>

        {items.length > 0 && (
          <div className="search-head-actions">
            <button
              type="button"
              className="mpl-btn-primary"
              onClick={() => void handlePlayAll(0)}
            >
              <PlayIcon size={12} />
              <span>播放全部</span>
            </button>
            <button
              type="button"
              className={`recent-manage-btn ${batchMode ? 'active' : ''}`}
              aria-pressed={batchMode}
              onClick={() => setBatchMode((v) => !v)}
            >
              {batchMode ? '完成' : '批量管理'}
            </button>
          </div>
        )}
      </div>

      {/* Quick Catalog Switcher Tabs (only when multiple catalogs are enabled) */}
      {activeCatalogs.length > 1 && (
        <div className="search-source-tabs" role="tablist" aria-label="切换搜索曲库">
          <button
            type="button"
            role="tab"
            aria-selected={allSources}
            className={`search-source-tab ${allSources ? 'active' : ''}`}
            onClick={() => nav.setSearchSource('all')}
          >
            <span>全部曲库</span>
          </button>
          {activeCatalogs.map((plugin) => {
            const visual = getCatalogSourceVisual(plugin);
            const active = plugin.id === source;
            return (
              <button
                key={plugin.id}
                type="button"
                role="tab"
                aria-selected={active}
                className={`search-source-tab ${active ? 'active' : ''}`}
                onClick={() => handleSwitchCatalog(plugin.id)}
              >
                <CatalogSourceLogo visual={visual} size={15} />
                <span>{visual.label}</span>
              </button>
            );
          })}
        </div>
      )}

      {/* Screen-reader polite status announcement */}
      <div className="sr-only" role="status" aria-live="polite">
        {searchState?.finished
          ? `搜索完成，共找到 ${items.length} 首曲目${searchState.partialError ? '，部分曲库查询失败' : ''}`
          : '正在检索曲库'}
      </div>

      {activeCatalogs.length === 0 ? (
        <div className="recent-empty-card">
          <h3>没有已启用的曲库插件</h3>
          <p>请前往「设置 → 插件中心」启用至少一个曲库插件以搜索线上曲目。</p>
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
          {/* Hot Search Tags when query is empty */}
          {!query && (
            <div className="search-hot-panel">
              <div className="search-hot-label">大家都在搜</div>
              <div className="search-hot-tags">
                {HOT_TAGS.map((tag) => (
                  <button
                    key={tag}
                    type="button"
                    className="search-hot-pill"
                    onClick={() => nav.setSearchQuery(tag)}
                  >
                    {tag}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Error / Partial Error Banner with Retry */}
          {(searchState?.partialError || failedProvider) && (
            <div className="search-error-banner" role="alert">
              <span>
                {searchState?.partialError?.message ||
                  `${failedProvider?.pluginName ?? '当前曲库'}查询失败，请稍后重试`}
              </span>
              <button
                type="button"
                className="search-retry-btn"
                onClick={() => runSearch(null, failedProvider?.pluginId)}
              >
                重试
              </button>
            </div>
          )}

          {/* Batch Selection Bar */}
          {batchMode && items.length > 0 && (
            <div className="recent-batch-bar" role="region" aria-label="批量操作">
              <div className="recent-batch-bar-left">
                <button
                  type="button"
                  className="recent-select-all-btn"
                  onClick={handleToggleSelectAll}
                  aria-pressed={allSelected}
                >
                  <span
                    className={`recent-checkbox ${
                      allSelected ? 'checked' : someSelected ? 'indeterminate' : ''
                    }`}
                    aria-hidden="true"
                  >
                    {allSelected ? (
                      <svg width="11" height="11" viewBox="0 0 12 12" fill="none">
                        <path
                          d="M2.5 6.2L5 8.7L9.6 3.5"
                          stroke="currentColor"
                          strokeWidth="1.9"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      </svg>
                    ) : someSelected ? (
                      <svg width="10" height="10" viewBox="0 0 12 12" fill="none">
                        <path
                          d="M2.5 6H9.5"
                          stroke="currentColor"
                          strokeWidth="2"
                          strokeLinecap="round"
                        />
                      </svg>
                    ) : null}
                  </span>
                  <span>{allSelected ? '取消全选' : '全选'}</span>
                </button>
                <span className="recent-batch-divider" aria-hidden="true" />
                <span className="recent-batch-summary">
                  已选 <strong className="mono">{selectedSet.size}</strong> / {items.length} 首
                </span>
              </div>

              <div className="recent-batch-bar-right">
                <button
                  type="button"
                  className="recent-batch-action"
                  disabled={selectedKeys.length === 0}
                  onClick={() => void handleBatchNext()}
                >
                  下一首播放
                </button>
                <button
                  type="button"
                  className="recent-batch-action"
                  disabled={selectedKeys.length === 0}
                  onClick={() => ui.openModal({ kind: 'batchPlaylist', keys: selectedKeys })}
                >
                  加入歌单
                </button>
                <button
                  type="button"
                  className="recent-batch-action"
                  disabled={selectedKeys.length === 0}
                  onClick={() => ui.openModal({ kind: 'batchDownload', keys: selectedKeys })}
                >
                  批量下载
                </button>
              </div>
            </div>
          )}

          {/* Frameless Track List */}
          {items.length === 0 ? (
            query ? (
              <div className="search-empty-state">
                {isSearching ? (
                  <span>正在「{sourceLabel}」中搜索 “{query}”…</span>
                ) : (
                  <>
                    <span>
                      在「{sourceLabel}」中未找到与 “{query}” 匹配的曲目
                    </span>
                    <span className="search-empty-hint">
                      可以尝试切换上方其他曲库插件或更换关键词
                    </span>
                  </>
                )}
              </div>
            ) : null
          ) : (
            <div className="search-track-list" role="list">
              {items.map((track, index) => {
                const isCurrent = player.track?.id === track.id;
                const isActivePlaying = isCurrent && player.status === 'playing';
                const isFav = favSet.has(track.id);
                const isSelected = selectedSet.has(track.id);
                const coverUrl = track.artwork.url || '/assets/desktop/cover-1.jpg';

                return (
                  <div
                    key={track.id}
                    role="listitem"
                    tabIndex={0}
                    className={`search-track-row ${!batchMode && isCurrent ? 'is-active' : ''} ${
                      isSelected ? 'is-selected' : ''
                    }`}
                    onClick={() => handleRowClick(track, index)}
                    onContextMenu={(e) => ui.openTrackContextMenu(e, track)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        handleRowClick(track, index);
                      }
                    }}
                  >
                    {batchMode ? (
                      <button
                        type="button"
                        className="recent-tl-check-btn"
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelectedIds((prev) =>
                            prev.includes(track.id)
                              ? prev.filter((id) => id !== track.id)
                              : [...prev, track.id]
                          );
                        }}
                        aria-label={`选择 ${track.title}`}
                        aria-pressed={isSelected}
                      >
                        <span
                          className={`recent-checkbox ${isSelected ? 'checked' : ''}`}
                          aria-hidden="true"
                        >
                          {isSelected && (
                            <svg width="11" height="11" viewBox="0 0 12 12" fill="none">
                              <path
                                d="M2.5 6.2L5 8.7L9.6 3.5"
                                stroke="currentColor"
                                strokeWidth="1.9"
                                strokeLinecap="round"
                                strokeLinejoin="round"
                              />
                            </svg>
                          )}
                        </span>
                      </button>
                    ) : (
                      <span className="search-track-idx mono">{index + 1}</span>
                    )}

                    <div className="recent-tl-cover">
                      <img className="img-fill" src={coverUrl} alt="" loading="lazy" />
                      <span
                        className={`recent-tl-cover-overlay ${isActivePlaying ? 'is-playing' : ''}`}
                        aria-hidden="true"
                      >
                        {isActivePlaying ? (
                          <span className="recent-eq-bars is-live">
                            <i />
                            <i />
                            <i />
                          </span>
                        ) : (
                          <PlayIcon size={14} />
                        )}
                      </span>
                    </div>

                    <div className="search-track-main">
                      <div className="search-track-title-row">
                        <span className="search-track-title ellipsis">{track.title}</span>
                        {track.qualities?.includes('flac24bit') ? (
                          <span className="search-quality-tag">Hi-Res</span>
                        ) : track.qualities?.includes('flac') ? (
                          <span className="search-quality-tag">SQ</span>
                        ) : null}
                      </div>
                      <div className="search-track-artist ellipsis">
                        {track.artistText || '未知歌手'}
                      </div>
                    </div>

                    <div className="search-track-album ellipsis">
                      {track.album || '—'}
                    </div>

                    <div className="search-track-right">
                      <button
                        type="button"
                        className={`recent-tl-fav ${isFav ? 'liked' : ''}`}
                        onClick={(e) => void handleToggleFav(e, track)}
                        title={isFav ? '取消喜爱' : '喜欢'}
                        aria-label={isFav ? '取消喜爱' : '喜欢'}
                        aria-pressed={isFav}
                      >
                        <HeartIcon size={14} filled={isFav} />
                      </button>
                      <button
                        type="button"
                        className="search-row-ic-btn"
                        onClick={(e) => handleAddToPlaylist(e, track)}
                        title="添加到歌单"
                        aria-label="添加到歌单"
                      >
                        <PlusIcon size={13} />
                      </button>
                      <button
                        type="button"
                        className="search-row-ic-btn"
                        onClick={(e) => {
                          e.stopPropagation();
                          ui.openTrackContextMenu(e, track);
                        }}
                        title="更多操作"
                        aria-label={`更多操作：${track.title}`}
                      >
                        <MoreIcon size={14} />
                      </button>
                      <span className="recent-tl-dur mono">
                        {formatDurationMs(track.durationMs)}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {searchState?.hasMore && (
            <div className="search-load-more">
              <button
                type="button"
                className="mpl-btn-secondary"
                onClick={() => runSearch(searchState.nextCursor)}
              >
                加载更多结果
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
};
