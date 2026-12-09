import React, { useEffect, useMemo, useState } from 'react';
import type { PlayHistoryEntry } from '../../shared';
import { useDesktopClient, useLibrarySnapshot, usePlayerSnapshot } from '../client';
import { useNavigation } from '../state/NavigationContext';
import { useUI } from '../state/UIContext';
import {
  CloseIcon,
  formatDurationMs,
  HeartIcon,
  ModeIcon,
  PauseIcon,
  PlayIcon,
} from '../components/Icons';

type FilterTab = 'all' | 'today' | 'liked';

function startOfTodayMs(now: Date): number {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
}

function isPlayedToday(playedAtMs: number, now: Date): boolean {
  if (!Number.isFinite(playedAtMs) || playedAtMs <= 0) return true;
  return playedAtMs >= startOfTodayMs(now);
}

function formatRelativePlayedAt(entry: PlayHistoryEntry, now: Date): string {
  const ms = entry.playedAtMs;
  if (!Number.isFinite(ms) || ms <= 1_000) return entry.playedAtLabel;
  const diffMs = now.getTime() - ms;
  if (diffMs >= 0 && diffMs < 60_000) return '刚刚';
  if (diffMs >= 0 && diffMs < 3_600_000) return `${Math.floor(diffMs / 60_000)} 分钟前`;

  const date = new Date(ms);
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const todayStart = startOfTodayMs(now);
  const yesterdayStart = todayStart - 86_400_000;

  if (ms >= todayStart) return `今天 ${hh}:${mm}`;
  if (ms >= yesterdayStart) return `昨天 ${hh}:${mm}`;
  if (date.getFullYear() === now.getFullYear()) {
    return `${date.getMonth() + 1}月${date.getDate()}日 ${hh}:${mm}`;
  }
  return `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()}`;
}

function formatTotalDuration(totalMs: number): string {
  const totalMin = Math.round(totalMs / 60_000);
  if (totalMin < 1) return '不足 1 分钟';
  if (totalMin < 60) return `${totalMin} 分钟`;
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return m > 0 ? `${h} 小时 ${m} 分钟` : `${h} 小时`;
}

function getSourceText(entry: PlayHistoryEntry): string {
  return entry.track.providerName?.trim() || (entry.track.key.kind === 'local' ? '本地资料库' : '曲库');
}

