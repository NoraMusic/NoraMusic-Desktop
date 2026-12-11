import { pageRequest } from '../client/pagePreload';
import React, { useEffect, useRef, useState } from 'react';
import type { PlaylistDetail } from '../../shared';
import { NO_ARTWORK, updatePlaylistTracks } from '../../shared/playlistArtwork';
import { useDesktopClient, useLibrarySnapshot } from '../client';
import { useNavigation } from '../state/NavigationContext';
import { useUI } from '../state/UIContext';
import { PlaylistStreamView } from '../components/PlaylistStreamView';

export const PlaylistDetailPage: React.FC = () => {
  const client = useDesktopClient();
  const library = useLibrarySnapshot();
  const nav = useNavigation();
  const ui = useUI();

  const [loaded, setLoaded] = useState<{ id: string; detail?: PlaylistDetail; error?: string }>();
  const [retry, setRetry] = useState(0);
  const [moreStatus, setMoreStatus] = useState<{ id: string; loading: boolean; error?: string }>();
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

  return (
    <PlaylistStreamView
      key={playlist.id}
      playlist={playlist}
      tracks={tracks}
      contextPlaylistId={playlist.custom && !playlist.systemFavorites ? playlist.id : undefined}
      totalTracks={playlist.trackCount || tracks.length}
      onEdit={
        playlist.custom
          ? () => {
              const byId = new Map(tracks.map((track) => [track.id, track.artwork]));
              const automaticArtwork = updatePlaylistTracks(
                { ...playlist, customArtwork: false, artwork: NO_ARTWORK },
                playlist.trackIds,
                (id) => byId.get(id)
              ).artwork;
              ui.openModal({ kind: 'editPlaylist', playlist, automaticArtwork });
            }
          : undefined
      }
      onLoadMore={current.detail.nextCursor ? () => void handleLoadMore() : undefined}
      loadingMore={loadingMore}
      moreError={moreError}
    />
  );
};
