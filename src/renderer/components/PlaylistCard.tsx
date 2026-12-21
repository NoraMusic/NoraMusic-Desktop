import React from 'react';
import type { PlaylistSummary } from '../../shared';
import { sizedArtworkUrl } from '../../shared/playlistArtwork';
import { useDesktopClient } from '../client';
import { useNavigation } from '../state/NavigationContext';
import { useUI } from '../state/UIContext';
import { PlayIcon } from './Icons';
import { getImportedPlaylistMeta } from './playlistSourceMeta';

export interface PlaylistCardProps {
  playlist: PlaylistSummary;
  reorderable?: boolean;
  isDragging?: boolean;
  onPointerDown?: (e: React.PointerEvent<HTMLDivElement>) => void;
  shouldSuppressClick?: () => boolean;
}

export const PlaylistCard: React.FC<PlaylistCardProps> = ({
  playlist,
  reorderable = false,
  isDragging = false,
  onPointerDown,
  shouldSuppressClick,
}) => {
  const client = useDesktopClient();
  const nav = useNavigation();
  const ui = useUI();
  const importMeta = getImportedPlaylistMeta(playlist);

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
      className={`cover-card ${reorderable ? 'is-reorderable' : ''} ${isDragging ? 'is-dragging' : ''}`}
      role="button"
      tabIndex={0}
      data-playlist-id={playlist.id}
      data-reorder-playlist-id={reorderable ? playlist.id : undefined}
      onPointerDown={onPointerDown}
      onClick={(e) => {
        if (shouldSuppressClick?.()) {
          e.preventDefault();
          e.stopPropagation();
          return;
        }
        nav.openPlaylist(playlist.id);
      }}
      onContextMenu={(e) => {
        if (playlist.custom && !playlist.systemFavorites) {
          ui.openPlaylistContextMenu(e, playlist);
        }
      }}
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
            <span className="fav-artwork-rings" aria-hidden="true" />
            <span className="fav-artwork-emblem" aria-hidden="true">
              <svg width="34" height="34" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <defs>
                  <linearGradient id="nora-fav-heart-grad" x1="12" y1="3" x2="12" y2="21" gradientUnits="userSpaceOnUse">
                    <stop offset="0%" stopColor="#ffffff" />
                    <stop offset="100%" stopColor="#ffe4ea" />
                  </linearGradient>
                </defs>
                <path
                  d="M12 20.6c-.35 0-.7-.12-.98-.35-2.06-1.69-4.53-3.78-6.25-5.73C3.16 12.69 2.25 10.8 2.25 8.85 2.25 5.66 4.74 3.25 7.82 3.25c1.73 0 3.25.79 4.18 2.06.93-1.27 2.45-2.06 4.18-2.06 3.08 0 5.57 2.41 5.57 5.6 0 1.95-.91 3.84-2.52 5.67-1.72 1.95-4.19 4.04-6.25 5.73-.28.23-.63.35-.98.35Z"
                  fill="url(#nora-fav-heart-grad)"
                />
              </svg>
            </span>
          </div>
        ) : (
          <img
            className="img-fill"
            src={sizedArtworkUrl(playlist.artwork.url, 'card')}
            alt={playlist.name}
            loading="lazy"
            draggable={false}
          />
        )}
        {reorderable && (
          <span className="mpl-drag-badge" aria-hidden="true" title="按住拖动调整顺序">
            <svg width="11" height="11" viewBox="0 0 16 16" fill="currentColor">
              <circle cx="5.5" cy="3.5" r="1.3" />
              <circle cx="10.5" cy="3.5" r="1.3" />
              <circle cx="5.5" cy="8" r="1.3" />
              <circle cx="10.5" cy="8" r="1.3" />
              <circle cx="5.5" cy="12.5" r="1.3" />
              <circle cx="10.5" cy="12.5" r="1.3" />
            </svg>
          </span>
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
        <div className="c-sub">
          {importMeta ? (
            <>
              <span className="c-sub-tag">{importMeta.shortLabel}</span>
              <span className="c-sub-sep" aria-hidden="true">·</span>
              <span className="ellipsis">{playlist.subtitle}</span>
            </>
          ) : (
            playlist.subtitle
          )}
        </div>
      </div>
    </div>
  );
};
