import { pageRequest } from '../client/pagePreload';
import React, { useEffect, useRef, useState } from 'react';
import type { PlaylistDetail } from '../../shared';
import { NO_ARTWORK, updatePlaylistTracks } from '../../shared/playlistArtwork';
import { useDesktopClient, useLibrarySnapshot } from '../client';
import { useNavigation } from '../state/NavigationContext';
import { useUI } from '../state/UIContext';
import { TrackList } from '../components/TrackList';
import { TrackGenreFilter, trackGenres } from '../components/TrackGenreFilter';
import { ModeIcon, MoreIcon, PlayIcon } from '../components/Icons';

export const PlaylistDetailPage: React.FC = () => {
  const client = useDesktopClient();
  const library = useLibrarySnapshot();
  const nav = useNavigation();
  const ui = useUI();

  const [loaded, setLoaded] = useState<{ id: string; detail?: PlaylistDetail; error?: string }>();
  const [retry, setRetry] = useState(0);
  const [genreFilter, setGenreFilter] = useState<{ id: string; genre: string }>();
  const [moreStatus, setMoreStatus] = useState<{ id: string; loading: boolean; error?: string }>();
  const [downloading, setDownloading] = useState(false);
  const loadMoreInFlight = useRef(false);
  const activePlaylistId = useRef(nav.playlistId);
  activePlaylistId.current = nav.playlistId;
  const current = loaded?.id === nav.playlistId ? loaded : undefined;
  const localLibrary = nav.playlistId.startsWith('catalog:') ? undefined : library;
  const loadingMore = moreStatus?.id === nav.playlistId && moreStatus.loading;
  const moreError = moreStatus?.id === nav.playlistId ? moreStatus.error : undefined;

  useEffect(() => {
    let alive = true;
    const request = nav.playlistId.startsWith('catalog:')
      ? pageRequest(client, ['playlist', nav.playlistId], () => client.catalog.getPlaylist({ playlistId: nav.playlistId, cursor: null }))
      : client.library.getPlaylistDetail({ playlistId: nav.playlistId });
    void request.then((res) => {
      if (alive) setLoaded(res.ok
        ? { id: nav.playlistId, detail: res.data }
        : { id: nav.playlistId, error: res.error.message });
    });
    return () => {
      alive = false;
    };
  }, [client, nav.playlistId, localLibrary, retry]);

  const handleLoadMore = async () => {
    const playlistId = nav.playlistId;
    const cursor = current?.detail?.nextCursor;
    if (!playlistId.startsWith('catalog:') || !cursor || loadMoreInFlight.current) return;
    loadMoreInFlight.current = true;
    setMoreStatus({ id: playlistId, loading: true });
    try {
      const res = await client.catalog.getPlaylist({ playlistId, cursor });
      if (activePlaylistId.current !== playlistId) return;
      if (!res.ok) {
        setMoreStatus({ id: playlistId, loading: false, error: res.error.message });
        return;
      }
      setLoaded((previous) => {
        if (previous?.id !== playlistId || !previous.detail) return previous;
        const items = new Map(previous.detail.tracks.map((track) => [track.id, track]));
        for (const track of res.data.tracks) items.set(track.id, track);
        return {
          id: playlistId,
          detail: {
            ...res.data,
            playlist: res.data.playlist,
            tracks: [...items.values()],
          },
        };
      });
      setMoreStatus({ id: playlistId, loading: false });
    } finally {
      loadMoreInFlight.current = false;
      if (activePlaylistId.current === playlistId) {
        setMoreStatus((previous) => previous?.id === playlistId && previous.loading
          ? { id: playlistId, loading: false, error: previous.error }
          : previous);
      }
    }
  };

  if (current?.error) return (
    <div className="plug-empty" role="alert">
      <div>{current.error}</div>
      <button type="button" className="btn" onClick={() => { setLoaded(undefined); setRetry((n) => n + 1); }}>
        重试
      </button>
    </div>
  );
  if (!current?.detail) return <div className="plug-empty" role="status">正在加载歌单…</div>;

  const { playlist, tracks } = current.detail;
  const totalTracks = playlist.trackCount || tracks.length;
  const genres = trackGenres(tracks);
  const genre = genreFilter?.id === nav.playlistId && genres.includes(genreFilter.genre) ? genreFilter.genre : '';
  const visibleTracks = genre ? tracks.filter((track) => track.genres?.includes(genre)) : tracks;
  const totalMin = Math.max(
    1,
    Math.round(tracks.reduce((sum, x) => sum + ((x.durationMs ?? 240_000) / 1000), 0) / 60)
  );
  const durLabel =
    totalMin >= 60 ? `${Math.floor(totalMin / 60)} 小时 ${totalMin % 60} 分钟` : `${totalMin} 分钟`;

  const handlePlay = async (shuffle: boolean) => {
    const res = await client.player.playPlaylist({ playlistId: playlist.id, shuffle });
    if (!res.ok) {
      ui.showToast(res.error.message);
      if (res.error.action === 'chooseSource') nav.openSettingsTab('sources');
    }
  };

  const handleDownloadAll = async () => {
    if (downloading) return;
    setDownloading(true);
    try {
      const result = await client.storage.download({ playlistId: playlist.id });
      ui.showToast(result.ok ? `已加入 ${result.data.added} 首，跳过 ${result.data.skipped} 首。` : result.error.message);
    } finally {
      setDownloading(false);
    }
  };

  return (
    <>
      <div className="pl-banner">
        <div className="pl-art-lg">
          {playlist.systemFavorites ? (
            <div className="fav-artwork">
              <svg width="68" height="68" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z" />
              </svg>
            </div>
          ) : (
            <img className="img-fill" src={playlist.artwork.url} alt="" />
          )}
        </div>
        <div className="pl-info-col">
          <div>
            <h1 className="h1" style={{ fontSize: 28 }}>
              {playlist.name}
            </h1>
            <div className="pl-curator">{playlist.curator}</div>
            <div className="pl-desc">{playlist.description}</div>
            <div className="pl-meta-line">
              <span>{totalTracks > tracks.length ? `已加载 ${tracks.length} / ${totalTracks} 首歌曲` : `${tracks.length} 首歌曲`}</span>
              <span>·</span>
              <span>{tracks.length > 0 ? durLabel : '0 分钟'}</span>
              <span>·</span>
              <span className="pb-lossless mono">Lossless</span>
            </div>
          </div>

          <div className="pl-actions-bar">
            <div className="pl-actions-l">
              <button
                type="button"
                className="btn primary lg"
                disabled={tracks.length === 0}
                onClick={() => void handlePlay(false)}
              >
                <PlayIcon size={13} />
                <span>播放</span>
              </button>
              <button
                type="button"
                className="btn tinted lg"
                disabled={tracks.length === 0}
                onClick={() => void handlePlay(true)}
              >
                <ModeIcon mode="shuffle" size={14} />
                <span>随机播放</span>
              </button>
            </div>
            <div className="pl-actions-r">
              {playlist.custom && <button type="button" className="btn" onClick={() => {
                const byId = new Map(tracks.map((track) => [track.id, track.artwork]));
                const automaticArtwork = updatePlaylistTracks({ ...playlist, customArtwork: false, artwork: NO_ARTWORK },
                  playlist.trackIds, (id) => byId.get(id)).artwork;
                ui.openModal({ kind: 'editPlaylist', playlist, automaticArtwork });
              }}>编辑歌单信息</button>}
              <button
                type="button"
                className="pl-circle-btn"
                disabled={tracks.length === 0 || downloading}
                onClick={() => void handleDownloadAll()}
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
                className="pl-circle-btn"
                aria-haspopup="menu"
                onClick={(e) => ui.openPlaylistContextMenu(e, playlist)}
                title="更多歌单操作"
                aria-label="更多歌单操作"
              >
                <MoreIcon size={15} />
              </button>
            </div>
          </div>
        </div>
      </div>

      <TrackGenreFilter genres={genres} selection={genre} onSelect={(next) => setGenreFilter({ id: nav.playlistId, genre: next })} />
      <TrackList
        key={`${playlist.id}:${genre}`}
        tracks={visibleTracks}
        showSourceTag
        canReorder={Boolean(playlist.custom && !genre && tracks.length === playlist.trackIds.length)}
        contextPlaylistId={playlist.systemFavorites || playlist.custom ? playlist.id : undefined}
        emptyText={
          playlist.systemFavorites
            ? '暂无喜爱的歌曲，点击任意曲目的红心即可收藏'
            : '该歌单暂无曲目，可在曲目菜单中选择「添加到歌单」'
        }
      />
      {current.detail.nextCursor && (
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8, padding: '16px 0 28px' }}>
          {moreError && <span role="alert" style={{ color: 'var(--accent-text)', fontSize: 12 }}>{moreError}</span>}
          <button type="button" className="btn" onClick={() => void handleLoadMore()} disabled={loadingMore}>
            {loadingMore ? '正在加载歌曲…' : moreError ? '重试加载更多歌曲' : `加载更多歌曲（${tracks.length} / ${totalTracks || '…'}）`}
          </button>
        </div>
      )}
    </>
  );
};
