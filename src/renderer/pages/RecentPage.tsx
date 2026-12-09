import React, { useMemo, useState } from 'react';
import type { PlayHistoryEntry } from '../../shared';
import { useDesktopClient, useLibrarySnapshot, usePlayerSnapshot } from '../client';
import { useNavigation } from '../state/NavigationContext';
import { useUI } from '../state/UIContext';
import { TrackList } from '../components/TrackList';
import { CloseIcon, HeartIcon, ModeIcon, PauseIcon, PlayIcon } from '../components/Icons';

type TimeBucket = 'all' | 'today' | 'week' | 'older';

function startOfTodayMs(now: Date): number {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
}

function classifyBucket(playedAtMs: number, now: Date): Exclude<TimeBucket, 'all'> {
  if (!Number.isFinite(playedAtMs) || playedAtMs <= 0) return 'today';
  const todayStart = startOfTodayMs(now);
  if (playedAtMs >= todayStart) return 'today';
  const weekStart = todayStart - 6 * 86_400_000;
  if (playedAtMs >= weekStart) return 'week';
  return 'older';
}

function formatRelativePlayedAt(entry: PlayHistoryEntry, now: Date): string {
  const ms = entry.playedAtMs;
  if (!Number.isFinite(ms) || ms <= 0) return entry.playedAtLabel;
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

export const RecentPage: React.FC = () => {
  const client = useDesktopClient();
  const library = useLibrarySnapshot();
  const player = usePlayerSnapshot();
  const nav = useNavigation();
  const ui = useUI();

  const [bucket, setBucket] = useState<TimeBucket>('all');
  const [query, setQuery] = useState('');
  const [selecting, setSelecting] = useState(false);

  const now = new Date();
  const history = library.recentHistory;
  const favSet = useMemo(() => new Set(library.favoriteTrackIds), [library.favoriteTrackIds]);

  const enrichedEntries = useMemo(
    () =>
      history.map((entry) => {
        const isCurrent = player.track?.id === entry.track.id;
        const isActivePlaying = isCurrent && player.status === 'playing';
        const relativeLabel = isActivePlaying ? '正在播放' : formatRelativePlayedAt(entry, now);
        return {
          entry,
          bucket: classifyBucket(entry.playedAtMs, now),
          isCurrent,
          isActivePlaying,
          relativeLabel,
          trackWithLabel: {
            ...entry.track,
            playedAtLabel: relativeLabel,
          },
        };
      }),
    [history, player.status, player.track?.id]
  );

  const stats = useMemo(() => {
    const totalMs = history.reduce((sum, item) => sum + (item.track.durationMs ?? 0), 0);
    const artists = new Set(history.map((item) => item.track.artistText).filter(Boolean));
    return {
      count: history.length,
      durationText: formatTotalDuration(totalMs),
      artistCount: artists.size,
    };
  }, [history]);

  const bucketCounts = useMemo(() => {
    const counts: Record<TimeBucket, number> = { all: enrichedEntries.length, today: 0, week: 0, older: 0 };
    for (const item of enrichedEntries) counts[item.bucket] += 1;
    return counts;
  }, [enrichedEntries]);

  const filteredTracks = useMemo(() => {
    const q = query.trim().toLowerCase();
    return enrichedEntries
      .filter((item) => {
        if (bucket !== 'all' && item.bucket !== bucket) return false;
        if (!q) return true;
        const t = item.entry.track;
        return (
          t.title.toLowerCase().includes(q) ||
          t.artistText.toLowerCase().includes(q) ||
          (t.album || '').toLowerCase().includes(q)
        );
      })
      .map((item) => item.trackWithLabel);
  }, [bucket, enrichedEntries, query]);

  const quickResumeItems = useMemo(() => enrichedEntries.slice(0, 5), [enrichedEntries]);

  const playList = async (keys: typeof filteredTracks[number]['key'][], startIndex = 0) => {
    if (keys.length === 0) return;
    const res = await client.player.playTrackList({ keys, startIndex });
    if (!res.ok) {
      ui.showToast(res.error.message);
      if (res.error.action === 'chooseSource') nav.openSettingsTab('sources');
    }
  };

  const handlePlayAll = () => {
    const list = filteredTracks.length > 0 ? filteredTracks : enrichedEntries.map((i) => i.trackWithLabel);
    void playList(list.map((t) => t.key), 0);
  };

  const handleShufflePlay = async () => {
    const list = filteredTracks.length > 0 ? filteredTracks : enrichedEntries.map((i) => i.trackWithLabel);
    if (list.length === 0) return;
    const shuffled = [...list];
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    await client.player.setMode({ mode: 'shuffle' });
    await playList(shuffled.map((t) => t.key), 0);
  };

  const handleCardPlay = (index: number) => {
    const item = quickResumeItems[index];
    if (!item) return;
    if (item.isCurrent) {
      void client.player.togglePlay();
      return;
    }
    void playList(enrichedEntries.map((e) => e.entry.track.key), index);
  };

  const handleToggleFav = async (e: React.MouseEvent, entry: PlayHistoryEntry) => {
    e.stopPropagation();
    const isFav = favSet.has(entry.track.id);
    await client.library.setFavorite({ key: entry.track.key, favorite: !isFav });
    ui.showToast(!isFav ? '已添加到「喜爱的歌曲」' : '已取消喜爱');
  };

  const filterTabs: Array<{ id: TimeBucket; label: string }> = [
    { id: 'all', label: '全部' },
    ...(bucketCounts.today > 0 ? [{ id: 'today' as const, label: '今天' }] : []),
    ...(bucketCounts.week > 0 ? [{ id: 'week' as const, label: '近 7 天' }] : []),
    ...(bucketCounts.older > 0 ? [{ id: 'older' as const, label: '更早' }] : []),
  ];

  return (
    <div className="recent-page">
      <div className="page-header recent-header">
        <div className="recent-header-copy">
          <h1 className="h1">最近播放</h1>
          {stats.count > 0 && (
            <p className="recent-stats">
              <span>共 {stats.count} 首</span>
              <span aria-hidden="true">·</span>
              <span>{stats.durationText}</span>
              {stats.artistCount > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{stats.artistCount} 位艺术家</span>
                </>
              )}
            </p>
          )}
        </div>

        {stats.count > 0 && (
          <div className="recent-header-actions">
            <button type="button" className="btn primary" onClick={handlePlayAll}>
              <PlayIcon size={12} />
              <span>全部播放</span>
            </button>
            <button type="button" className="btn" onClick={() => void handleShufflePlay()}>
              <ModeIcon mode="shuffle" size={13} />
              <span>随机播放</span>
            </button>
          </div>
        )}
      </div>

      {stats.count === 0 ? (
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
      ) : (
        <>
          <section className="recent-shelf" aria-label="继续收听">
            <div className="sec-head">
              <h2 className="h2">继续收听</h2>
              <span className="recent-sec-hint">点击封面立即续播</span>
            </div>
            <div className="recent-shelf-grid">
              {quickResumeItems.map((item, idx) => {
                const track = item.entry.track;
                const isFav = favSet.has(track.id);
                return (
                  <div
                    key={`${item.entry.playId}-${track.id}`}
                    className={`recent-card ${item.isCurrent ? 'is-current' : ''}`}
                    role="button"
                    tabIndex={0}
                    onClick={() => handleCardPlay(idx)}
                    onContextMenu={(e) => ui.openTrackContextMenu(e, track)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        handleCardPlay(idx);
                      }
                    }}
                  >
                    <div className="recent-card-art">
                      <img
                        className="img-fill"
                        src={track.artwork.url || '/assets/desktop/cover-1.jpg'}
                        alt=""
                      />
                      <span className={`recent-card-badge ${item.isActivePlaying ? 'live' : ''}`}>
                        {item.isActivePlaying && (
                          <span className="recent-eq-bars" aria-hidden="true">
                            <i />
                            <i />
                            <i />
                          </span>
                        )}
                        <span>{item.relativeLabel}</span>
                      </span>
                      <button
                        type="button"
                        className={`recent-card-fav ${isFav ? 'liked' : ''}`}
                        onClick={(e) => void handleToggleFav(e, item.entry)}
                        title={isFav ? '取消喜爱' : '喜欢'}
                        aria-label={isFav ? '取消喜爱' : '喜欢'}
                        aria-pressed={isFav}
                      >
                        <HeartIcon size={14} filled={isFav} />
                      </button>
                      <span className="recent-card-play" aria-hidden="true">
                        {item.isActivePlaying ? <PauseIcon size={15} /> : <PlayIcon size={15} />}
                      </span>
                    </div>
                    <div className="recent-card-meta">
                      <div className="ellipsis recent-card-title">{track.title}</div>
                      <div className="ellipsis recent-card-artist">{track.artistText}</div>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          <section className="recent-history-sec" aria-label="播放记录列表">
            <div className="recent-toolbar">
              <div className="recent-toolbar-left">
                <h2 className="h2">播放记录</h2>
                {filterTabs.length > 1 && (
                  <div className="recent-filter-pills" role="tablist" aria-label="按时间筛选">
                    {filterTabs.map((tab) => (
                      <button
                        key={tab.id}
                        type="button"
                        role="tab"
                        aria-selected={bucket === tab.id}
                        className={`recent-pill ${bucket === tab.id ? 'active' : ''}`}
                        onClick={() => setBucket(tab.id)}
                      >
                        <span>{tab.label}</span>
                        <span className="recent-pill-count mono">{bucketCounts[tab.id]}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="recent-toolbar-right">
                <div className="recent-search-box">
                  <input
                    type="text"
                    className="recent-search-input"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="筛选歌名或歌手…"
                    aria-label="筛选最近播放"
                  />
                  {query && (
                    <button
                      type="button"
                      className="recent-search-clear"
                      onClick={() => setQuery('')}
                      aria-label="清空筛选"
                    >
                      <CloseIcon size={12} />
                    </button>
                  )}
                </div>
                <button
                  type="button"
                  className={`pl-sort-btn ${selecting ? 'active' : ''}`}
                  aria-pressed={selecting}
                  onClick={() => setSelecting((v) => !v)}
                >
                  多选
                </button>
              </div>
            </div>

            {filteredTracks.length === 0 ? (
              <div className="recent-filter-empty">
                <span>没有匹配当前筛选条件的记录</span>
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    setBucket('all');
                    setQuery('');
                  }}
                >
                  清除筛选
                </button>
              </div>
            ) : (
              <TrackList
                tracks={filteredTracks}
                showPlayedTime
                showSourceTag
                selecting={selecting}
                onSelectingChange={setSelecting}
                emptyText="暂无最近播放记录"
              />
            )}
          </section>
        </>
      )}
    </div>
  );
};
