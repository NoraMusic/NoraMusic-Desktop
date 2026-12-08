import React from 'react';
import { useLibrarySnapshot } from '../client';
import { useUI } from '../state/UIContext';
import { PlaylistCard } from '../components/PlaylistCard';
import { PlusIcon } from '../components/Icons';

export const MyPlaylistsPage: React.FC = () => {
  const library = useLibrarySnapshot();
  const ui = useUI();

  const myLists = library.playlists.filter((p) => p.systemFavorites || p.custom);

  return (
    <>
      <div className="page-header">
        <h1 className="h1">所有歌单</h1>
        <div style={{ display: 'flex', gap: 8 }}>
          <button
            type="button"
            className="btn"
            onClick={() => ui.openModal({ kind: 'createPlaylist', initialTab: 'import' })}
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
              <polyline points="7 10 12 15 17 10" />
              <line x1="12" y1="15" x2="12" y2="3" />
            </svg>
            <span>导入歌单</span>
          </button>
          <button
            type="button"
            className="btn primary"
            onClick={() => ui.openModal({ kind: 'createPlaylist', initialTab: 'create' })}
          >
            <PlusIcon size={13} />
            <span>新建歌单</span>
          </button>
        </div>
      </div>

      <div className="cover-grid">
        {myLists.map((pl) => (
          <PlaylistCard key={pl.id} playlist={pl} />
        ))}
        <button
          type="button"
          className="cover-card"
          onClick={() => ui.openModal({ kind: 'createPlaylist', initialTab: 'import' })}
        >
          <div className="cover-action-card">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
              <polyline points="17 8 12 3 7 8" />
              <line x1="12" y1="3" x2="12" y2="15" />
            </svg>
            <span>导入外部歌单</span>
          </div>
        </button>
      </div>
    </>
  );
};
