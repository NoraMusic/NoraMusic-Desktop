import React, { useMemo, useState } from 'react';
import type { PlayHistoryEntry } from '../../shared';
import { sizedArtworkUrl } from '../../shared/playlistArtwork';
import { useDesktopClient, useLibrarySnapshot, usePlayerSnapshot, useQueueSnapshot } from '../client';
import { useNavigation } from '../state/NavigationContext';
import { useUI } from '../state/UIContext';
import { CloseIcon, HeartIcon, ModeIcon, MoreIcon, PlayIcon } from '../components/Icons';

type FilterTab = 'all' | 'today' | 'liked';
type TimeGroupKey = 'today' | 'yesterday' | 'week' | 'earlier';

const GROUP_ORDER: TimeGroupKey[] = ['today', 'yesterday', 'week', 'earlier'];
const GROUP_LABELS: Record<TimeGroupKey, string> = {
  today: '今天',
  yesterday: '昨天',
  week: '上周',
  earlier: '更早',
};

const FILTER_TABS: Array<{ id: FilterTab; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'today', label: '今天' },
  { id: 'liked', label: '已喜欢' },
];

function startOfTodayMs(now: Date): number {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
}

function getTimeGroup(playedAtMs: number, now: Date): TimeGroupKey {
  if (!Number.isFinite(playedAtMs) || playedAtMs <= 0) return 'today';
  const todayStart = startOfTodayMs(now);
  if (playedAtMs >= todayStart) return 'today';
  if (playedAtMs >= todayStart - 86_400_000) return 'yesterday';
  if (playedAtMs >= todayStart - 6 * 86_400_000) return 'week';
  return 'earlier';
}

function formatRelative(playedAtMs: number, now: Date): string {
  if (!Number.isFinite(playedAtMs) || playedAtMs <= 1_000) return '最近听过';
  const diffMs = now.getTime() - playedAtMs;
  if (diffMs >= 0 && diffMs < 60_000) return '刚刚听过';
  if (diffMs >= 0 && diffMs < 3_600_000) return `${Math.floor(diffMs / 60_000)} 分钟前听过`;
  if (diffMs >= 0 && diffMs < 86_400_000) return `${Math.floor(diffMs / 3_600_000)} 小时前听过`;
  const date = new Date(playedAtMs);
  return `${date.getMonth() + 1} 月 ${date.getDate()} 日听过`;
}

function formatTotalDuration(totalMs: number): string {
  const totalMin = Math.round(totalMs / 60_000);
  if (totalMin < 1) return '不足 1 分钟';
  if (totalMin < 60) return `${totalMin} 分钟`;
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return m > 0 ? `${h} 小时 ${m} 分钟` : `${h} 小时`;
}

