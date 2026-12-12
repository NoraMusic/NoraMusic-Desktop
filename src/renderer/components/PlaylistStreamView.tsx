import React, { useEffect, useMemo, useState } from 'react';
import type { PlaylistSummary, TrackKey, TrackSummary } from '../../shared';
import { isPlaceholderArtwork } from '../../shared/playlistArtwork';
import { useDesktopClient } from '../client';
import { useNavigation } from '../state/NavigationContext';
import { useUI } from '../state/UIContext';
import { HeartIcon, ModeIcon, MoreIcon, PlayIcon } from './Icons';
import { requireResult } from './LibraryDialogs';
import { TrackStream, describeQuality, isLosslessTrack } from './TrackStream';

export interface PlaylistStreamViewProps {
  playlist: PlaylistSummary;
  tracks: TrackSummary[];
  contextPlaylistId?: string;
  onEdit?: () => void;
  onLoadMore?: () => void;
  loadingMore?: boolean;
  moreError?: string;
  totalTracks?: number;
}

const FALLBACK_COVER = '/assets/desktop/cover-1.jpg';

function hasRealArtwork(track: TrackSummary): boolean {
  if (!track.artwork || isPlaceholderArtwork(track.artwork)) return false;
  const url = track.artwork.url?.trim() || '';
  if (!url) return false;
  const lower = url.toLowerCase();
  return !lower.startsWith('data:image/svg+xml') && !lower.includes('placeholder') && !lower.endsWith('.svg');
}

function pickRecordWallTracks(tracks: TrackSummary[], shuffle: boolean, excludeIds?: Set<string>): TrackSummary[] {
  if (tracks.length === 0) return [];
  const withRealArt = tracks.filter(hasRealArtwork);
  const pool = withRealArt.length >= 5 ? withRealArt : tracks;
  if (!shuffle) return pool.slice(0, 5);
  const fresh = excludeIds && pool.length > 5 ? pool.filter((t) => !excludeIds.has(t.id)) : pool;
  const source = fresh.length >= 5 ? fresh : pool;
  return [...source].sort(() => Math.random() - 0.5).slice(0, 5);
}

function formatTotalDuration(tracks: TrackSummary[]): string | null {
  if (tracks.length === 0 || tracks.some((track) => !track.durationMs)) return null;
  const totalMin = Math.round(tracks.reduce((sum, track) => sum + (track.durationMs ?? 0), 0) / 60_000);
  if (totalMin < 1) return '不足 1 分钟';
  if (totalMin < 60) return `${totalMin} 分钟`;
  const hours = Math.floor(totalMin / 60);
  const minutes = totalMin % 60;
  return minutes > 0 ? `${hours} 小时 ${minutes} 分钟` : `${hours} 小时`;
}

