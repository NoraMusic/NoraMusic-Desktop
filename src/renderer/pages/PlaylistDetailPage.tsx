import React, { useEffect, useState } from 'react';
import type { PlaylistDetail } from '../../shared';
import { useDesktopClient, useLibrarySnapshot } from '../client';
import { useNavigation } from '../state/NavigationContext';
import { usePreferences } from '../state/PreferencesContext';
import { useUI } from '../state/UIContext';
import { TrackList } from '../components/TrackList';
import { ModeIcon, MoreIcon, PlayIcon } from '../components/Icons';

export const PlaylistDetailPage: React.FC = () => {
  const client = useDesktopClient();
  const library = useLibrarySnapshot();
  const nav = useNavigation();
  const ui = useUI();
  const { downloadPlaylistAll } = usePreferences();

  const [detail, setDetail] = useState<PlaylistDetail | null>(null);

  useEffect(() => {
    let alive = true;
    void client.library.getPlaylistDetail({ playlistId: nav.playlistId }).then((res) => {
      if (alive && res.ok) setDetail(res.data);
    });
    return () => {
      alive = false;
    };
  }, [client, nav.playlistId, library]);

  if (!detail) return null;

  const { playlist, tracks } = detail;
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
              <span>{tracks.length} 首歌曲</span>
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
              <button
                type="button"
                className="pl-circle-btn"
                disabled={tracks.length === 0}
                onClick={() => {
                  const added = downloadPlaylistAll(
                    tracks.map((t) => ({
                      id: t.id,
                      title: t.title,
                      artist: t.artistText,
                      cover: t.artwork?.url,
                    })),
                    'flac'
                  );
                  ui.showToast(
                    added > 0
                      ? `已将 ${added} 首曲目加入 FLAC 下载队列`
                      : '歌单内曲目已在下载队列或已下载完成'
                  );
                }}
                title="全部下载"
                aria-label="全部下载"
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
                onClick={(e) => ui.openPlaylistContextMenu(e, playlist.id)}
                title="更多歌单操作"
                aria-label="更多歌单操作"
              >
                <MoreIcon size={15} />
              </button>
            </div>
          </div>
        </div>
      </div>

      <TrackList
        tracks={tracks}
        showSourceTag
        contextPlaylistId={playlist.systemFavorites || playlist.custom ? playlist.id : undefined}
        emptyText={
          playlist.systemFavorites
            ? '暂无喜爱的歌曲，点击任意曲目的红心即可收藏'
            : '该歌单暂无曲目，可在曲目菜单中选择「添加到歌单」'
        }
      />
    </>
  );
};
