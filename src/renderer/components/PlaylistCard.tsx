import React from 'react';
import type { PlaylistSummary } from '../../shared';
import { useDesktopClient } from '../client';
import { useNavigation } from '../state/NavigationContext';
import { useUI } from '../state/UIContext';
import { PlayIcon } from './Icons';

export interface PlaylistCardProps {
  playlist: PlaylistSummary;
}

export const PlaylistCard: React.FC<PlaylistCardProps> = ({ playlist }) => {
  const client = useDesktopClient();
  const nav = useNavigation();
  const ui = useUI();

  const handlePlay = async (e: React.MouseEvent) => {
    e.stopPropagation();
    const res = await client.player.playPlaylist({ playlistId: playlist.id, shuffle: false });
    if (!res.ok) {
      ui.showToast(res.error.message);
      if (res.error.action === 'chooseSource') nav.openSettingsTab('sources');
    }
  };

  return (
    <div
      className="cover-card"
      role="button"
      tabIndex={0}
      onClick={() => nav.openPlaylist(playlist.id)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          nav.openPlaylist(playlist.id);
        }
      }}
    >
      <div className="sq-art">
        {playlist.systemFavorites ? (
          <div className="fav-artwork">
            <svg width="46" height="46" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z" />
            </svg>
          </div>
        ) : (
          <img className="img-fill" src={playlist.artwork.url} alt={playlist.name} loading="lazy" />
        )}
        <button
          type="button"
          className="sq-play"
          onClick={handlePlay}
          title={`播放「${playlist.name}」`}
          aria-label={`播放「${playlist.name}」`}
        >
          <PlayIcon size={13} />
        </button>
      </div>
      <div className="cover-info">
        <div className="c-name">{playlist.name}</div>
        <div className="c-sub">{playlist.subtitle}</div>
      </div>
    </div>
  );
};
