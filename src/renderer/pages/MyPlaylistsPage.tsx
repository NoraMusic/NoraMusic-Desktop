import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useDesktopClient, useLibrarySnapshot } from '../client';
import { useUI } from '../state/UIContext';
import { PlaylistCard } from '../components/PlaylistCard';
import { CloseIcon, PlusIcon } from '../components/Icons';

type PlaylistScopeTab = 'all' | 'custom';

interface DragGhostState {
  id: string;
  name: string;
  artworkUrl: string;
  x: number;
  y: number;
}

function reorderIdList(ids: readonly string[], fromId: string, toId: string): string[] {
  if (fromId === toId) return [...ids];
  const fromIdx = ids.indexOf(fromId);
  const toIdx = ids.indexOf(toId);
  if (fromIdx < 0 || toIdx < 0) return [...ids];
  const next = [...ids];
  const [moved] = next.splice(fromIdx, 1);
  next.splice(toIdx, 0, moved);
  return next;
}

export const MyPlaylistsPage: React.FC = () => {
  const client = useDesktopClient();
  const library = useLibrarySnapshot();
  const ui = useUI();
  const [tab, setTab] = useState<PlaylistScopeTab>('all');
  const [query, setQuery] = useState('');
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragGhost, setDragGhost] = useState<DragGhostState | null>(null);
  const [previewOrder, setPreviewOrder] = useState<string[] | null>(null);
  const previewRef = useRef<string[] | null>(null);
  const suppressClickRef = useRef(false);
  const activeCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => () => activeCleanupRef.current?.(), []);

  const favList = useMemo(
    () => library.playlists.find((p) => p.systemFavorites) ?? null,
    [library.playlists]
  );

  const customLists = useMemo(
    () => library.playlists.filter((p) => p.custom && !p.systemFavorites),
    [library.playlists]
  );

  const baseCustomIds = useMemo(() => customLists.map((p) => p.id), [customLists]);

  const orderedCustomLists = useMemo(() => {
    if (!previewOrder) return customLists;
    const byId = new Map(customLists.map((p) => [p.id, p]));
    const mapped = previewOrder
      .map((id) => byId.get(id))
      .filter((p): p is (typeof customLists)[number] => Boolean(p));
    for (const item of customLists) {
      if (!previewOrder.includes(item.id)) mapped.push(item);
    }
    return mapped;
  }, [customLists, previewOrder]);

  const allLists = useMemo(
    () => (favList ? [favList, ...orderedCustomLists] : orderedCustomLists),
    [favList, orderedCustomLists]
  );

  const customCount = customLists.length;
  const canReorder = !query.trim() && customCount > 1;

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

  const startCardPointerDrag = (
    e: React.PointerEvent<HTMLDivElement>,
    pl: (typeof customLists)[number]
  ) => {
    if (!canReorder || e.button !== 0) return;
    if ((e.target as HTMLElement).closest('button')) return;

    const startX = e.clientX;
    const startY = e.clientY;
    const initialIds = [...baseCustomIds];
    let started = false;
    let currentIds = initialIds;

    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      activeCleanupRef.current = null;
    };

    const finish = (commit: boolean) => {
      cleanup();
      if (!started) return;
      suppressClickRef.current = true;
      window.setTimeout(() => {
        suppressClickRef.current = false;
      }, 80);
      setDraggingId(null);
      setDragGhost(null);
      setPreviewOrder(null);
      previewRef.current = null;
      if (!commit) return;
      const changed = currentIds.some((id, idx) => id !== initialIds[idx]);
      if (!changed) return;
      void client.library.reorderPlaylists({ playlistIds: currentIds }).then((res) => {
        if (!res.ok) ui.showToast(res.error.message || '调整歌单顺序失败');
      });
    };

    const onMove = (moveEvent: PointerEvent) => {
      const dx = moveEvent.clientX - startX;
      const dy = moveEvent.clientY - startY;
      if (!started) {
        if (Math.hypot(dx, dy) < 6) return;
        started = true;
        previewRef.current = initialIds;
        setDraggingId(pl.id);
        setPreviewOrder(initialIds);
      }
      setDragGhost({
        id: pl.id,
        name: pl.name,
        artworkUrl: pl.artwork.url,
        x: moveEvent.clientX,
        y: moveEvent.clientY,
      });

      const el = document
        .elementFromPoint(moveEvent.clientX, moveEvent.clientY)
        ?.closest<HTMLElement>('.mpl-grid [data-reorder-playlist-id]');
      const targetId = el?.dataset.reorderPlaylistId;
      if (targetId && targetId !== pl.id) {
        const nextIds = reorderIdList(currentIds, pl.id, targetId);
        if (nextIds.some((id, idx) => id !== currentIds[idx])) {
          currentIds = nextIds;
          previewRef.current = nextIds;
          setPreviewOrder(nextIds);
        }
      }
    };

    const onUp = () => finish(true);
    const onCancel = () => finish(false);

    activeCleanupRef.current?.();
    activeCleanupRef.current = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
  };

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
          <span className="mpl-total-hint">
            共 {totalTracks} 首曲目
            {canReorder && <span className="mpl-reorder-hint"> · 拖动可调整顺序</span>}
          </span>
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
        <div className={`cover-grid mpl-grid ${draggingId ? 'is-reordering' : ''}`}>
          {visibleLists.map((pl) => {
            const reorderable = canReorder && !pl.systemFavorites;
            return (
              <PlaylistCard
                key={pl.id}
                playlist={pl}
                reorderable={reorderable}
                isDragging={draggingId === pl.id}
                onPointerDown={reorderable ? (e) => startCardPointerDrag(e, pl) : undefined}
                shouldSuppressClick={() => suppressClickRef.current}
              />
            );
          })}
        </div>
      )}

      {dragGhost && (
        <div
          className="mpl-drag-ghost"
          aria-hidden="true"
          style={{ transform: `translate3d(${dragGhost.x - 42}px, ${dragGhost.y - 42}px, 0)` }}
        >
          <img className="mpl-drag-ghost-art" src={dragGhost.artworkUrl} alt="" />
          <span className="mpl-drag-ghost-name ellipsis">{dragGhost.name}</span>
        </div>
      )}
    </div>
  );
};
