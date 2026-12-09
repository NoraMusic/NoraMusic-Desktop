import React, { useMemo, useState } from 'react';
import { useLibrarySnapshot } from '../client';
import { useUI } from '../state/UIContext';
import { PlaylistCard } from '../components/PlaylistCard';
import { CloseIcon, PlusIcon } from '../components/Icons';

type PlaylistScopeTab = 'all' | 'custom';

export const MyPlaylistsPage: React.FC = () => {
  const library = useLibrarySnapshot();
  const ui = useUI();
  const [tab, setTab] = useState<PlaylistScopeTab>('all');
  const [query, setQuery] = useState('');

  const allLists = useMemo(
    () => library.playlists.filter((p) => p.systemFavorites || p.custom),
    [library.playlists]
  );

  const customCount = useMemo(
    () => allLists.filter((p) => p.custom && !p.systemFavorites).length,
    [allLists]
  );

  const totalTracks = useMemo(
    () => allLists.reduce((sum, p) => sum + (p.trackCount ?? 0), 0),
    [allLists]
  );

  const visibleLists = useMemo(() => {
    const q = query.trim().toLowerCase();
    return allLists.filter((p) => {
      if (tab === 'custom' && p.systemFavorites) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        (p.description || '').toLowerCase().includes(q)
      );
    });
  }, [allLists, query, tab]);

  return (
    <div className="my-playlists-page">
      <div className="mpl-toolbar">
        <div className="mpl-tabs" role="tablist" aria-label="歌单筛选">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'all'}
            className={`mpl-tab ${tab === 'all' ? 'active' : ''}`}
            onClick={() => setTab('all')}
          >
            <span>全部歌单</span>
            <span className="mpl-tab-count mono">{allLists.length}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'custom'}
            className={`mpl-tab ${tab === 'custom' ? 'active' : ''}`}
            onClick={() => setTab('custom')}
          >
            <span>自建歌单</span>
            <span className="mpl-tab-count mono">{customCount}</span>
          </button>
          <span className="mpl-total-hint">共 {totalTracks} 首曲目</span>
        </div>

        <div className="mpl-actions">
          <div className="recent-search-box">
            <svg
              className="recent-search-ic"
              width="13"
              height="13"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <circle cx="11" cy="11" r="7" />
              <path d="M20 20l-3.5-3.5" />
            </svg>
            <input
              type="text"
              className="recent-search-input mpl-search-input"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="筛选歌单..."
              aria-label="筛选歌单"
            />
            {query && (
              <button
                type="button"
                className="recent-search-clear"
                onClick={() => setQuery('')}
                aria-label="清空筛选"
              >
                <CloseIcon size={11} />
              </button>
            )}
          </div>

          <button
            type="button"
            className="mpl-btn-secondary"
            onClick={() => ui.openModal({ kind: 'createPlaylist', initialTab: 'import' })}
          >
            <svg
              width="13"
              height="13"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
              <polyline points="7 10 12 15 17 10" />
              <line x1="12" y1="15" x2="12" y2="3" />
            </svg>
            <span>导入外部歌单</span>
          </button>

          <button
            type="button"
            className="mpl-btn-primary"
            onClick={() => ui.openModal({ kind: 'createPlaylist', initialTab: 'create' })}
          >
            <PlusIcon size={13} />
            <span>新建歌单</span>
          </button>
        </div>
      </div>

      {visibleLists.length === 0 ? (
        <div className="mpl-empty">
          <p>{query ? `未找到与「${query}」匹配的歌单` : '还没有自建歌单'}</p>
          <div className="mpl-empty-actions">
            {query ? (
              <button type="button" className="btn" onClick={() => setQuery('')}>
                清除筛选
              </button>
            ) : (
              <>
                <button
                  type="button"
                  className="btn"
                  onClick={() => ui.openModal({ kind: 'createPlaylist', initialTab: 'import' })}
                >
                  导入外部歌单
                </button>
                <button
                  type="button"
                  className="btn primary"
                  onClick={() => ui.openModal({ kind: 'createPlaylist', initialTab: 'create' })}
                >
                  新建歌单
                </button>
              </>
            )}
          </div>
        </div>
      ) : (
        <div className="cover-grid mpl-grid">
          {visibleLists.map((pl) => (
            <PlaylistCard key={pl.id} playlist={pl} />
          ))}
        </div>
      )}
    </div>
  );
};