export const RecentPage: React.FC = () => {
  const client = useDesktopClient();
  const library = useLibrarySnapshot();
  const player = usePlayerSnapshot();
  const queue = useQueueSnapshot();
  const nav = useNavigation();
  const ui = useUI();

  const [activeTab, setActiveTab] = useState<FilterTab>('all');
  const [query, setQuery] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);

  const now = new Date();
  const favSet = useMemo(() => new Set(library.favoriteTrackIds), [library.favoriteTrackIds]);

  const enrichedEntries = useMemo(
    () =>
      library.recentHistory
        .map((entry) => {
          const isCurrent = player.track?.id === entry.track.id;
          return {
            entry,
            group: getTimeGroup(entry.playedAtMs, now),
            isToday: getTimeGroup(entry.playedAtMs, now) === 'today',
            isCurrent,
            isActivePlaying: isCurrent && player.status === 'playing',
            isFav: favSet.has(entry.track.id),
            relativeText: formatRelative(entry.playedAtMs, now),
            coverUrl: sizedArtworkUrl(entry.track.artwork.url || '/assets/desktop/cover-1.jpg', 'card'),
          };
        }),
    [favSet, library.recentHistory, player.status, player.track?.id]
  );

  const latest = useMemo(
    () =>
      enrichedEntries.reduce<(typeof enrichedEntries)[number] | undefined>(
        (best, item) => (!best || item.entry.playedAtMs > best.entry.playedAtMs ? item : best),
        undefined
      ),
    [enrichedEntries]
  );

  const headerStats = useMemo(() => {
    const todayItems = enrichedEntries.filter((item) => item.isToday);
    const todayMs = todayItems.reduce((sum, item) => sum + (item.entry.track.durationMs ?? 0), 0);
    return {
      totalCount: enrichedEntries.length,
      todayDuration: formatTotalDuration(todayMs),
      todayHasTracks: todayItems.some((item) => (item.entry.track.durationMs ?? 0) > 0),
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
    for (const item of filteredEntries) buckets[item.group].push(item);
    return GROUP_ORDER
      .map((key) => ({ key, label: GROUP_LABELS[key], items: buckets[key] }))
      .filter((group) => group.items.length > 0);
  }, [filteredEntries]);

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

  const playItem = (item: (typeof enrichedEntries)[number]) => {
    if (item.isCurrent) {
      void client.player.togglePlay();
      return;
    }
    const idx = filteredEntries.findIndex((entry) => entry.entry.playId === item.entry.playId);
    void playEntries(idx >= 0 ? filteredEntries : [item], idx >= 0 ? idx : 0);
  };

  const confirmReplaceQueue = (shuffle: boolean, run: () => Promise<string>) => {
    const existingQueueCount = (queue.current ? 1 : 0) + queue.upcoming.length;
    if (existingQueueCount > 0) {
      ui.openModal({
        kind: 'confirmLibraryAction',
        title: shuffle ? '随机播放并替换播放队列？' : '播放全部并替换播放队列？',
        description: `当前播放队列中已有 ${existingQueueCount} 首歌曲，此操作会替换当前播放队列。`,
        label: shuffle ? '确认随机播放' : '确认播放全部',
        confirm: run,
      });
      return;
    }
    void run();
  };

  const handlePlayAll = () => {
    const list = filteredEntries.length > 0 ? filteredEntries : enrichedEntries;
    if (list.length === 0) return;
    confirmReplaceQueue(false, async () => {
      await playEntries(list, 0);
      return '已开始播放最近播放列表';
    });
  };

  const handleShuffle = () => {
    const sourceList = filteredEntries.length > 0 ? filteredEntries : enrichedEntries;
    if (sourceList.length === 0) return;
    confirmReplaceQueue(true, async () => {
      const shuffled = [...sourceList];
      for (let i = shuffled.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
      }
      await client.player.setMode({ mode: 'shuffle' });
      await playEntries(shuffled, 0);
      return '已开始随机播放最近播放列表';
    });
  };

  const handleToggleFav = (entry: PlayHistoryEntry) => {
    const nextFav = !favSet.has(entry.track.id);
    void client.library.setFavorite({ key: entry.track.key, favorite: nextFav }).then(() => {
      ui.showToast(nextFav ? '已添加到「喜爱的歌曲」' : '已取消喜爱');
    });
  };

  const removeEntry = async (entry: PlayHistoryEntry) => {
    const result = await client.library.removeRecent({ playId: entry.playId });
    ui.showToast(result.ok ? `已从最近播放移除「${entry.track.title}」` : result.error.message);
  };

  const openMenu = (
    event: React.MouseEvent<HTMLElement> | React.KeyboardEvent<HTMLElement>,
    item: (typeof enrichedEntries)[number]
  ) => {
    ui.openTrackContextMenu(event, item.entry.track, undefined, undefined, undefined, [
      { label: '从最近播放移除', danger: true, action: () => void removeEntry(item.entry) },
    ]);
  };

  const clearFilters = () => {
    setActiveTab('all');
    setQuery('');
  };

  const searchVisible = searchOpen || query.length > 0;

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

  return (
    <div className="recent-page">
      <header className="recent-header">
        <div className="recent-header-info">
          <h1 className="recent-header-title">最近播放</h1>
          <span className="recent-header-sub">
            {headerStats.todayHasTracks
              ? `今天听了 ${headerStats.todayDuration}`
              : `共 ${headerStats.totalCount} 首`}
          </span>
        </div>

        <div className="recent-header-actions">
          <button type="button" className="recent-act-primary" onClick={handlePlayAll}>
            <PlayIcon size={12} />
            <span>播放全部</span>
          </button>
          <button
            type="button"
            className="recent-act-icon"
            onClick={() => void handleShuffle()}
            title="随机播放"
            aria-label="随机播放"
          >
            <ModeIcon mode="shuffle" size={15} />
          </button>
        </div>
      </header>

      <div className="recent-toolbar">
        <div className="recent-chips" role="tablist" aria-label="播放记录筛选">
          {FILTER_TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={activeTab === tab.id}
              className={`recent-chip ${activeTab === tab.id ? 'active' : ''}`}
              onClick={() => setActiveTab(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {searchVisible ? (
          <div className="recent-search open">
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
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="筛选歌曲、歌手..."
              aria-label="筛选最近播放"
            />
            <button
              type="button"
              className="recent-search-clear"
              onClick={() => {
                setQuery('');
                setSearchOpen(false);
              }}
              aria-label="关闭筛选"
            >
              <CloseIcon size={11} />
            </button>
          </div>
        ) : (
          <button
            type="button"
            className="recent-search-btn"
            onClick={() => setSearchOpen(true)}
            title="筛选"
            aria-label="筛选歌曲、歌手"
          >
            <svg
              width="15"
              height="15"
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
          </button>
        )}
      </div>

      {latest && activeTab === 'all' && !query && (
        <section className="recent-continue" aria-label="继续听">
          <button
            type="button"
            className="recent-continue-art"
            onClick={() => playItem(latest)}
            aria-label={`播放「${latest.entry.track.title}」`}
          >
            <img className="img-fill" src={latest.coverUrl} alt="" />
            {latest.isActivePlaying && (
              <span className="recent-continue-eq" aria-hidden="true">
                <span className="recent-eq-bars is-live">
                  <i />
                  <i />
                  <i />
                </span>
              </span>
            )}
          </button>

          <div className="recent-continue-body">
            <span className="recent-continue-kicker">
              {latest.isActivePlaying ? '正在播放' : latest.relativeText}
            </span>
            <span className="recent-continue-title ellipsis" title={latest.entry.track.title}>
              {latest.entry.track.title}
            </span>
            <span className="recent-continue-artist ellipsis" title={latest.entry.track.artistText}>
              {latest.entry.track.artistText || '未知歌手'}
            </span>
          </div>

          <button
            type="button"
            className="recent-continue-play"
            onClick={() => playItem(latest)}
            title={latest.isCurrent ? '暂停' : '播放'}
            aria-label={latest.isCurrent ? '暂停' : '播放'}
          >
            <PlayIcon size={16} />
          </button>
        </section>
      )}

      {groupedEntries.length === 0 ? (
        <div className="recent-filter-empty">
          <span>没有匹配当前筛选条件的播放记录</span>
          <button type="button" className="btn" onClick={clearFilters}>
            清除筛选
          </button>
        </div>
      ) : (
        <div className="recent-groups">
          {groupedEntries.map((group) => (
            <section key={group.key} className="recent-group" aria-label={group.label}>
              <div className="recent-group-head">
                <h2 className="recent-group-title">{group.label}</h2>
                <button
                  type="button"
                  className="recent-group-play"
                  onClick={() => void playEntries(group.items, 0)}
                  aria-label={`播放${group.label}的 ${group.items.length} 首`}
                >
                  <PlayIcon size={11} />
                  <span>播放本组</span>
                </button>
              </div>

              <div className="recent-grid" role="list">
                {group.items.map((item) => {
                  const track = item.entry.track;
                  const artist = track.artistText || '未知歌手';
                  return (
                    <div
                      key={item.entry.playId}
                      role="listitem"
                      className={`recent-card ${item.isCurrent ? 'is-current' : ''}`}
                    >
                      <div className="recent-card-media">
                        <button
                          type="button"
                          className="recent-card-art"
                          onClick={() => playItem(item)}
                          onContextMenu={(event) => openMenu(event, item)}
                          aria-label={`播放「${track.title}」`}
                        >
                          <img className="img-fill" src={item.coverUrl} alt="" loading="lazy" decoding="async" />
                          <span
                            className={`recent-card-overlay ${item.isActivePlaying ? 'is-playing' : ''}`}
                            aria-hidden="true"
                          >
                            {item.isActivePlaying ? (
                              <span className="recent-eq-bars is-live">
                                <i />
                                <i />
                                <i />
                              </span>
                            ) : (
                              <PlayIcon size={16} />
                            )}
                          </span>
                        </button>

                        <button
                          type="button"
                          className={`recent-card-like ${item.isFav ? 'liked' : ''}`}
                          onClick={() => handleToggleFav(item.entry)}
                          title={item.isFav ? '取消喜爱' : '喜欢'}
                          aria-label={item.isFav ? `取消喜爱 ${track.title}` : `喜欢 ${track.title}`}
                          aria-pressed={item.isFav}
                        >
                          <HeartIcon size={12} filled={item.isFav} />
                        </button>

                        <button
                          type="button"
                          className="recent-card-more"
                          onClick={(event) => openMenu(event, item)}
                          title="更多操作"
                          aria-label={`更多操作：${track.title}`}
                        >
                          <MoreIcon size={13} />
                        </button>
                      </div>

                      <button
                        type="button"
                        className="recent-card-text"
                        onClick={() => playItem(item)}
                        onContextMenu={(event) => openMenu(event, item)}
                      >
                        <span className="recent-card-title ellipsis" title={track.title}>
                          {track.title}
                        </span>
                        <span className="recent-card-artist ellipsis" title={artist}>
                          {artist}
                        </span>
                      </button>
                    </div>
                  );
                })}
              </div>
            </section>
          ))}
        </div>
      )}

      <div className="recent-fade" aria-hidden="true" />
    </div>
  );
};