export const PlaylistStreamView: React.FC<PlaylistStreamViewProps> = ({
  playlist,
  tracks,
  contextPlaylistId,
  onEdit,
  onLoadMore,
  loadingMore,
  moreError,
  totalTracks,
}) => {
  const client = useDesktopClient();
  const nav = useNavigation();
  const ui = useUI();
  const [downloading, setDownloading] = useState(false);
  const [selectedArtist, setSelectedArtist] = useState<string>('all');
  const [wallIds, setWallIds] = useState<string[]>([]);
  const [flipNonce, setFlipNonce] = useState(0);

  const isFavorites = Boolean(playlist.systemFavorites);

  const topArtists = useMemo(() => {
    if (!isFavorites) return [];
    const counts = new Map<string, number>();
    for (const track of tracks) {
      const names = track.artists.length ? track.artists : [track.artistText];
      const seen = new Set<string>();
      for (const raw of names) {
        const name = raw.trim();
        if (!name || name === '未知歌手' || seen.has(name)) continue;
        seen.add(name);
        counts.set(name, (counts.get(name) ?? 0) + 1);
      }
    }
    return [...counts.entries()]
      .filter(([, count]) => count >= 2)
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-CN'))
      .slice(0, 6)
      .map(([name, count]) => ({ name, count }));
  }, [isFavorites, tracks]);

  useEffect(() => {
    if (selectedArtist !== 'all' && !topArtists.some((a) => a.name === selectedArtist)) {
      setSelectedArtist('all');
    }
  }, [selectedArtist, topArtists]);

  const wallTracks = useMemo(() => {
    if (!isFavorites) return [];
    if (wallIds.length > 0) {
      const byId = new Map(tracks.map((t) => [t.id, t]));
      const resolved = wallIds.map((id) => byId.get(id)).filter((t): t is TrackSummary => Boolean(t));
      if (resolved.length > 0) return resolved;
    }
    return pickRecordWallTracks(tracks, false);
  }, [isFavorites, tracks, wallIds]);

  const displayedTracks = useMemo(() => {
    if (!isFavorites || selectedArtist === 'all') return tracks;
    return tracks.filter((track) => {
      const names = track.artists.length ? track.artists : [track.artistText];
      return names.some((raw) => raw.trim() === selectedArtist);
    });
  }, [isFavorites, selectedArtist, tracks]);

  const artistCount = useMemo(
    () =>
      new Set(
        tracks
          .flatMap((track) => (track.artists.length ? track.artists : [track.artistText]))
          .map((artist) => artist.trim())
          .filter(Boolean)
      ).size,
    [tracks]
  );
  const durationLabel = useMemo(() => formatTotalDuration(tracks), [tracks]);
  const lossless = useMemo(() => {
    const rated = tracks.filter((track) => describeQuality(track));
    if (rated.length === 0) return null;
    const count = rated.filter(isLosslessTrack).length;
    return { count, total: rated.length, percent: Math.round((count / rated.length) * 100) };
  }, [tracks]);

  const playList = async (shuffle: boolean, sourceList: TrackSummary[] = displayedTracks) => {
    if (sourceList.length === 0) return;
    const list = shuffle ? [...sourceList].sort(() => Math.random() - 0.5) : sourceList;
    if (shuffle) await client.player.setMode({ mode: 'shuffle' });
    const res = await client.player.playTrackList({ keys: list.map((track) => track.key), startIndex: 0 });
    if (!res.ok) {
      ui.showToast(res.error.message);
      if (res.error.action === 'chooseSource') nav.openSettingsTab('sources');
    }
  };

  const playSingleTrack = async (track: TrackSummary) => {
    const idx = tracks.findIndex((t) => t.id === track.id);
    const res = await client.player.playTrackList({
      keys: tracks.map((item) => item.key),
      startIndex: idx >= 0 ? idx : 0,
    });
    if (!res.ok) {
      ui.showToast(res.error.message);
      if (res.error.action === 'chooseSource') nav.openSettingsTab('sources');
    }
  };

  const shuffleRecordWall = () => {
    const picked = pickRecordWallTracks(tracks, true, new Set(wallTracks.map((t) => t.id)));
    setWallIds(picked.map((t) => t.id));
    setFlipNonce((n) => n + 1);
  };

  const downloadAll = async () => {
    if (downloading) return;
    setDownloading(true);
    try {
      const result = await client.storage.download({ playlistId: playlist.id });
      ui.showToast(result.ok ? `已加入 ${result.data.added} 首，跳过 ${result.data.skipped} 首。` : result.error.message);
    } finally {
      setDownloading(false);
    }
  };

  const removeSelected = async (keys: TrackKey[]) => {
    try {
      const { changed } = requireResult(
        await client.library.removeTracksFromPlaylist({ playlistId: playlist.id, keys })
      );
      ui.showToast(isFavorites ? `已取消喜爱 ${changed} 首` : `已从当前歌单移除 ${changed} 首`);
    } catch (error) {
      ui.showToast(error instanceof Error ? error.message : '操作失败，请重试。');
    }
  };

  if (tracks.length === 0) {
    return (
      <div className="ps-page">
        <div className="ps-empty-card">
          <div className="ps-empty-icon" aria-hidden="true">
            <PlayIcon size={22} />
          </div>
          <h3>{isFavorites ? '还没有喜欢的歌曲' : '这个歌单还没有歌曲'}</h3>
          <p>
            {isFavorites
              ? '在任意歌曲上点一下红心，它就会出现在这里。'
              : '在任意歌曲的菜单里选择「添加到歌单」，把它收进来。'}
          </p>
          <button type="button" className="btn primary" onClick={() => nav.go('discover')}>
            去主页发现音乐
          </button>
        </div>
      </div>
    );
  }

  const countLabel =
    totalTracks && totalTracks > tracks.length
      ? `已加载 ${tracks.length} / ${totalTracks} 首歌曲`
      : `${tracks.length} 首歌曲`;

  const eyebrow = isFavorites ? '私人唱片馆 · 收藏歌单' : playlist.custom ? '资料库 · 自建歌单' : '曲库 · 歌单';
  const latestFav = isFavorites ? tracks[0] : undefined;

  return (
    <div className={`ps-page${isFavorites ? ' is-favorites-page' : ''}`}>
      {isFavorites ? (
        <header className="fav-hero">
          <div className="fav-hero-copy">
            <div className="fav-hero-kicker">
              <HeartIcon size={12} filled />
              <span>{eyebrow}</span>
            </div>
            <h1 className="ps-hero-title">{playlist.name}</h1>
            <div className="ps-hero-meta">
              <span>{countLabel}</span>
              {artistCount > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{artistCount} 位歌手</span>
                </>
              )}
              {latestFav && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="ellipsis">最近喜爱《{latestFav.title}》</span>
                </>
              )}
            </div>

            <div className="ps-hero-actions">
              <button type="button" className="ps-play" onClick={() => void playList(false)}>
                <PlayIcon size={12} />
                <span>播放全部</span>
              </button>
              <button type="button" className="ps-tonal" onClick={() => void playList(true)}>
                <ModeIcon mode="shuffle" size={14} />
                <span>随机漫游</span>
              </button>
              <button
                type="button"
                className="ps-icon-btn"
                disabled={downloading}
                onClick={() => void downloadAll()}
                title={downloading ? '正在获取全部曲目' : '全部下载'}
                aria-label={downloading ? '正在获取全部曲目' : '全部下载'}
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                  <polyline points="7 10 12 15 17 10" />
                  <line x1="12" y1="15" x2="12" y2="3" />
                </svg>
              </button>
              <button
                type="button"
                className="ps-icon-btn"
                aria-haspopup="menu"
                onClick={(event) => ui.openPlaylistContextMenu(event, playlist)}
                title="更多歌单操作"
                aria-label="更多歌单操作"
              >
                <MoreIcon size={15} />
              </button>
            </div>
          </div>

          <div className="fav-record-wall">
            {tracks.length > 5 && (
              <button
                type="button"
                className="fav-rw-shuffle"
                onClick={shuffleRecordWall}
                title="随机翻牌 5 首喜爱私藏"
                aria-label="换一批翻牌"
              >
                <svg
                  key={flipNonce}
                  className={flipNonce > 0 ? 'fav-rw-spin' : undefined}
                  width="12"
                  height="12"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M21 12a9 9 0 1 1-2.64-6.36" />
                  <polyline points="21 3 21 9 15 9" />
                </svg>
                <span>换一批翻牌</span>
              </button>
            )}

            <div className="fav-rw-fan" key={flipNonce}>
              {wallTracks.map((track, idx) => (
                <button
                  key={`${flipNonce}-${track.id}`}
                  type="button"
                  className={`fav-rw-tile t${idx + 1}${flipNonce > 0 ? ' flipping' : ''}`}
                  style={flipNonce > 0 ? { animationDelay: `${idx * 45}ms` } : undefined}
                  onClick={() => void playSingleTrack(track)}
                  title={`点击播放：${track.title} - ${track.artistText}`}
                  aria-label={`播放私藏封面：${track.title}`}
                >
                  <img
                    className="img-fill"
                    src={track.artwork.url || FALLBACK_COVER}
                    alt=""
                    loading="lazy"
                    decoding="async"
                  />
                  <span className="fav-rw-tip" aria-hidden="true">
                    <span className="fav-rw-tip-t ellipsis">{track.title}</span>
                    <span className="fav-rw-tip-s ellipsis">{track.artistText}</span>
                  </span>
                </button>
              ))}
            </div>
          </div>
        </header>
      ) : (
        <header className="ps-hero">
          <div className="ps-hero-ambient" aria-hidden="true" />

          <div className="ps-hero-main">
            <div className="ps-hero-art" aria-hidden="true">
              <img className="img-fill" src={playlist.artwork.url} alt="" />
            </div>

            <div className="ps-hero-body">
              <div className="ps-hero-eyebrow">{eyebrow}</div>
              <h1 className="ps-hero-title">{playlist.name}</h1>
              {playlist.description && <p className="ps-hero-desc">{playlist.description}</p>}
              <div className="ps-hero-meta">
                <span>{countLabel}</span>
                {artistCount > 0 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>{artistCount} 位歌手</span>
                  </>
                )}
                {durationLabel && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>{durationLabel}</span>
                  </>
                )}
              </div>

              <div className="ps-hero-actions">
                <button type="button" className="ps-play" onClick={() => void playList(false, tracks)}>
                  <PlayIcon size={12} />
                  <span>播放全部</span>
                </button>
                <button type="button" className="ps-tonal" onClick={() => void playList(true, tracks)}>
                  <ModeIcon mode="shuffle" size={14} />
                  <span>随机播放</span>
                </button>
                <button
                  type="button"
                  className="ps-icon-btn"
                  disabled={downloading}
                  onClick={() => void downloadAll()}
                  title={downloading ? '正在获取全部曲目' : '全部下载'}
                  aria-label={downloading ? '正在获取全部曲目' : '全部下载'}
                >
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                    <polyline points="7 10 12 15 17 10" />
                    <line x1="12" y1="15" x2="12" y2="3" />
                  </svg>
                </button>
                {onEdit && (
                  <button
                    type="button"
                    className="ps-icon-btn"
                    onClick={onEdit}
                    title="编辑歌单信息"
                    aria-label="编辑歌单信息"
                  >
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M12 20h9" />
                      <path d="M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4 12.5-12.5z" />
                    </svg>
                  </button>
                )}
                <button
                  type="button"
                  className="ps-icon-btn"
                  aria-haspopup="menu"
                  onClick={(event) => ui.openPlaylistContextMenu(event, playlist)}
                  title="更多歌单操作"
                  aria-label="更多歌单操作"
                >
                  <MoreIcon size={15} />
                </button>
              </div>
            </div>
          </div>

          {lossless && (
            <div className="ps-hero-stat">
              <span className="ps-hero-stat-label">无损覆盖率</span>
              <strong className="ps-hero-stat-value">{lossless.percent}%</strong>
              <span className="ps-hero-stat-sub">
                Lossless · {lossless.count}/{lossless.total}
              </span>
            </div>
          )}
        </header>
      )}

      {isFavorites && topArtists.length > 0 && (
        <div className="fav-artist-bar" role="tablist" aria-label="常爱歌手快筛">
          <button
            type="button"
            role="tab"
            aria-selected={selectedArtist === 'all'}
            className={`fav-chip${selectedArtist === 'all' ? ' active' : ''}`}
            onClick={() => setSelectedArtist('all')}
          >
            <span>全部</span>
            <small className="mono">{tracks.length}</small>
          </button>
          {topArtists.map((artist) => (
            <button
              key={artist.name}
              type="button"
              role="tab"
              aria-selected={selectedArtist === artist.name}
              className={`fav-chip${selectedArtist === artist.name ? ' active' : ''}`}
              onClick={() => setSelectedArtist(artist.name)}
            >
              <span>{artist.name}</span>
              <small className="mono">{artist.count}</small>
            </button>
          ))}
        </div>
      )}

      <TrackStream
        tracks={displayedTracks}
        contextPlaylistId={contextPlaylistId}
        canReorder={Boolean(playlist.custom && contextPlaylistId && tracks.length === playlist.trackIds.length)}
        defaultSortLabel={isFavorites ? '收藏顺序' : '歌单顺序'}
        favoritesClean={isFavorites}
        allowViewSwitch={isFavorites}
        batchRemoveLabel={isFavorites ? '取消喜爱' : '从歌单移除'}
        onBatchRemove={isFavorites || playlist.custom ? (keys) => void removeSelected(keys) : undefined}
        onLoadMore={onLoadMore}
        loadingMore={loadingMore}
        moreError={moreError}
        totalTracks={totalTracks}
      />
    </div>
  );
};
