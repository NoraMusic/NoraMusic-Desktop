import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { TrackKey, TrackSummary } from '../../shared';
import { sizedArtworkUrl } from '../../shared/playlistArtwork';
import { useDesktopClient, usePlayerSnapshot } from '../client';
import { useNavigation } from '../state/NavigationContext';
import { useUI } from '../state/UIContext';
import { ChevDownIcon, CloseIcon, formatDurationMs, HeartIcon, MoreIcon, PlayIcon } from './Icons';
import { requireResult } from './LibraryDialogs';

type SortMode = 'default' | 'title' | 'artist' | 'duration';

const SORT_LABELS: Record<Exclude<SortMode, 'default'>, string> = {
  title: '按歌名',
  artist: '按歌手',
  duration: '按时长',
};

export interface TrackStreamProps {
  tracks: TrackSummary[];
  contextPlaylistId?: string;
  localView?: 'downloaded' | 'cached';
  canReorder?: boolean;
  defaultSortLabel?: string;
  emptyText?: string;
  showSpecs?: boolean;
  favoritesClean?: boolean;
  allowViewSwitch?: boolean;
  toolbarLeading?: React.ReactNode;
  batchRemoveLabel?: string;
  onBatchRemove?: (keys: TrackKey[]) => void;
  onLoadMore?: () => void;
  loadingMore?: boolean;
  moreError?: string;
  totalTracks?: number;
}

const FALLBACK_COVER = '/assets/desktop/cover-1.jpg';

const HIRES_BADGES = new Set(['hi-res', 'hires', 'flac24bit']);
const LOSSLESS_BADGES = new Set(['flac', 'lossless', 'alac', 'wav']);

export type QualityTone = 'hires' | 'lossless' | 'plain';

export function describeQualityValue(rawValue?: string | null): { label: string; tone: QualityTone } | null {
  const raw = (rawValue || '').trim();
  if (!raw) return null;
  const key = raw.toLowerCase();
  if (HIRES_BADGES.has(key)) return { label: 'Hi-Res', tone: 'hires' };
  if (key === 'sq') return { label: 'SQ', tone: 'lossless' };
  if (LOSSLESS_BADGES.has(key)) return { label: 'Lossless', tone: 'lossless' };
  if (key === '320k') return { label: '320k HQ', tone: 'plain' };
  if (key === '128k') return { label: '128k', tone: 'plain' };
  return { label: /^[a-z]{2,5}$/.test(key) ? raw.toUpperCase() : raw, tone: 'plain' };
}

export function describeQuality(track: TrackSummary): { label: string; tone: QualityTone } | null {
  return describeQualityValue(track.qualityBadge);
}

export function isLosslessTrack(track: TrackSummary): boolean {
  const quality = describeQuality(track);
  return quality !== null && quality.tone !== 'plain';
}

