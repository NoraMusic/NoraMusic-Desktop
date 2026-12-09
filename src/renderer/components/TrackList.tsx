import React, { useEffect, useRef, useState } from 'react';
import type { TrackSummary } from '../../shared';
import { useDesktopClient, usePlayerSnapshot } from '../client';
import { useNavigation } from '../state/NavigationContext';
import { useUI } from '../state/UIContext';
import { formatDurationMs, MoreIcon } from './Icons';
import { requireResult } from './LibraryDialogs';

export interface TrackListProps {
  tracks: TrackSummary[];
  showPlayedTime?: boolean;
  showSourceTag?: boolean;
  contextPlaylistId?: string;
  localView?: 'downloaded' | 'cached';
  canReorder?: boolean;
  showAudioSpecs?: boolean;
  emptyText?: string;
  selecting?: boolean;
  onSelectingChange?: (next: boolean) => void;
}

export const TrackList: React.FC<TrackListProps> = ({
  tracks,
  showPlayedTime = false,
  showSourceTag = false,
  contextPlaylistId,
  localView,
  canReorder,
  showAudioSpecs,
  emptyText = '暂无曲目',
  selecting: selectingProp,
  onSelectingChange,
}) => {
  const client = useDesktopClient();
  const player = usePlayerSnapshot();
  const nav = useNavigation();
  const ui = useUI();
  const [internalSelecting, setInternalSelecting] = useState(false);
  const controlledSelect = onSelectingChange !== undefined;
  const selecting = controlledSelect ? Boolean(selectingProp) : internalSelecting;
  const setSelecting = (next: boolean) => {
    if (controlledSelect) onSelectingChange(next);
    else setInternalSelecting(next);
  };
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [dropSlot, setDropSlot] = useState<number>();
  const [working, setWorking] = useState(false);
  const anchor = useRef<string | null>(null);
  const dragging = useRef<number | undefined>(undefined);
  const reordering = useRef(false);
  const selectAllBox = useRef<HTMLInputElement>(null);
  const trackById = new Map(tracks.map((track) => [track.id, track]));
  const selection = new Set(selectedIds.filter((id) => trackById.has(id)));
  const selectedKeys = [...selection].map((id) => trackById.get(id)!.key);
  const allSelected = selection.size === tracks.length;
  const clear = () => { setSelectedIds([]); setSelecting(false); anchor.current = null; };
  const selectAll = () => setSelectedIds(tracks.map((track) => track.id));
  const invertSelection = () => setSelectedIds(tracks.filter((track) => !selection.has(track.id)).map((track) => track.id));

  useEffect(() => {
    if (!selecting) {
      setSelectedIds([]);
      anchor.current = null;
    }
  }, [selecting]);

  useEffect(() => {
    const ids = new Set(tracks.map((track) => track.id));
    setSelectedIds((previous) => previous.every((id) => ids.has(id)) ? previous : previous.filter((id) => ids.has(id)));
    if (anchor.current && !ids.has(anchor.current)) anchor.current = null;
  }, [tracks]);
  useEffect(() => {
    if (selectAllBox.current) selectAllBox.current.indeterminate = selection.size > 0 && !allSelected;
  }, [selection.size, allSelected, selecting]);
  useEffect(() => {
    if (!selecting || ui.modal || ui.contextMenu || ui.selectMenu || ui.fullPlay || ui.queueOpen || ui.splashVisible) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') clear();
    };
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, [selecting, ui.modal, ui.contextMenu, ui.selectMenu, ui.fullPlay, ui.queueOpen, ui.splashVisible]);

  const select = (index: number, range = false, keep = true) => {
    const id = tracks[index].id;
    const from = range ? tracks.findIndex((track) => track.id === anchor.current) : -1;
    setSelecting(true);
    if (from >= 0) {
      const ids = tracks.slice(Math.min(from, index), Math.max(from, index) + 1).map((track) => track.id);
      setSelectedIds((previous) => keep ? [...new Set([...previous, ...ids])] : ids);
    } else {
      setSelectedIds((previous) => previous.includes(id) ? previous.filter((value) => value !== id) : [...previous, id]);
      anchor.current = id;
    }
  };
  const reorder = async (from: number, to: number) => {
    if (!canReorder || !contextPlaylistId || reordering.current || from === to || to < 0 || to >= tracks.length) return;
    const trackIds = tracks.map(({ id }) => id);
    trackIds.splice(to, 0, ...trackIds.splice(from, 1));
    reordering.current = true;
    try {
      const result = await client.library.reorderPlaylist({ playlistId: contextPlaylistId, trackIds });
      ui.showToast(result.ok ? `已移至第 ${to + 1} 首` : result.error.message);
    } finally { reordering.current = false; }
  };
  const applyBatch = async (action: 'enqueue' | 'remove') => {
    setWorking(true);
    try {
      if (action === 'enqueue') {
        requireResult(await client.queue.enqueueBatch({ keys: selectedKeys, commandId: crypto.randomUUID() }));
        ui.showToast(`已将 ${selectedKeys.length} 首加入下一首播放`);
      } else if (contextPlaylistId) {
        const { changed } = requireResult(await client.library.removeTracksFromPlaylist({ playlistId: contextPlaylistId, keys: selectedKeys }));
        ui.showToast(`已从当前歌单移除 ${changed} 首`);
        clear();
      }
    } catch (error) {
      ui.showToast(error instanceof Error ? error.message : '操作失败，请重试。');
    } finally { setWorking(false); }
  };
  const removeFiles = () => {
    const downloaded = localView === 'downloaded';
    ui.openModal({
      kind: 'confirmLibraryAction',
      title: downloaded ? '删除所选下载' : '清除所选缓存',
      description: downloaded
        ? `将从磁盘删除这 ${selection.size} 首曲目的下载文件及其附带歌词。`
        : `将删除这 ${selection.size} 首曲目的缓存文件。以后播放时可重新缓存。`,
      label: downloaded ? '确认删除' : '确认清除',
      confirm: async () => {
        if (downloaded) {
          const { deleted } = requireResult(await client.storage.deleteDownloads(selectedKeys));
          return `已删除 ${deleted} 个下载文件`;
        }
        requireResult(await client.storage.clearCacheTracks(selectedKeys));
        return `已清除所选 ${selection.size} 首的缓存`;
      },
      onSuccess: clear,
    });
  };

  const handleRelocate = async (track: TrackSummary) => {
    if (track.key.kind !== 'local') return;
    if (client.isElectron) {
      const res = await client.library.relocateLocalFile({ fileId: track.key.fileId });
      if (res.ok) {
        ui.showToast(`已重新定位「${track.title}」，原收藏与歌单引用已保留`);
      } else if (res.error.code !== 'CANCELLED') {
        ui.showToast(res.error.message);
      }
      return;
    }
    ui.openModal({
      kind: 'relocateLocalFile',
      fileId: track.key.fileId,
      trackTitle: track.title,
      oldPath: track.localDisplayPath,
    });
  };

  const handlePlay = async (track: TrackSummary) => {
    if (track.key.kind === 'local' && track.localFileMissing) {
      await handleRelocate(track);
      return;
    }
    const res = await client.player.playTrack({ key: track.key });
    if (!res.ok) {
      ui.showToast(res.error.message);
      if (res.error.action === 'chooseSource') {
        nav.openSettingsTab('sources');
      } else if (res.error.action === 'pickLocalFile' && track.key.kind === 'local') {
        await handleRelocate(track);
      }
    }
  };

  if (tracks.length === 0) {
    return (
      <div style={{ padding: '48px 0', textAlign: 'center', color: 'var(--text-3)', fontSize: '13.5px' }}>
        {emptyText}
      </div>
    );
  }

  return (
    <section className="track-list-section">
      {!controlledSelect && (
        <div className="track-list-tools">
          <button className={`btn${selecting ? ' tinted' : ''}`} type="button" aria-pressed={selecting}
            onClick={() => selecting ? clear() : setSelecting(true)}>多选</button>
        </div>
      )}
      {selection.size > 0 && <div className="track-batch-bar" role="group" aria-label="批量操作">
        <div className="track-batch-meta">
          <strong role="status">已选 {selection.size} 首</strong>
          <button className="btn" type="button" onClick={selectAll} disabled={allSelected}>全选</button>
          <button className="btn" type="button" onClick={invertSelection}>反选</button>
          <button className="btn" type="button" onClick={clear}>取消</button>
        </div>
        <div className="track-batch-actions">
          <button className="btn tinted" type="button" disabled={working} onClick={() => void applyBatch('enqueue')}>下一首播放</button>
          <button className="btn" type="button" onClick={() => ui.openModal({ kind: 'batchPlaylist', keys: selectedKeys })}>添加到歌单</button>
          <button className="btn" type="button" onClick={() => ui.openModal({ kind: 'batchDownload', keys: selectedKeys })}>批量下载</button>
          {contextPlaylistId && <button className="danger-btn" type="button" disabled={working} onClick={() => void applyBatch('remove')}>从歌单移除</button>}
          {localView && <button className="danger-btn" type="button" onClick={removeFiles}>{localView === 'cached' ? '批量清除缓存' : '批量删除下载'}</button>}
        </div>
      </div>}
      <div className="t-head">
        <span className="track-row-leading">
          {selecting ? <input ref={selectAllBox} type="checkbox" aria-label="全选曲目" checked={allSelected}
            onChange={() => allSelected ? setSelectedIds([]) : selectAll()} /> : '#'}
        </span>
        <span>歌曲</span>
        <span>{showPlayedTime ? '播放时间' : showAudioSpecs ? '音频规格 / 路径' : '专辑'}</span>
        <span style={{ textAlign: 'right' }}>时长</span>
        <span />
      </div>
      <div className="track-list" role="list" aria-label="曲目列表">
      {tracks.map((t, idx) => {
        const isCurrent = player.track?.id === t.id;
        const checked = selection.has(t.id);
        const move = canReorder && !selecting ? {
          up: idx > 0 ? () => void reorder(idx, idx - 1) : undefined,
          down: idx < tracks.length - 1 ? () => void reorder(idx, idx + 1) : undefined,
        } : undefined;
        const openMenu = (event: React.MouseEvent<HTMLElement> | React.KeyboardEvent<HTMLElement>) =>
          ui.openTrackContextMenu(event, t, contextPlaylistId, localView, move);
        const getSlot = (event: React.DragEvent<HTMLDivElement>) => {
          const rect = event.currentTarget.getBoundingClientRect();
          return event.clientY > rect.top + rect.height / 2 ? idx + 1 : idx;
        };
        return (
          <div
            key={t.id}
            role="listitem"
            tabIndex={0}
            className={`t-row${isCurrent ? ' active' : ''}${checked ? ' batch-selected' : ''}`}
            data-drop={dropSlot === idx ? 'before' : dropSlot === tracks.length && idx === tracks.length - 1 ? 'after' : undefined}
            onClick={(event) => {
              if (selecting || event.metaKey || event.ctrlKey || event.shiftKey) {
                select(idx, event.shiftKey, event.metaKey || event.ctrlKey);
              } else void handlePlay(t);
            }}
            onKeyDown={(e) => {
              if (move && e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
                e.preventDefault();
                (e.key === 'ArrowUp' ? move.up : move.down)?.();
              } else if (e.target !== e.currentTarget) return;
              else if (e.key === 'Enter' || (e.key === ' ' && (selecting || e.ctrlKey || e.metaKey || e.shiftKey))) {
                e.preventDefault();
                if (selecting || e.ctrlKey || e.metaKey || e.shiftKey) select(idx, e.shiftKey, e.ctrlKey || e.metaKey);
                else void handlePlay(t);
              } else if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
                openMenu(e);
              }
            }}
            onContextMenu={openMenu}
            onDragOver={move && ((event) => {
              if (dragging.current === undefined) return;
              event.preventDefault();
              event.dataTransfer.dropEffect = 'move';
              setDropSlot(getSlot(event));
            })}
            onDrop={move && ((event) => {
              const from = dragging.current;
              if (from === undefined) return;
              event.preventDefault();
              event.stopPropagation();
              const slot = getSlot(event);
              dragging.current = undefined;
              setDropSlot(undefined);
              void reorder(from, slot > from ? slot - 1 : slot);
            })}
          >
            <span className="track-row-leading mono">
              {selecting ? <input type="checkbox" checked={checked} readOnly aria-label={`选择：${t.title}`} onClick={(event) => {
                event.stopPropagation();
                select(idx, event.shiftKey, true);
              }} /> : canReorder && tracks.length > 1 ? <button type="button" className="track-drag-handle ic-btn" draggable
                title={`${idx + 1} · 拖拽排序，或按 Alt+↑ / Alt+↓`}
                aria-label={`重排：${t.title}，Alt 加上或下箭头移动`}
                onClick={(event) => { event.stopPropagation(); openMenu(event); }}
                onDragStart={(event) => {
                  dragging.current = idx;
                  event.dataTransfer.effectAllowed = 'move';
                  event.dataTransfer.setData('text/plain', t.title);
                }}
                onDragEnd={() => { dragging.current = undefined; setDropSlot(undefined); }}>
                <svg width="14" height="14" viewBox="0 0 14 14" fill="currentColor" aria-hidden="true">
                  {[3, 7, 11].map((y) => <g key={y}><circle cx="5" cy={y} r="1.1" /><circle cx="9" cy={y} r="1.1" /></g>)}
                </svg>
              </button> : idx + 1}
            </span>

            <div style={{ display: 'flex', alignItems: 'center', gap: 11, minWidth: 0 }}>
              <div className="t-thumb">
                <img className="img-fill" src={t.artwork.url} alt="" loading="lazy" />
              </div>
              <div style={{ minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', minWidth: 0 }}>
                  <span
                    className="ellipsis"
                    style={{
                      fontSize: '13.5px',
                      fontWeight: 500,
                      color: isCurrent ? 'var(--accent-text)' : 'var(--text-1)',
                    }}
                  >
                    {t.title}
                  </span>
                  {showSourceTag && t.providerName && (
                    <span className="local-source-tag">{t.providerName}</span>
                  )}
                  {t.localFileMissing && (
                    <span className="local-missing-badge">文件缺失 · 点击重定位</span>
                  )}
                  {t.seekableHint === false && (
                    <span className="unseekable-tag" style={{ marginLeft: 6 }}>
                      不支持拖动
                    </span>
                  )}
                </div>
                <div className="ellipsis" style={{ fontSize: 12, color: 'var(--text-3)' }}>
                  {t.artistText}
                </div>
                {showAudioSpecs && t.localDisplayPath && <div className="track-narrow-spec ellipsis" title={t.localDisplayPath}>
                  {[t.srLabel, t.sizeLabel, t.localDisplayPath].filter(Boolean).join(' · ')}
                </div>}
              </div>
            </div>

            {showAudioSpecs ? <div className="track-spec">
              <span className="ellipsis">{[t.srLabel, t.qualityBadge, t.sizeLabel].filter(Boolean).join(' · ') || '—'}</span>
              <span className="ellipsis" title={t.localDisplayPath}>{t.localDisplayPath}</span>
            </div> : <span className="ellipsis" style={{ fontSize: '12.5px', color: 'var(--text-3)' }}>
              {showPlayedTime ? t.playedAtLabel || '最近' : t.album || t.localDisplayPath || '—'}
            </span>}

            <span className="mono" style={{ fontSize: 12, color: 'var(--text-3)', textAlign: 'right' }}>
              {formatDurationMs(t.durationMs)}
            </span>

            <button
              type="button"
              className="ic-btn row-more"
              style={{ width: 26, height: 26 }}
              onClick={openMenu}
              title="更多操作"
              aria-label={`更多操作：${t.title}`}
            >
              <MoreIcon size={14} />
            </button>
          </div>
        );
      })}
      </div>
    </section>
  );
};