export const RecentPage: React.FC = () => {
  const client = useDesktopClient();
  const library = useLibrarySnapshot();
  const player = usePlayerSnapshot();
  const nav = useNavigation();
  const ui = useUI();

  const [activeTab, setActiveTab] = useState<FilterTab>('all');
  const [query, setQuery] = useState('');
  const [focusedPlayId, setFocusedPlayId] = useState<string | null>(null);
  const [batchMode, setBatchMode] = useState(false);
  const [selectedPlayIds, setSelectedPlayIds] = useState<string[]>([]);
  const [removedPlayIds, setRemovedPlayIds] = useState<string[]>([]);

  const now = new Date();
  const favSet = useMemo(() => new Set(library.favoriteTrackIds), [library.favoriteTrackIds]);
  const removedSet = useMemo(() => new Set(removedPlayIds), [removedPlayIds]);

  const enrichedEntries = useMemo(
    () =>
      library.recentHistory
        .filter((entry) => !removedSet.has(entry.playId))
        .map((entry) => {
          const isCurrent = player.track?.id === entry.track.id;
          const isActivePlaying = isCurrent && player.status === 'playing';
          const relativeLabel = isActivePlaying ? '正在播放' : formatRelativePlayedAt(entry, now);
          const isToday = isPlayedToday(entry.playedAtMs, now);
          const isFav = favSet.has(entry.track.id);
          return {
            entry,
            isToday,
            isCurrent,
            isActivePlaying,
            isFav,
            relativeLabel,
            sourceText: getSourceText(entry),
            coverUrl: entry.track.artwork.url || '/assets/desktop/cover-1.jpg',
          };
        }),
    [favSet, library.recentHistory, player.status, player.track?.id, removedSet]
  );

  // Pick the active focused entry (user-clicked quick-resume item, or currently playing track, or latest)
  const focusedItem = useMemo(() => {
    if (enrichedEntries.length === 0) return null;
    if (focusedPlayId) {
      const explicit = enrichedEntries.find((item) => item.entry.playId === focusedPlayId);
      if (explicit) return explicit;
    }
    return enrichedEntries.find((item) => item.isCurrent) ?? enrichedEntries[0];
  }, [enrichedEntries, focusedPlayId]);

  const quickResumeItems = useMemo(() => {
    if (!focusedItem) return [];
    return enrichedEntries
      .filter((item) => item.entry.playId !== focusedItem.entry.playId)
      .slice(0, 3);
  }, [enrichedEntries, focusedItem]);

  const todayStats = useMemo(() => {
    const todayItems = enrichedEntries.filter((item) => item.isToday);
    const source = todayItems.length > 0 ? todayItems : enrichedEntries;
    const totalMs = source.reduce((sum, item) => sum + (item.entry.track.durationMs ?? 0), 0);
    return {
      prefix: todayItems.length > 0 ? '今日' : '累计',
      count: source.length,
      durationText: formatTotalDuration(totalMs),
    };
  }, [enrichedEntries]);

  const tabCounts = useMemo(() => {
    let today = 0;
    let liked = 0;
    for (const item of enrichedEntries) {
      if (item.isToday) today += 1;
      if (item.isFav) liked += 1;
    }
    return {
      all: enrichedEntries.length,
      today,
      liked,
    };
  }, [enrichedEntries]);

  const filteredEntries = useMemo(() => {
    const q = query.trim().toLowerCase();
    return enrichedEntries.filter((item) => {
      if (activeTab === 'today' && !item.isToday) return false;
      if (activeTab === 'liked' && !item.isFav) return false;
      if (!q) return true;
      const t = item.entry.track;
      return (
        t.title.toLowerCase().includes(q) ||
        t.artistText.toLowerCase().includes(q) ||
        (t.album || '').toLowerCase().includes(q) ||
        item.sourceText.toLowerCase().includes(q)
      );
    });
  }, [activeTab, enrichedEntries, query]);

  // Keep batch selection in sync with visible entries
  const visiblePlayIdSet = useMemo(
    () => new Set(filteredEntries.map((item) => item.entry.playId)),
    [filteredEntries]
  );
  const selectedSet = useMemo(
    () => new Set(selectedPlayIds.filter((id) => visiblePlayIdSet.has(id))),
    [selectedPlayIds, visiblePlayIdSet]
  );
  const allSelected = filteredEntries.length > 0 && selectedSet.size === filteredEntries.length;
  const someSelected = selectedSet.size > 0 && !allSelected;

  const handleToggleSelectAll = () => {
    if (allSelected) {
      setSelectedPlayIds([]);
    } else {
      setSelectedPlayIds(filteredEntries.map((item) => item.entry.playId));
    }
  };

  useEffect(() => {
    if (!batchMode) {
      setSelectedPlayIds([]);
    }
  }, [batchMode]);

  const playEntries = async (
    items: typeof enrichedEntries,
    startIndex = 0
  ) => {
    if (items.length === 0) return;
    const res = await client.player.playTrackList({
      keys: items.map((item) => item.entry.track.key),
      startIndex,
    });
    if (!res.ok) {
      ui.showToast(res.error.message);
      if (res.error.action === 'chooseSource') nav.openSettingsTab('sources');
    }
  };

  const handleFocusPlay = () => {
    if (!focusedItem) return;
    if (focusedItem.isCurrent) {
      void client.player.togglePlay();
      return;
    }
    const idx = enrichedEntries.findIndex((item) => item.entry.playId === focusedItem.entry.playId);
    void playEntries(enrichedEntries, idx >= 0 ? idx : 0);
  };

  const handleShuffleRevisit = async () => {
    const sourceList = filteredEntries.length > 0 ? filteredEntries : enrichedEntries;
    if (sourceList.length === 0) return;
    const shuffled = [...sourceList];
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    await client.player.setMode({ mode: 'shuffle' });
    await playEntries(shuffled, 0);
  };

  const handleToggleFav = async (e: React.MouseEvent, entry: PlayHistoryEntry) => {
    e.stopPropagation();
    const nextFav = !favSet.has(entry.track.id);
    await client.library.setFavorite({ key: entry.track.key, favorite: nextFav });
    ui.showToast(nextFav ? '已添加到「喜爱的歌曲」' : '已取消喜爱');
  };

  const toggleSelectPlayId = (playId: string) => {
    setSelectedPlayIds((prev) =>
      prev.includes(playId) ? prev.filter((id) => id !== playId) : [...prev, playId]
    );
  };

  const handleRowClick = (item: (typeof filteredEntries)[number]) => {
    if (batchMode) {
      toggleSelectPlayId(item.entry.playId);
      return;
    }
    setFocusedPlayId(item.entry.playId);
    if (item.isCurrent) {
      void client.player.togglePlay();
      return;
    }
    const idx = filteredEntries.findIndex((entry) => entry.entry.playId === item.entry.playId);
    void playEntries(filteredEntries, idx >= 0 ? idx : 0);
  };

  const handleBatchAddToPlaylist = () => {
    const keys = filteredEntries
      .filter((item) => selectedSet.has(item.entry.playId))
      .map((item) => item.entry.track.key);
    if (keys.length === 0) {
      ui.showToast('请先选择要加入歌单的歌曲');
      return;
    }
    ui.openModal({ kind: 'batchPlaylist', keys });
  };

  const handleBatchRemove = () => {
    if (selectedSet.size === 0) {
      ui.showToast('请先选择要移除的记录');
      return;
    }
    const ids = [...selectedSet];
    setRemovedPlayIds((prev) => [...new Set([...prev, ...ids])]);
    setSelectedPlayIds([]);
    ui.showToast(`已从最近播放移除 ${ids.length} 首记录`);
  };

  if (enrichedEntries.length === 0 || !focusedItem) {
    return (
      <div className="recent-page">
        <div className="recent-empty-card">
          <div className="recent-empty-icon" aria-hidden="true">
            <PlayIcon size={22} />
          </div>
          <h3>还没有最近播放记录</h3>
          <p>你听过的每一首歌曲都会自动整理在这里，方便随时回听。</p>
          <button type="button" className="btn primary" onClick={() => nav.go('discover')}>
            去主页发现音乐
          </button>
        </div>
      </div>
    );
  }

  const focusTrack = focusedItem.entry.track;
  const focusBadgeLabel = focusedItem.isActivePlaying
    ? '正在播放'
    : `刚才在听 · ${focusedItem.relativeLabel}`;

  const filterTabs: Array<{ id: FilterTab; label: string; count: number }> = [
    { id: 'all', label: '全部记录', count: tabCounts.all },
    { id: 'today', label: '今天', count: tabCounts.today },
    { id: 'liked', label: '已喜欢', count: tabCounts.liked },
  ];

  return (
    <div className="recent-page">
      {/* Top Bento Dual-Column Hero (58% Focus Card + 42% Quick Resume) */}
      <section className="recent-bento" aria-label="最近播放焦点与快速续播">
        <article
          className="recent-focus-card"
          onContextMenu={(e) => ui.openTrackContextMenu(e, focusTrack)}
        >
          <div className="recent-focus-ambient" aria-hidden="true">
            <img src={focusedItem.coverUrl} alt="" />
          </div>
          <div className="recent-focus-scrim" aria-hidden="true" />

          <div className="recent-focus-body">
            <div className="recent-focus-art">
              <img className="img-fill" src={focusedItem.coverUrl} alt="" />
            </div>

            <div className="recent-focus-info">
              <div className="recent-focus-eyebrow">
                <span
                  className={`recent-eq-bars ${focusedItem.isActivePlaying ? 'is-live' : ''}`}
                  aria-hidden="true"
                >
                  <i />
                  <i />
                  <i />
                </span>
                <span>{focusBadgeLabel}</span>
              </div>

              <h2 className="recent-focus-title ellipsis" title={focusTrack.title}>
                {focusTrack.title}
              </h2>

              <div className="recent-focus-meta ellipsis">
                <span>{focusTrack.artistText || '未知歌手'}</span>
                <span className="recent-meta-dot" aria-hidden="true">·</span>
                <span>{focusedItem.sourceText}</span>
                <span className="recent-meta-dot" aria-hidden="true">·</span>
                <span className="mono">{formatDurationMs(focusTrack.durationMs)}</span>
              </div>

              <div className="recent-focus-actions">
                <button
                  type="button"
                  className="recent-focus-btn-primary"
                  onClick={handleFocusPlay}
                >
                  {focusedItem.isActivePlaying ? <PauseIcon size={13} /> : <PlayIcon size={13} />}
                  <span>{focusedItem.isActivePlaying ? '暂停播放' : '继续播放'}</span>
                </button>

                <button
                  type="button"
                  className="recent-focus-btn-glass"
                  onClick={() => void handleShuffleRevisit()}
                >
                  <ModeIcon mode="shuffle" size={13} />
                  <span>随机重温</span>
                </button>

                <button
                  type="button"
                  className={`recent-focus-btn-fav ${focusedItem.isFav ? 'liked' : ''}`}
                  onClick={(e) => void handleToggleFav(e, focusedItem.entry)}
                  title={focusedItem.isFav ? '取消喜爱' : '喜欢'}
                  aria-label={focusedItem.isFav ? '取消喜爱' : '喜欢'}
                  aria-pressed={focusedItem.isFav}
                >
                  <HeartIcon size={15} filled={focusedItem.isFav} />
                </button>
              </div>
            </div>
          </div>
        </article>

        <aside className="recent-quick-card" aria-label="快速续播">
          <div className="recent-quick-head">
            <h3 className="recent-quick-title">快速续播</h3>
            <span className="recent-quick-stats">
              {todayStats.prefix} {todayStats.count} 首 · {todayStats.durationText}
            </span>
          </div>

          {quickResumeItems.length === 0 ? (
            <div className="recent-quick-empty">暂无更多近期歌曲</div>
          ) : (
            <div className="recent-quick-list">
              {quickResumeItems.map((item) => {
                const track = item.entry.track;
                return (
                  <button
                    key={item.entry.playId}
                    type="button"
                    className={`recent-quick-row ${item.isCurrent ? 'is-current' : ''}`}
                    onClick={() => setFocusedPlayId(item.entry.playId)}
                    onContextMenu={(e) => ui.openTrackContextMenu(e, track)}
                  >
                    <div className="recent-quick-art">
                      <img className="img-fill" src={item.coverUrl} alt="" />
                    </div>
                    <div className="recent-quick-meta">
                      <div className="recent-quick-name ellipsis">{track.title}</div>
                      <div className="recent-quick-artist ellipsis">
                        {track.artistText || '未知歌手'}
                      </div>
                    </div>
                    <span className="recent-quick-time">{item.relativeLabel}</span>
                  </button>
                );
              })}
            </div>
          )}
        </aside>
      </section>

      {/* Frameless Timeline Play History */}
      <section className="recent-timeline-sec" aria-label="播放记录">
        <div className="recent-tl-toolbar">
          <div className="recent-tl-tabs" role="tablist" aria-label="播放记录筛选">
            {filterTabs.map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={activeTab === tab.id}
                className={`recent-tl-tab ${activeTab === tab.id ? 'active' : ''}`}
                onClick={() => setActiveTab(tab.id)}
              >
                <span>{tab.label}</span>
                <span className="recent-tl-tab-count mono">{tab.count}</span>
              </button>
            ))}
          </div>

          <div className="recent-tl-tools">
            <div className="recent-search-box">
              <svg
                className="recent-search-ic"
                width="13"
                height="13"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <circle cx="11" cy="11" r="7" />
                <path d="M20 20l-3.5-3.5" />
              </svg>
              <input
                type="text"
                className="recent-search-input"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="筛选歌曲或歌手..."
                aria-label="筛选最近播放"
              />
              {query && (
                <button
                  type="button"
                  className="recent-search-clear"
                  onClick={() => setQuery('')}
                  aria-label="清空筛选"
                >
                  <CloseIcon size={11} />
                </button>
              )}
            </div>

            <button
              type="button"
              className={`recent-manage-btn ${batchMode ? 'active' : ''}`}
              aria-pressed={batchMode}
              onClick={() => setBatchMode((prev) => !prev)}
            >
              {batchMode ? '完成' : '批量管理'}
            </button>
          </div>
        </div>

        {batchMode && filteredEntries.length > 0 && (
          <div className="recent-batch-bar" role="region" aria-label="批量管理操作栏">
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
                已选 <strong className="mono">{selectedSet.size}</strong> / {filteredEntries.length} 首
              </span>
            </div>

            <div className="recent-batch-bar-right">
              <button
                type="button"
                className="recent-batch-action"
                disabled={selectedSet.size === 0}
                onClick={handleBatchAddToPlaylist}
              >
                <svg
                  width="13"
                  height="13"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M12 5v14M5 12h14" />
                </svg>
                <span>加入歌单</span>
              </button>

              <button
                type="button"
                className="recent-batch-action danger"
                disabled={selectedSet.size === 0}
                onClick={handleBatchRemove}
              >
                <svg
                  width="13"
                  height="13"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.9"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M3 6h18" />
                  <path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2" />
                  <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
                </svg>
                <span>移除</span>
              </button>
            </div>
          </div>
        )}

        {filteredEntries.length === 0 ? (
          <div className="recent-filter-empty">
            <span>没有匹配当前筛选条件的播放记录</span>
            <button
              type="button"
              className="btn"
              onClick={() => {
                setActiveTab('all');
                setQuery('');
              }}
            >
              清除筛选
            </button>
          </div>
        ) : (
          <div className="recent-tl-list" role="list">
            {filteredEntries.map((item) => {
              const track = item.entry.track;
              const isFocused = focusedItem.entry.playId === item.entry.playId;
              const isHighlighted = !batchMode && (item.isCurrent || isFocused);
              const isSelected = selectedSet.has(item.entry.playId);

              return (
                <div
                  key={item.entry.playId}
                  role="listitem"
                  tabIndex={0}
                  className={`recent-tl-row ${isHighlighted ? 'is-active' : ''} ${
                    isSelected ? 'is-selected' : ''
                  }`}
                  onClick={() => handleRowClick(item)}
                  onContextMenu={(e) => ui.openTrackContextMenu(e, track)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      handleRowClick(item);
                    }
                  }}
                >
                  {batchMode && (
                    <button
                      type="button"
                      className="recent-tl-check-btn"
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleSelectPlayId(item.entry.playId);
                      }}
                      aria-label={`选择 ${track.title}`}
                      aria-pressed={isSelected}
                    >
                      <span className={`recent-checkbox ${isSelected ? 'checked' : ''}`} aria-hidden="true">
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
                  )}

                  <div className="recent-tl-cover">
                    <img className="img-fill" src={item.coverUrl} alt="" />
                    <span
                      className={`recent-tl-cover-overlay ${
                        item.isActivePlaying ? 'is-playing' : ''
                      }`}
                      aria-hidden="true"
                    >
                      {item.isActivePlaying ? (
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

                  <div className="recent-tl-track">
                    <div className="recent-tl-title ellipsis">{track.title}</div>
                    <div className="recent-tl-artist ellipsis">
                      {track.artistText || '未知歌手'}
                    </div>
                  </div>

                  <div className="recent-tl-right">
                    <span className="recent-tl-source ellipsis">{item.sourceText}</span>
                    <span className="recent-tl-time">{item.relativeLabel}</span>
                    <button
                      type="button"
                      className={`recent-tl-fav ${item.isFav ? 'liked' : ''}`}
                      onClick={(e) => void handleToggleFav(e, item.entry)}
                      title={item.isFav ? '取消喜爱' : '喜欢'}
                      aria-label={item.isFav ? '取消喜爱' : '喜欢'}
                      aria-pressed={item.isFav}
                    >
                      <HeartIcon size={14} filled={item.isFav} />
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
      </section>
    </div>
  );
};
