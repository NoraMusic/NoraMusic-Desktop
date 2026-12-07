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
            className="btn primary"
            onClick={() => ui.openModal({ kind: 'createPlaylist' })}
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
          onClick={() => ui.openModal({ kind: 'createPlaylist' })}
        >
          <div className="cover-action-card">
            <PlusIcon size={20} />
            <span>新建自建歌单</span>
          </div>
        </button>
      </div>
    </>
  );
};
