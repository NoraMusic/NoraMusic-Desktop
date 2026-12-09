import { pageRequest } from '../client/pagePreload';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { PlaylistDetail } from '../../shared';
import { NO_ARTWORK, updatePlaylistTracks } from '../../shared/playlistArtwork';
import { useDesktopClient, useLibrarySnapshot } from '../client';
import { useNavigation } from '../state/NavigationContext';
import { useUI } from '../state/UIContext';
import { TrackList } from '../components/TrackList';
import { TrackGenreFilter, trackGenres } from '../components/TrackGenreFilter';
import { ChevDownIcon, CloseIcon, ModeIcon, MoreIcon, PlayIcon } from '../components/Icons';

type SortMode = 'default' | 'title' | 'artist' | 'duration';

const SORT_LABELS: Record<SortMode, string> = {
  default: '默认排序',
  title: '按歌名',
  artist: '按歌手',
  duration: '按时长',
};

const SORT_ITEMS: Array<{ value: SortMode; label: string }> = [
  { value: 'default', label: '默认排序' },
  { value: 'title', label: '按歌名 A–Z' },
  { value: 'artist', label: '按歌手 A–Z' },
  { value: 'duration', label: '按时长从短到长' },
];

export const PlaylistDetailPage: React.FC = () => {
  const client = useDesktopClient();
  const library = useLibrarySnapshot();
  const nav = useNavigation();
  const ui = useUI();

  const [loaded, setLoaded] = useState<{ id: string; detail?: PlaylistDetail; error?: string }>();
  const [retry, setRetry] = useState(0);
  const [genreFilter, setGenreFilter] = useState<{ id: string; genre: string }>();
  const [queryState, setQueryState] = useState<{ id: string; value: string }>({ id: '', value: '' });
  const [sortState, setSortState] = useState<{ id: string; mode: SortMode }>({ id: '', mode: 'default' });
  const [selectingState, setSelectingState] = useState<{ id: string; on: boolean }>({ id: '', on: false });
  const [moreStatus, setMoreStatus] = useState<{ id: string; loading: boolean; error?: string }>();
  const [downloading, setDownloading] = useState(false);
  const loadMoreInFlight = useRef(false);
  const activePlaylistId = useRef(nav.playlistId);
  activePlaylistId.current = nav.playlistId;
  const current = loaded?.id === nav.playlistId ? loaded : undefined;
  const localLibrary = nav.playlistId.startsWith('catalog:') ? undefined : library;
  const loadingMore = moreStatus?.id === nav.playlistId && moreStatus.loading;
  const moreError = moreStatus?.id === nav.playlistId ? moreStatus.error : undefined;

  const query = queryState.id === nav.playlistId ? queryState.value : '';
  const sortMode: SortMode = sortState.id === nav.playlistId ? sortState.mode : 'default';
  const selecting = selectingState.id === nav.playlistId && selectingState.on;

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

  const detail = current?.detail;
  const tracks = detail?.tracks ?? [];
  const genres = useMemo(() => trackGenres(tracks), [tracks]);
  const genre = genreFilter?.id === nav.playlistId && genres.includes(genreFilter.genre) ? genreFilter.genre : '';

  const visibleTracks = useMemo(() => {
    const q = query.trim().toLowerCase();
    let list = tracks;
    if (genre) {
      list = list.filter((track) => track.genres?.includes(genre));
    }
    if (q) {
      list = list.filter(
        (track) =>
          track.title.toLowerCase().includes(q) ||
          track.artistText.toLowerCase().includes(q) ||
          (track.album || '').toLowerCase().includes(q)
      );
    }
    if (sortMode !== 'default') {
      list = [...list].sort((a, b) => {
        if (sortMode === 'title') return a.title.localeCompare(b.title, 'zh-CN');
        if (sortMode === 'artist') return a.artistText.localeCompare(b.artistText, 'zh-CN');
        return (a.durationMs ?? Number.MAX_SAFE_INTEGER) - (b.durationMs ?? Number.MAX_SAFE_INTEGER);
      });
    }
    return list;
  }, [genre, query, sortMode, tracks]);

  if (current?.error) return (
    <div className="plug-empty" role="alert">
      <div>{current.error}</div>
      <button type="button" className="btn" onClick={() => { setLoaded(undefined); setRetry((n) => n + 1); }}>
        重试
      </button>
    </div>
  );
  if (!detail) return <div className="plug-empty" role="status">正在加载歌单…</div>;

  const { playlist } = detail;
  const totalTracks = playlist.trackCount || tracks.length;
  const isFiltered = Boolean(genre || query.trim() || sortMode !== 'default');
  const totalMin = Math.max(
    1,
    Math.round(tracks.reduce((sum, x) => sum + ((x.durationMs ?? 240_000) / 1000), 0) / 60)
  );
  const durLabel =
    totalMin >= 60 ? `${Math.floor(totalMin / 60)} 小时 ${totalMin % 60} 分钟` : `${totalMin} 分钟`;

  const handlePlay = async (shuffle: boolean) => {
    if (isFiltered && visibleTracks.length > 0) {
      const list = shuffle
        ? [...visibleTracks].sort(() => Math.random() - 0.5)
        : visibleTracks;
      if (shuffle) await client.player.setMode({ mode: 'shuffle' });
      const res = await client.player.playTrackList({
        keys: list.map((t) => t.key),
        startIndex: 0,
      });
      if (!res.ok) {
        ui.showToast(res.error.message);
        if (res.error.action === 'chooseSource') nav.openSettingsTab('sources');
      }
      return;
    }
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

  const resetFilters = () => {
    setGenreFilter(undefined);
    setQueryState({ id: nav.playlistId, value: '' });
    setSortState({ id: nav.playlistId, mode: 'default' });
  };

  return (
    <div className="pl-detail-page">
      <div className={`pl-banner pl-hero-card ${playlist.systemFavorites ? 'is-favorites' : ''}`}>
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
          <div className="pl-info-top">
            <div className="pl-eyebrow-row">
              <span className="pl-eyebrow-pill">
                {playlist.systemFavorites ? '系统收藏' : playlist.custom ? '自建歌单' : '精选歌单'}
              </span>
              {playlist.curator && <span className="pl-curator-tag">{playlist.curator}</span>}
            </div>
            <h1 className="h1 pl-hero-title">{playlist.name}</h1>
            {playlist.description && <div className="pl-desc">{playlist.description}</div>}
            <div className="pl-meta-line">
              <span>{totalTracks > tracks.length ? `已加载 ${tracks.length} / ${totalTracks} 首歌曲` : `${tracks.length} 首歌曲`}</span>
              <span>·</span>
              <span>{tracks.length > 0 ? durLabel : '0 分钟'}</span>
              <span>·</span>
              <span className="pb-lossless mono">Lossless</span>
              {isFiltered && (
                <>
                  <span>·</span>
                  <span className="pl-filtered-badge">当前筛选 {visibleTracks.length} 首</span>
                </>
              )}
            </div>
          </div>

          <div className="pl-actions-bar">
            <div className="pl-actions-l">
              <button
                type="button"
                className="btn primary lg"
                disabled={visibleTracks.length === 0}
                onClick={() => void handlePlay(false)}
              >
                <PlayIcon size={13} />
                <span>播放</span>
              </button>
              <button
                type="button"
                className="btn tinted lg"
                disabled={visibleTracks.length === 0}
                onClick={() => void handlePlay(true)}
              >
                <ModeIcon mode="shuffle" size={14} />
                <span>随机播放</span>
              </button>
            </div>
            <div className="pl-actions-r">
              {playlist.custom && (
                <button
                  type="button"
                  className="pl-circle-btn"
                  title="编辑歌单信息"
                  aria-label="编辑歌单信息"
                  onClick={() => {
                    const byId = new Map(tracks.map((track) => [track.id, track.artwork]));
                    const automaticArtwork = updatePlaylistTracks(
                      { ...playlist, customArtwork: false, artwork: NO_ARTWORK },
                      playlist.trackIds,
                      (id) => byId.get(id)
                    ).artwork;
                    ui.openModal({ kind: 'editPlaylist', playlist, automaticArtwork });
                  }}
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M12 20h9" />
                    <path d="M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4 12.5-12.5z" />
                  </svg>
                </button>
              )}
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

      {tracks.length > 0 && (
        <div className="pl-toolbar">
          <div className="pl-toolbar-left">
            <TrackGenreFilter
              genres={genres}
              selection={genre}
              onSelect={(next) => setGenreFilter({ id: nav.playlistId, genre: next })}
            />
          </div>

          <div className="pl-toolbar-right">
            <button
              type="button"
              className={`pl-sort-btn ${sortMode !== 'default' ? 'active' : ''}`}
              aria-label="排序方式"
              onClick={(e) => {
                e.stopPropagation();
                ui.openSelectMenu(
                  e.currentTarget,
                  SORT_ITEMS,
                  sortMode,
                  (next) => setSortState({ id: nav.playlistId, mode: next as SortMode })
                );
              }}
            >
              <span>{SORT_LABELS[sortMode]}</span>
              <ChevDownIcon size={11} />
            </button>

            <div className="recent-search-box">
              <input
                type="text"
                className="recent-search-input pl-search-input"
                value={query}
                onChange={(e) => setQueryState({ id: nav.playlistId, value: e.target.value })}
                placeholder="搜索歌单内歌曲…"
                aria-label="搜索歌单内歌曲"
              />
              {query && (
                <button
                  type="button"
                  className="recent-search-clear"
                  onClick={() => setQueryState({ id: nav.playlistId, value: '' })}
                  aria-label="清空搜索"
                >
                  <CloseIcon size={12} />
                </button>
              )}
            </div>

            <button
              type="button"
              className={`pl-sort-btn ${selecting ? 'active' : ''}`}
              aria-pressed={selecting}
              onClick={() => setSelectingState({ id: nav.playlistId, on: !selecting })}
            >
              多选
            </button>
          </div>
        </div>
      )}

      {tracks.length > 0 && visibleTracks.length === 0 ? (
        <div className="recent-filter-empty">
          <span>没有找到匹配当前筛选条件的歌曲</span>
          <button type="button" className="btn" onClick={resetFilters}>
            重置筛选
          </button>
        </div>
      ) : (
        <TrackList
          key={`${playlist.id}:${genre}:${sortMode}`}
          tracks={visibleTracks}
          showSourceTag
          selecting={selecting}
          onSelectingChange={(next) => setSelectingState({ id: nav.playlistId, on: next })}
          canReorder={Boolean(playlist.custom && !isFiltered && tracks.length === playlist.trackIds.length)}
          contextPlaylistId={playlist.systemFavorites || playlist.custom ? playlist.id : undefined}
          emptyText={
            playlist.systemFavorites
              ? '暂无喜爱的歌曲，点击任意曲目的红心即可收藏'
              : '该歌单暂无曲目，可在曲目菜单中选择「添加到歌单」'
          }
        />
      )}

      {detail.nextCursor && (
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8, padding: '16px 0 28px' }}>
          {moreError && <span role="alert" style={{ color: 'var(--accent-text)', fontSize: 12 }}>{moreError}</span>}
          <button type="button" className="btn" onClick={() => void handleLoadMore()} disabled={loadingMore}>
            {loadingMore ? '正在加载歌曲…' : moreError ? '重试加载更多歌曲' : `加载更多歌曲（${tracks.length} / ${totalTracks || '…'}）`}
          </button>
        </div>
      )}
    </div>
  );
};
