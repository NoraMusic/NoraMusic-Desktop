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
  PlayIcon,
  PlusIcon,
} from '../components/Icons';

type FilterTab = 'all' | 'today' | 'week' | 'liked';
type TimeGroupKey = 'today' | 'yesterday' | 'week' | 'earlier';

const GROUP_ORDER: TimeGroupKey[] = ['today', 'yesterday', 'week', 'earlier'];
const GROUP_LABELS: Record<TimeGroupKey, string> = {
  today: '今天',
  yesterday: '昨天',
  week: '最近 7 天',
  earlier: '更早',
};

function startOfTodayMs(now: Date): number {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
}

function getTimeGroup(playedAtMs: number, now: Date): TimeGroupKey {
  if (!Number.isFinite(playedAtMs) || playedAtMs <= 0) return 'today';
  const todayStart = startOfTodayMs(now);
  const yesterdayStart = todayStart - 86_400_000;
  const weekStart = todayStart - 6 * 86_400_000;
  if (playedAtMs >= todayStart) return 'today';
  if (playedAtMs >= yesterdayStart) return 'yesterday';
  if (playedAtMs >= weekStart) return 'week';
  return 'earlier';
}

function formatGroupedTime(entry: PlayHistoryEntry, group: TimeGroupKey, now: Date): string {
  const ms = entry.playedAtMs;
  if (!Number.isFinite(ms) || ms <= 1_000) return entry.playedAtLabel;
  const diffMs = now.getTime() - ms;
  if (group === 'today') {
    if (diffMs >= 0 && diffMs < 60_000) return '刚刚';
    if (diffMs >= 0 && diffMs < 3_600_000) return `${Math.floor(diffMs / 60_000)} 分钟前`;
  }
  const date = new Date(ms);
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  if (group === 'today' || group === 'yesterday') return `${hh}:${mm}`;
  if (date.getFullYear() === now.getFullYear()) {
    return `${date.getMonth() + 1}月${date.getDate()}日`;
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

function getAlbumOrOriginText(entry: PlayHistoryEntry): string {
  const album = entry.track.album?.trim();
  if (album) return album;
  if (entry.track.key.kind === 'local') return '本地音乐';
  return '—';
}

export const RecentPage: React.FC = () => {
  const client = useDesktopClient();
  const library = useLibrarySnapshot();
  const player = usePlayerSnapshot();
  const nav = useNavigation();
  const ui = useUI();

  const [activeTab, setActiveTab] = useState<FilterTab>('all');
  const [query, setQuery] = useState('');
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
          const group = getTimeGroup(entry.playedAtMs, now);
          const isCurrent = player.track?.id === entry.track.id;
          const isActivePlaying = isCurrent && player.status === 'playing';
          const timeLabel = isActivePlaying ? '正在播放' : formatGroupedTime(entry, group, now);
          const isFav = favSet.has(entry.track.id);
          return {
            entry,
            group,
            isToday: group === 'today',
            isWithinWeek: group === 'today' || group === 'yesterday' || group === 'week',
            isCurrent,
            isActivePlaying,
            isFav,
            timeLabel,
            albumText: getAlbumOrOriginText(entry),
            coverUrl: entry.track.artwork.url || '/assets/desktop/cover-1.jpg',
          };
        }),
    [favSet, library.recentHistory, player.status, player.track?.id, removedSet]
  );

  const headerStats = useMemo(() => {
    const todayItems = enrichedEntries.filter((item) => item.isToday);
    const todayMs = todayItems.reduce((sum, item) => sum + (item.entry.track.durationMs ?? 0), 0);
    const totalMs = enrichedEntries.reduce((sum, item) => sum + (item.entry.track.durationMs ?? 0), 0);
    return {
      totalCount: enrichedEntries.length,
      todayCount: todayItems.length,
      todayDuration: formatTotalDuration(todayMs),
      totalDuration: formatTotalDuration(totalMs),
    };
  }, [enrichedEntries]);

  const filteredEntries = useMemo(() => {
    const q = query.trim().toLowerCase();
    return enrichedEntries.filter((item) => {
      if (activeTab === 'today' && !item.isToday) return false;
      if (activeTab === 'week' && !item.isWithinWeek) return false;
      if (activeTab === 'liked' && !item.isFav) return false;
      if (!q) return true;
      const t = item.entry.track;
      return (
        t.title.toLowerCase().includes(q) ||
        t.artistText.toLowerCase().includes(q) ||
        (t.album || '').toLowerCase().includes(q)
      );
    });
  }, [activeTab, enrichedEntries, query]);

  const groupedEntries = useMemo(() => {
    const buckets: Record<TimeGroupKey, typeof filteredEntries> = {
      today: [],
      yesterday: [],
      week: [],
      earlier: [],
    };
    for (const item of filteredEntries) {
      buckets[item.group].push(item);
    }
    return GROUP_ORDER
      .map((key) => ({ key, label: GROUP_LABELS[key], items: buckets[key] }))
      .filter((g) => g.items.length > 0);
  }, [filteredEntries]);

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

  useEffect(() => {
    if (!batchMode) {
      setSelectedPlayIds([]);
    }
  }, [batchMode]);

  const playEntries = async (items: typeof enrichedEntries, startIndex = 0) => {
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

  const handlePlayAll = () => {
    const list = filteredEntries.length > 0 ? filteredEntries : enrichedEntries;
    void playEntries(list, 0);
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

  const handleEnqueueNext = async (e: React.MouseEvent, entry: PlayHistoryEntry) => {
    e.stopPropagation();
    const res = await client.queue.enqueueNext({
      key: entry.track.key,
      commandId: crypto.randomUUID(),
    });
    if (res.ok) {
      ui.showToast(`已添加到下一首播放：${entry.track.title}`);
    } else {
      ui.showToast(res.error.message);
    }
  };

  const handleSingleAddToPlaylist = (e: React.MouseEvent, entry: PlayHistoryEntry) => {
    e.stopPropagation();
    ui.openModal({ kind: 'batchPlaylist', keys: [entry.track.key] });
  };

  const handleSingleRemove = (e: React.MouseEvent, entry: PlayHistoryEntry) => {
    e.stopPropagation();
    setRemovedPlayIds((prev) => (prev.includes(entry.playId) ? prev : [...prev, entry.playId]));
    setSelectedPlayIds((prev) => prev.filter((id) => id !== entry.playId));
    ui.showToast(`已从最近播放移除「${entry.track.title}」`);
  };

  const toggleSelectPlayId = (playId: string) => {
    setSelectedPlayIds((prev) =>
      prev.includes(playId) ? prev.filter((id) => id !== playId) : [...prev, playId]
    );
  };

  const handleToggleSelectAll = () => {
    if (allSelected) {
      setSelectedPlayIds([]);
    } else {
      setSelectedPlayIds(filteredEntries.map((item) => item.entry.playId));
    }
  };

  const handleRowClick = (item: (typeof filteredEntries)[number]) => {
    if (batchMode) {
      toggleSelectPlayId(item.entry.playId);
      return;
    }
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

  if (enrichedEntries.length === 0) {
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

  const filterTabs: Array<{ id: FilterTab; label: string }> = [
    { id: 'all', label: '全部' },
    { id: 'today', label: '今天' },
    { id: 'week', label: '近 7 天' },
    { id: 'liked', label: '已喜欢' },
  ];

  return (
    <div className="recent-page">
      {/* Single-Line Sleek Header */}
      <header className="recent-header">
        <div className="recent-header-info">
          <h1 className="recent-header-title">最近播放</h1>
          <span className="recent-header-sub">
            {headerStats.totalCount} 首
            {headerStats.todayCount > 0
              ? ` · 今日 ${headerStats.todayDuration}`
              : ` · 共 ${headerStats.totalDuration}`}
          </span>
        </div>

        <div className="recent-header-actions">
          <button
            type="button"
            className="recent-act-primary"
            onClick={handlePlayAll}
          >
            <PlayIcon size={12} />
            <span>播放全部</span>
          </button>
          <button
            type="button"
            className="recent-act-secondary"
            onClick={() => void handleShuffleRevisit()}
          >
            <ModeIcon mode="shuffle" size={12} />
            <span>随机重温</span>
          </button>
        </div>
      </header>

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
                {tab.label}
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
                placeholder="筛选歌曲、歌手、专辑..."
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
              {batchMode ? '完成' : '多选'}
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
                <PlusIcon size={13} />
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

        {groupedEntries.length === 0 ? (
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
          <div className="recent-tl-groups">
            {groupedEntries.map((group) => (
              <div key={group.key} className="recent-tl-group">
                <div className="recent-group-head">
                  <div className="recent-group-head-left">
                    <h2 className="recent-group-title">{group.label}</h2>
                    <span className="recent-group-count mono">{group.items.length} 首</span>
                  </div>
                  <span className="recent-group-line" aria-hidden="true" />
                  {!batchMode && (
                    <button
                      type="button"
                      className="recent-group-play"
                      onClick={() => void playEntries(group.items, 0)}
                    >
                      <PlayIcon size={11} />
                      <span>播放{group.label}</span>
                    </button>
                  )}
                </div>

                <div className="recent-tl-list" role="list">
                  {group.items.map((item) => {
                    const track = item.entry.track;
                    const isHighlighted = !batchMode && item.isCurrent;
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
                          <div className="recent-tl-title ellipsis" title={track.title}>
                            {track.title}
                          </div>
                          <div className="recent-tl-artist ellipsis" title={track.artistText || '未知歌手'}>
                            {track.artistText || '未知歌手'}
                          </div>
                        </div>

                        <div className="recent-tl-album ellipsis" title={item.albumText}>
                          {item.albumText}
                        </div>

                        <div className="recent-tl-right">
                          {!batchMode && (
                            <div className="recent-tl-quick">
                              <button
                                type="button"
                                className="recent-tl-qbtn"
                                onClick={(e) => void handleEnqueueNext(e, item.entry)}
                                title="下一首播放"
                                aria-label={`将 ${track.title} 添加到下一首播放`}
                              >
                                <svg
                                  width="14"
                                  height="14"
                                  viewBox="0 0 24 24"
                                  fill="none"
                                  stroke="currentColor"
                                  strokeWidth="1.9"
                                  strokeLinecap="round"
                                  strokeLinejoin="round"
                                  aria-hidden="true"
                                >
                                  <path d="M3 6h12" />
                                  <path d="M3 12h9" />
                                  <path d="M3 18h6" />
                                  <path d="M16 14l5 3-5 3v-6z" />
                                </svg>
                              </button>
                              <button
                                type="button"
                                className="recent-tl-qbtn"
                                onClick={(e) => handleSingleAddToPlaylist(e, item.entry)}
                                title="加入歌单"
                                aria-label={`将 ${track.title} 加入歌单`}
                              >
                                <PlusIcon size={14} />
                              </button>
                              <button
                                type="button"
                                className="recent-tl-qbtn danger"
                                onClick={(e) => handleSingleRemove(e, item.entry)}
                                title="移除这条记录"
                                aria-label={`从最近播放移除 ${track.title}`}
                              >
                                <CloseIcon size={13} />
                              </button>
                            </div>
                          )}

                          <span
                            className={`recent-tl-time ${item.isActivePlaying ? 'is-live' : ''}`}
                          >
                            {item.timeLabel}
                          </span>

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
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
};