export const TrackStream: React.FC<TrackStreamProps> = ({
  tracks,
  contextPlaylistId,
  localView,
  canReorder = false,
  defaultSortLabel = '默认顺序',
  emptyText,
  showSpecs = false,
  favoritesClean = false,
  allowViewSwitch = false,
  toolbarLeading,
  batchRemoveLabel,
  onBatchRemove,
  onLoadMore,
  loadingMore = false,
  moreError,
  totalTracks,
}) => {
  const client = useDesktopClient();
  const player = usePlayerSnapshot();
  const nav = useNavigation();
  const ui = useUI();

  const [query, setQuery] = useState('');
  const [sortMode, setSortMode] = useState<SortMode>('default');
  const [viewMode, setViewMode] = useState<'list' | 'grid'>('list');
  const [selecting, setSelecting] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [working, setWorking] = useState(false);
  const [headStuck, setHeadStuck] = useState(false);
  const anchor = useRef<string | null>(null);
  const reordering = useRef(false);
  const headSentinelRef = useRef<HTMLDivElement | null>(null);

  const hasQualityMetadata = useMemo(
    () => tracks.some((track) => Boolean(describeQuality(track)) || (showSpecs && Boolean(track.srLabel))),
    [tracks, showSpecs]
  );
  const showQualityCol = !favoritesClean && hasQualityMetadata;

  useEffect(() => {
    const viewport = document.getElementById('viewport');
    if (!viewport) return;
    const updateStuck = () => {
      const sentinel = headSentinelRef.current;
      if (!sentinel) {
        setHeadStuck(false);
        return;
      }
      const vpRect = viewport.getBoundingClientRect();
      const tbHeight = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--tb-h')) || 56;
      setHeadStuck(sentinel.getBoundingClientRect().top <= vpRect.top + tbHeight + 1);
    };
    updateStuck();
    viewport.addEventListener('scroll', updateStuck, { passive: true });
    window.addEventListener('resize', updateStuck, { passive: true });
    return () => {
      viewport.removeEventListener('scroll', updateStuck);
      window.removeEventListener('resize', updateStuck);
    };
  }, [tracks.length, viewMode, selecting]);

  const sortItems = [
    { value: 'default', label: defaultSortLabel },
    { value: 'title', label: '按歌名 A–Z' },
    { value: 'artist', label: '按歌手 A–Z' },
    { value: 'duration', label: '按时长从短到长' },
  ];
  const sortLabel = sortMode === 'default' ? defaultSortLabel : SORT_LABELS[sortMode];

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    let list = tracks;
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
  }, [query, sortMode, tracks]);

  const trackById = useMemo(() => new Map(visible.map((track) => [track.id, track])), [visible]);
  const selection = new Set(selectedIds.filter((id) => trackById.has(id)));
  const selectedKeys = [...selection].map((id) => trackById.get(id)!.key);
  const allSelected = visible.length > 0 && selection.size === visible.length;

  const filtered = Boolean(query.trim()) || sortMode !== 'default';
  const reorderEnabled = canReorder && !filtered && Boolean(contextPlaylistId);

  const clear = () => {
    setSelectedIds([]);
    setSelecting(false);
    anchor.current = null;
  };
  const selectAll = () => setSelectedIds(visible.map((track) => track.id));
  const invertSelection = () =>
    setSelectedIds(visible.filter((track) => !selection.has(track.id)).map((track) => track.id));

  useEffect(() => {
    if (!selecting) {
      setSelectedIds([]);
      anchor.current = null;
    }
  }, [selecting]);

  useEffect(() => {
    const ids = new Set(visible.map((track) => track.id));
    setSelectedIds((previous) => (previous.every((id) => ids.has(id)) ? previous : previous.filter((id) => ids.has(id))));
    if (anchor.current && !ids.has(anchor.current)) anchor.current = null;
  }, [visible]);

  useEffect(() => {
    if (!selecting || ui.modal || ui.contextMenu || ui.selectMenu || ui.fullPlay || ui.queueOpen || ui.splashVisible) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') clear();
    };
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, [selecting, ui.modal, ui.contextMenu, ui.selectMenu, ui.fullPlay, ui.queueOpen, ui.splashVisible]);

  const select = (index: number, range = false, keep = true) => {
    const id = visible[index].id;
    const from = range ? visible.findIndex((track) => track.id === anchor.current) : -1;
    setSelecting(true);
    if (from >= 0) {
      const ids = visible.slice(Math.min(from, index), Math.max(from, index) + 1).map((track) => track.id);
      setSelectedIds((previous) => (keep ? [...new Set([...previous, ...ids])] : ids));
    } else {
      setSelectedIds((previous) => (previous.includes(id) ? previous.filter((value) => value !== id) : [...previous, id]));
      anchor.current = id;
    }
  };

  const reorder = async (from: number, to: number) => {
    if (!reorderEnabled || !contextPlaylistId || reordering.current || from === to || to < 0 || to >= tracks.length) return;
    const trackIds = tracks.map((track) => track.id);
    trackIds.splice(to, 0, ...trackIds.splice(from, 1));
    reordering.current = true;
    try {
      const result = await client.library.reorderPlaylist({ playlistId: contextPlaylistId, trackIds });
      ui.showToast(result.ok ? `已移至第 ${to + 1} 首` : result.error.message);
    } finally {
      reordering.current = false;
    }
  };

  const moveFor = (index: number) => {
    if (!reorderEnabled || selecting) return undefined;
    return {
      up: index > 0 ? () => void reorder(index, index - 1) : undefined,
      down: index < visible.length - 1 ? () => void reorder(index, index + 1) : undefined,
    };
  };

  const relocate = async (track: TrackSummary) => {
    if (track.key.kind !== 'local') return;
    if (client.isElectron) {
      const res = await client.library.relocateLocalFile({ fileId: track.key.fileId });
      ui.showToast(res.ok ? `已重新定位「${track.title}」，原收藏与歌单引用已保留` : res.error.message);
      return;
    }
    ui.openModal({
      kind: 'relocateLocalFile',
      fileId: track.key.fileId,
      trackTitle: track.title,
      oldPath: track.localDisplayPath,
    });
  };

  const playFrom = async (index: number) => {
    const track = visible[index];
    if (!track) return;
    if (track.key.kind === 'local' && track.localFileMissing) {
      await relocate(track);
      return;
    }
    if (player.track?.id === track.id) {
      await client.player.togglePlay();
      return;
    }
    const res = await client.player.playTrackList({ keys: visible.map((item) => item.key), startIndex: index });
    if (!res.ok) {
      ui.showToast(res.error.message);
      if (res.error.action === 'chooseSource') nav.openSettingsTab('sources');
    }
  };

  const enqueueSelected = async () => {
    setWorking(true);
    try {
      requireResult(await client.queue.enqueueBatch({ keys: selectedKeys, commandId: crypto.randomUUID() }));
      ui.showToast(`已将 ${selectedKeys.length} 首加入下一首播放`);
    } catch (error) {
      ui.showToast(error instanceof Error ? error.message : '操作失败，请重试。');
    } finally {
      setWorking(false);
    }
  };

  const openMenu = (
    event: React.MouseEvent<HTMLElement> | React.KeyboardEvent<HTMLElement>,
    track: TrackSummary,
    index: number
  ) => {
    ui.openTrackContextMenu(event, track, contextPlaylistId, localView, moveFor(index));
  };

  const handleRowClick = (event: React.MouseEvent<HTMLElement>, index: number) => {
    if (selecting || event.metaKey || event.ctrlKey || event.shiftKey) {
      select(index, event.shiftKey, event.metaKey || event.ctrlKey);
      return;
    }
    void playFrom(index);
  };

  const toggleFavoriteRow = async (event: React.MouseEvent, track: TrackSummary) => {
    event.stopPropagation();
    const res = await client.library.setFavorite({ key: track.key, favorite: false });
    if (res.ok) ui.showToast(`已取消喜爱「${track.title}」`);
    else ui.showToast(res.error.message);
  };

  if (tracks.length === 0) {
    return emptyText ? (
      <div className="ps-empty-card">
        <div className="ps-empty-icon" aria-hidden="true">
          <PlayIcon size={22} />
        </div>
        <p>{emptyText}</p>
      </div>
    ) : null;
  }

  const effectiveView = selecting || !allowViewSwitch ? 'list' : viewMode;

  return (
    <>
      <div className={`ps-toolbar${toolbarLeading ? ' has-leading' : ''}${selecting ? ' is-selecting' : ''}`}>
        <div className="ps-toolbar-left">
          {selecting ? (
            <div className="ps-sel-links" role="group" aria-label="快捷选择">
              <button
                type="button"
                className="ps-sel-link"
                onClick={allSelected ? () => setSelectedIds([]) : selectAll}
              >
                {allSelected ? '取消全选' : '全选'}
              </button>
              <span className="ps-sel-sep" aria-hidden="true">·</span>
              <button type="button" className="ps-sel-link" onClick={invertSelection}>
                反选
              </button>
              <span className="ps-sel-hint">点击歌曲勾选，或按住 Shift 连选</span>
            </div>
          ) : (
            toolbarLeading
          )}
        </div>

        <div className="ps-toolbar-right">
          <div className="ps-search">
            <svg
              className="ps-search-ic"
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
              className="ps-search-input"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="筛选歌曲、歌手..."
              aria-label="筛选歌曲、歌手"
            />
            {query.length > 0 && (
              <button
                type="button"
                className="ps-search-clear"
                onClick={() => setQuery('')}
                aria-label="清空筛选"
              >
                <CloseIcon size={11} />
              </button>
            )}
          </div>

          {!selecting && (
            <button
              type="button"
              className={`ps-sort ${sortMode !== 'default' ? 'active' : ''}`}
              aria-label="排序方式"
              onClick={(event) => {
                event.stopPropagation();
                ui.openSelectMenu(event.currentTarget, sortItems, sortMode, (next) => setSortMode(next as SortMode));
              }}
            >
              <span>{sortLabel}</span>
              <ChevDownIcon size={11} />
            </button>
          )}

          {allowViewSwitch && !selecting && (
            <div className="fav-view-seg" role="group" aria-label="切换视图">
              <button
                type="button"
                className={viewMode === 'list' ? 'active' : ''}
                onClick={() => setViewMode('list')}
                title="列表视图"
                aria-label="列表视图"
                aria-pressed={viewMode === 'list'}
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                  <line x1="4" y1="7" x2="20" y2="7" />
                  <line x1="4" y1="12" x2="20" y2="12" />
                  <line x1="4" y1="17" x2="20" y2="17" />
                </svg>
              </button>
              <button
                type="button"
                className={viewMode === 'grid' ? 'active' : ''}
                onClick={() => setViewMode('grid')}
                title="封面墙视图"
                aria-label="封面墙视图"
                aria-pressed={viewMode === 'grid'}
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <rect x="3" y="3" width="7" height="7" rx="1.5" />
                  <rect x="14" y="3" width="7" height="7" rx="1.5" />
                  <rect x="3" y="14" width="7" height="7" rx="1.5" />
                  <rect x="14" y="14" width="7" height="7" rx="1.5" />
                </svg>
              </button>
            </div>
          )}

          <button
            type="button"
            className={`ps-multi ${selecting ? 'active' : ''}`}
            aria-pressed={selecting}
            onClick={() => (selecting ? clear() : setSelecting(true))}
          >
            {selecting ? '完成' : '多选'}
          </button>
        </div>
      </div>

      {selection.size > 0 && (
        <div className="batch-float-dock" role="group" aria-label="批量操作">
          <strong className="bf-status" role="status">
            <span className="bf-dot" aria-hidden="true" />
            <span>已选 {selection.size} 首</span>
          </strong>

          <span className="bf-sep" aria-hidden="true" />

          <div className="bf-actions">
            <button
              type="button"
              className="bf-btn"
              disabled={working}
              onClick={() => void enqueueSelected()}
            >
              <PlayIcon size={11} />
              <span>下一首播放</span>
            </button>
            <button
              type="button"
              className="bf-btn"
              onClick={() => ui.openModal({ kind: 'batchPlaylist', keys: selectedKeys })}
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" aria-hidden="true">
                <line x1="12" y1="5" x2="12" y2="19" />
                <line x1="5" y1="12" x2="19" y2="12" />
              </svg>
              <span>添加到歌单</span>
            </button>
            <button
              type="button"
              className="bf-btn"
              onClick={() => ui.openModal({ kind: 'batchDownload', keys: selectedKeys })}
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                <polyline points="7 10 12 15 17 10" />
                <line x1="12" y1="15" x2="12" y2="3" />
              </svg>
              <span>批量下载</span>
            </button>
          </div>

          {onBatchRemove && batchRemoveLabel && (
            <>
              <span className="bf-sep" aria-hidden="true" />
              <button
                type="button"
                className="bf-btn danger"
                onClick={() => {
                  onBatchRemove(selectedKeys);
                  clear();
                }}
              >
                {batchRemoveLabel}
              </button>
            </>
          )}

          <button
            type="button"
            className="bf-close"
            onClick={clear}
            title="取消选择 (Esc)"
            aria-label="取消选择"
          >
            <CloseIcon size={12} />
          </button>
        </div>
      )}

      {visible.length === 0 ? (
        <div className="recent-filter-empty">
          <span>没有找到匹配当前筛选条件的歌曲</span>
          <button
            type="button"
            className="btn"
            onClick={() => {
              setQuery('');
              setSortMode('default');
            }}
          >
            清除筛选
          </button>
        </div>
      ) : effectiveView === 'grid' ? (
        <div className="fav-cover-grid" role="list" aria-label="曲目封面墙">
          {visible.map((track, index) => {
            const isCurrent = player.track?.id === track.id;
            const artist = track.artistText || '未知歌手';
            return (
              <div
                key={track.id}
                role="listitem"
                tabIndex={0}
                className={`fav-grid-card${isCurrent ? ' is-current' : ''}`}
                onClick={() => void playFrom(index)}
                onContextMenu={(event) => openMenu(event, track, index)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    void playFrom(index);
                  }
                }}
              >
                <div className="fav-grid-art">
                  <img
                    className="img-fill"
                    src={sizedArtworkUrl(track.artwork.url || FALLBACK_COVER, 'card')}
                    alt=""
                    loading="lazy"
                    decoding="async"
                  />
                  <span className="fav-grid-play" aria-hidden="true">
                    <PlayIcon size={14} />
                  </span>
                </div>
                <div className="fav-grid-title ellipsis" title={track.title}>
                  {track.title}
                </div>
                <div className="fav-grid-artist ellipsis" title={artist}>
                  {artist}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <>
          <div ref={headSentinelRef} className="ts-head-sentinel" aria-hidden="true" />
          <div
            className={`ts-head${favoritesClean ? ' is-fav-clean' : ''}${!showQualityCol && !favoritesClean ? ' no-quality-col' : ''}${headStuck ? ' is-stuck' : ''}`}
            aria-hidden="true"
          >
            <span className="ts-col-idx">#</span>
            <span>歌曲</span>
            <span className="ts-col-album">专辑</span>
            {showQualityCol && <span className="ts-col-q">音质</span>}
            <span className="ts-col-dur">时长</span>
          </div>
          <ul className={`ts-list${favoritesClean ? ' is-fav-clean' : ''}${!showQualityCol && !favoritesClean ? ' no-quality-col' : ''}`} role="list" aria-label="曲目列表">
            {visible.map((track, index) => {
              const isCurrent = player.track?.id === track.id;
              const isPlaying = isCurrent && player.status === 'playing';
              const checked = selection.has(track.id);
              const artist = track.artistText || '未知歌手';
              const quality = isCurrent && player.quality
                ? describeQualityValue(player.quality)
                : describeQuality(track);
              const specTitle = [quality?.label || track.qualityBadge, track.srLabel].filter(Boolean).join(' · ');
              const album = track.album || '单曲';
              const duration = track.durationMs ? formatDurationMs(track.durationMs) : (favoritesClean ? '' : '—');
              const move = moveFor(index);
              return (
                <li
                  key={track.id}
                  role="listitem"
                  tabIndex={0}
                  className={`ts-row${favoritesClean ? ' is-fav-clean' : ''}${!showQualityCol && !favoritesClean ? ' no-quality-col' : ''}${isCurrent ? ' is-current' : ''}${checked ? ' is-selected' : ''}${selecting ? ' is-selecting' : ''}`}
                  onClick={(event) => handleRowClick(event, index)}
                  onContextMenu={(event) => openMenu(event, track, index)}
                  onKeyDown={(event) => {
                    if (move && event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
                      event.preventDefault();
                      (event.key === 'ArrowUp' ? move.up : move.down)?.();
                      return;
                    }
                    if (event.target !== event.currentTarget) return;
                    const modified = selecting || event.ctrlKey || event.metaKey || event.shiftKey;
                    if (event.key === 'Enter' || (event.key === ' ' && modified)) {
                      event.preventDefault();
                      if (modified) select(index, event.shiftKey, event.ctrlKey || event.metaKey);
                      else void playFrom(index);
                    } else if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
                      openMenu(event, track, index);
                    }
                  }}
                >
                  <span className="ts-row-idx" aria-hidden="true">
                    {selecting ? (
                      <span className={`ts-row-box${checked ? ' is-on' : ''}`}>
                        {checked && (
                          <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round">
                            <polyline points="20 6 9 17 4 12" />
                          </svg>
                        )}
                      </span>
                    ) : isCurrent ? (
                      <span className={`recent-eq-bars${isPlaying ? ' is-live' : ''} ts-row-eq`}>
                        <i />
                        <i />
                        <i />
                      </span>
                    ) : (
                      <>
                        <span className="ts-row-num mono">{index + 1}</span>
                        <span className="ts-row-play-ic">
                          <PlayIcon size={12} />
                        </span>
                      </>
                    )}
                  </span>

                  <div className="ts-row-song">
                    <button
                      type="button"
                      className="ts-row-art"
                      onClick={(event) => {
                        event.stopPropagation();
                        handleRowClick(event, index);
                      }}
                      aria-label={`播放「${track.title}」`}
                    >
                      <img
                        className="img-fill"
                        src={track.artwork.url || FALLBACK_COVER}
                        alt=""
                        loading="lazy"
                        decoding="async"
                      />
                      <span className="ts-row-overlay" aria-hidden="true">
                        <PlayIcon size={14} />
                      </span>
                    </button>

                    <button
                      type="button"
                      className="ts-row-main"
                      onClick={(event) => {
                        event.stopPropagation();
                        handleRowClick(event, index);
                      }}
                    >
                      <span className="ts-row-title ellipsis" title={track.title}>
                        {track.title}
                      </span>
                      <span className="ts-row-sub-inline">
                        <span className="ts-row-artist ellipsis" title={artist}>
                          {artist}
                        </span>
                        {favoritesClean && quality && (
                          <span className={`ts-q-tag is-${quality.tone} is-inline`} title={specTitle || quality.label}>
                            {quality.label}
                          </span>
                        )}
                      </span>
                    </button>

                    {track.localFileMissing && <span className="ts-row-missing">文件缺失 · 点击重定位</span>}
                  </div>

                  <span className="ts-row-album ellipsis" title={track.album || ''}>
                    {album}
                  </span>

                  {showQualityCol && (
                    <span className="ts-row-q">
                      {quality && (
                        <span className={`ts-q-tag is-${quality.tone}`} title={specTitle || quality.label}>
                          {quality.label}
                        </span>
                      )}
                      {showSpecs && track.srLabel && (
                        <span className="ts-row-spec ellipsis" title={track.srLabel}>
                          {track.srLabel}
                        </span>
                      )}
                    </span>
                  )}

                  <div className="ts-row-right">
                    {favoritesClean && (
                      <button
                        type="button"
                        className="ts-row-heart"
                        onClick={(event) => void toggleFavoriteRow(event, track)}
                        title="取消喜爱"
                        aria-label={`取消喜爱：${track.title}`}
                      >
                        <HeartIcon size={14} filled />
                      </button>
                    )}

                    <button
                      type="button"
                      className="ts-row-more"
                      onClick={(event) => {
                        event.stopPropagation();
                        openMenu(event, track, index);
                      }}
                      title="更多操作"
                      aria-label={`更多操作：${track.title}`}
                    >
                      <MoreIcon size={13} />
                    </button>

                    <span className="ts-row-dur mono">{duration}</span>
                  </div>
                </li>
              );
            })}
          </ul>
        </>
      )}

      {onLoadMore && (
        <div className="ps-more">
          {moreError && (
            <span className="ps-more-error" role="alert">
              {moreError}
            </span>
          )}
          <button type="button" className="btn" onClick={onLoadMore} disabled={loadingMore}>
            {loadingMore ? '正在加载歌曲…' : moreError ? '重试加载更多歌曲' : `加载更多歌曲（${tracks.length} / ${totalTracks || '…'}）`}
          </button>
        </div>
      )}
    </>
  );
};
