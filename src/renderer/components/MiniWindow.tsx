import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { MiniPlayerMode, MiniResizeEdge, PlayMode } from '../../shared';
import { activeLyricIndex } from '../../shared/lyrics';
import { sizedArtworkUrl } from '../../shared/playlistArtwork';
import {
  useDesktopClient,
  useDesktopSettings,
  useLibrarySnapshot,
  useLyricsTimeline,
  usePlaybackPosition,
  usePlayerSnapshot,
  useQueueSnapshot,
  useWindowState,
} from '../client';
import {
  ChevDownIcon,
  CloseIcon,
  ModeIcon,
  PauseIcon,
  PlayIcon,
  QueueIcon,
  VolumeIcon,
  qualityDisplayLabel,
} from './Icons';

export interface MiniWindowProps {
  standalone?: boolean;
}

type DrawerTab = 'lyrics' | 'queue';

const MODE_ORDER: PlayMode[] = ['sequential', 'shuffle', 'repeatOne'];
const MODE_LABEL: Record<PlayMode, string> = {
  sequential: '顺序播放',
  shuffle: '随机播放',
  repeatOne: '单曲循环',
};

/** Derive 3-state Apple Music morph mode from real-time container height. */
export function miniModeFromHeight(height: number): MiniPlayerMode {
  if (height >= 375) return 'expanded';
  if (height >= 195) return 'artwork';
  return 'compact';
}

/** Format milliseconds as M:SS without ever returning "--:--" for unknown durations. */
function formatMiniTime(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms < 0) return '';
  const totalSec = Math.floor(ms / 1000);
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

/* =========================================================================
   Unified SF-Symbol-inspired SVG Icons (strictly SVG, no Unicode mixing)
   ========================================================================= */

const BackwardFillIcon: React.FC<{ size?: number }> = ({ size = 21 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path d="M11.15 7.05c.63-.42 1.48.03 1.48.79v8.32c0 .76-.85 1.21-1.48.79l-6.25-4.16a.95.95 0 0 1 0-1.58l6.25-4.16Z" />
    <path d="M19.45 7.05c.63-.42 1.48.03 1.48.79v8.32c0 .76-.85 1.21-1.48.79l-6.25-4.16a.95.95 0 0 1 0-1.58l6.25-4.16Z" />
  </svg>
);

const ForwardFillIcon: React.FC<{ size?: number }> = ({ size = 21 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path d="M4.55 7.05c-.63-.42-1.48.03-1.48.79v8.32c0 .76.85 1.21 1.48.79l6.25-4.16a.95.95 0 0 0 0-1.58L4.55 7.05Z" />
    <path d="M12.85 7.05c-.63-.42-1.48.03-1.48.79v8.32c0 .76.85 1.21 1.48.79l6.25-4.16a.95.95 0 0 0 0-1.58l-6.25-4.16Z" />
  </svg>
);

const ShuffleIcon: React.FC<{ size?: number }> = ({ size = 14 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <polyline points="16 3 21 3 21 8" />
    <path d="M4 20L21 3" />
    <polyline points="21 16 21 21 16 21" />
    <path d="M15 15l6 6" />
    <path d="M4 4l5 5" />
  </svg>
);

const RepeatIcon: React.FC<{ size?: number; one?: boolean }> = ({ size = 14, one = false }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <polyline points="17 2 21 6 17 10" />
    <path d="M3 11V9a3.5 3.5 0 0 1 3.5-3.5H21" />
    <polyline points="7 22 3 18 7 14" />
    <path d="M21 13v2a3.5 3.5 0 0 1-3.5 3.5H3" />
    {one && <path d="M12 9.5v5" strokeWidth="2.1" />}
  </svg>
);

const LyricBubbleIcon: React.FC<{ size?: number }> = ({ size = 13.5 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.95"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M5.5 4.5h13A2.5 2.5 0 0 1 21 7v8.2a2.5 2.5 0 0 1-2.5 2.5H10l-4.2 3.1a.6.6 0 0 1-.96-.48V17.7A2.5 2.5 0 0 1 3 15.2V7a2.5 2.5 0 0 1 2.5-2.5Z" />
    <path d="M8.5 9.5h7" />
    <path d="M8.5 13h4.5" />
  </svg>
);

const LosslessWaveIcon: React.FC<{ size?: number }> = ({ size = 14.5 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.85"
    strokeLinecap="round"
    aria-hidden="true"
  >
    <path d="M3.5 10.5v3" />
    <path d="M7.5 7.5v9" />
    <path d="M12 4.5v15" />
    <path d="M16.5 7.5v9" />
    <path d="M20.5 10.5v3" />
  </svg>
);

const StarIcon: React.FC<{ size?: number; filled?: boolean }> = ({ size = 13, filled = false }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill={filled ? 'currentColor' : 'none'}
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M12 3.4l2.58 5.23 5.77.84-4.18 4.07.99 5.74L12 16.57l-5.16 2.71.99-5.74-4.18-4.07 5.77-.84L12 3.4Z" />
  </svg>
);

const PinIcon: React.FC<{ size?: number; pinned?: boolean }> = ({ size = 12, pinned = false }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill={pinned ? 'currentColor' : 'none'}
    stroke="currentColor"
    strokeWidth="1.95"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M15.5 4.5l4 4-2.2 2.2.8 4.1-3.1-3.1-4.8 4.8-1.4 3-1.3-1.3 3-1.4 4.8-4.8-3.1-3.1 4.1.8 2.2-2.2Z" />
  </svg>
);

const ReturnMainIcon: React.FC<{ size?: number }> = ({ size = 12 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.95"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <rect x="3.5" y="4.5" width="17" height="15" rx="2.5" />
    <polyline points="12.5 8.5 16.5 8.5 16.5 12.5" />
    <line x1="16.5" y1="8.5" x2="11" y2="14" />
  </svg>
);

const UpTopIcon: React.FC<{ size?: number }> = ({ size = 12 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M12 19V7" />
    <polyline points="6 12 12 6 18 12" />
    <line x1="5" y1="4" x2="19" y2="4" />
  </svg>
);

export const MiniWindow: React.FC<MiniWindowProps> = ({ standalone = false }) => {
  const client = useDesktopClient();
  const player = usePlayerSnapshot();
  const position = usePlaybackPosition();
  const library = useLibrarySnapshot();
  const queue = useQueueSnapshot();
  const lyrics = useLyricsTimeline();
  const winState = useWindowState();
  const settings = useDesktopSettings();

  const [requestedMode, setRequestedMode] = useState<MiniPlayerMode>('compact');
  const [observedMode, setObservedMode] = useState<MiniPlayerMode | null>(null);
  const [drawerTab, setDrawerTab] = useState<DrawerTab>('lyrics');
  const [volumeOpen, setVolumeOpen] = useState(false);
  const [showRemaining, setShowRemaining] = useState(true);
  const [isSeeking, setIsSeeking] = useState(false);
  const [volumeHud, setVolumeHud] = useState<number | null>(null);

  const rootRef = useRef<HTMLDivElement>(null);
  const lyricsListRef = useRef<HTMLDivElement>(null);
  const activeLyricRef = useRef<HTMLButtonElement | null>(null);
  const lastCollapsedModeRef = useRef<'compact' | 'artwork'>('compact');
  const volumeHudTimer = useRef<number | null>(null);
  const activeResizeEdgeRef = useRef<MiniResizeEdge | null>(null);
  const draggingWindowRef = useRef(false);

  const viewMode: MiniPlayerMode = observedMode ?? requestedMode;
  const isMac = settings.osStyle === 'macos';
  const isNativeWindows = winState.platform === 'windows';
  const isPinned = winState.miniAlwaysOnTop !== false;

  // Track last non-expanded mode so toggling lyrics/queue icon collapses cleanly
  useEffect(() => {
    if (viewMode === 'compact' || viewMode === 'artwork') {
      lastCollapsedModeRef.current = viewMode;
    }
  }, [viewMode]);

  // Only the list should scroll. scrollIntoView also moves the oversized artwork backdrop's container.
  const centerActiveLyric = useCallback((behavior: ScrollBehavior) => {
    const list = lyricsListRef.current;
    const line = activeLyricRef.current;
    if (!list || !line) return;
    const top = Math.max(0, line.offsetTop + (line.offsetHeight - list.clientHeight) / 2);
    if (typeof list.scrollTo === 'function') list.scrollTo({ top, behavior });
    else list.scrollTop = top;
  }, []);

  // Observe real-time container height for continuous 3-state morphing
  useEffect(() => {
    const el = rootRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      const h = entry?.contentRect?.height ?? el.getBoundingClientRect().height;
      if (h > 0) {
        setObservedMode(miniModeFromHeight(h));
        centerActiveLyric('instant');
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [centerActiveLyric, standalone, winState.miniMode]);

  // Sync standalone Electron window size only when programmatically requested
  const requestMode = useCallback(
    (nextMode: MiniPlayerMode) => {
      setVolumeOpen(false);
      setRequestedMode(nextMode);
      setObservedMode(null);
      if (standalone) {
        void client.app.setMiniExpanded?.(nextMode === 'expanded', nextMode);
      }
    },
    [client, standalone]
  );

  // Reset popovers when hiding mini overlay or window
  useEffect(() => {
    if (!standalone && !winState.miniMode && volumeOpen) {
      setVolumeOpen(false);
    }
  }, [standalone, volumeOpen, winState.miniMode]);

  useEffect(() => {
    if (!standalone) return;
    const onVisibility = () => {
      if (document.hidden) {
        setVolumeOpen(false);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [standalone]);

  // Close volume popover on outside click
  useEffect(() => {
    if (!volumeOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('.mini-vol-popover') || target?.closest('.mini-vol-trigger')) return;
      setVolumeOpen(false);
    };
    window.addEventListener('pointerdown', onPointerDown);
    return () => window.removeEventListener('pointerdown', onPointerDown);
  }, [volumeOpen]);

  // Escape dismisses the volume popover first, then returns to the main window.
  useEffect(() => {
    const active = standalone || winState.miniMode;
    if (!active) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (e.key === 'Escape' && !e.repeat && (volumeOpen || standalone)) {
        e.preventDefault();
        if (volumeOpen) setVolumeOpen(false);
        else void client.app.showMainWindow();
        return;
      }
      if (e.code !== 'Space' || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.tagName === 'BUTTON' ||
          target.isContentEditable)
      ) {
        return;
      }
      e.preventDefault();
      void client.player.togglePlay();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [client, standalone, volumeOpen, winState.miniMode]);

  useEffect(() => {
    return () => {
      if (volumeHudTimer.current !== null) {
        window.clearTimeout(volumeHudTimer.current);
      }
    };
  }, []);

  const lyricLines = lyrics.lines;
  const activeLyricIdx = activeLyricIndex(
    lyricLines,
    Math.max(0, position.positionMs - (lyrics.offsetMs || 0))
  );

  // Smoothly scroll active lyric line into view inside Expanded Lyrics drawer
  useEffect(() => {
    if (viewMode !== 'expanded' || drawerTab !== 'lyrics') return;
    centerActiveLyric('smooth');
  }, [activeLyricIdx, centerActiveLyric, drawerTab, lyrics.playId, viewMode]);

  const flashVolumeHud = useCallback((vol: number) => {
    setVolumeHud(vol);
    if (volumeHudTimer.current !== null) {
      window.clearTimeout(volumeHudTimer.current);
    }
    volumeHudTimer.current = window.setTimeout(() => {
      setVolumeHud(null);
      volumeHudTimer.current = null;
    }, 1100);
  }, []);

  if (!standalone && !winState.miniMode) return null;

  const track = player.track;
  const isPlaying = player.status === 'playing';
  const isFav = track ? library.favoriteTrackIds.includes(track.id) : false;

  // Bind duration robustly across position event, player snapshot, track metadata, and current queue item
  const durationMs =
    position.durationMs ?? player.durationMs ?? track?.durationMs ?? queue.current?.track.durationMs ?? null;
  const hasDuration = durationMs !== null && Number.isFinite(durationMs) && durationMs > 0;
  const seekable = position.seekable && hasDuration;
  const pct = hasDuration
    ? Math.max(0, Math.min(100, (position.positionMs / durationMs) * 100))
    : 0;

  const coverUrl = track?.artwork.url || '/assets/desktop/cover-1.jpg';
  const upcomingCount = queue.upcoming.length;
  const totalCount = (queue.current ? 1 : 0) + upcomingCount;

  const subtitle = track
    ? track.album
      ? `${track.artistText} — ${track.album}`
      : track.artistText || 'NoraMusic'
    : 'NoraMusic';

  const qualityLabel = qualityDisplayLabel(player.quality ?? track?.qualityBadge);

  const elapsedLabel = hasDuration || position.positionMs > 0 ? formatMiniTime(position.positionMs) : '';
  const rightTimeLabel = hasDuration
    ? showRemaining
      ? `-${formatMiniTime(Math.max(0, durationMs - position.positionMs))}`
      : formatMiniTime(durationMs)
    : '';

  const handleBackToMain = () => {
    setVolumeOpen(false);
    void client.app.showMainWindow();
  };

  const handleCloseMini = () => {
    setVolumeOpen(false);
    void client.app.toggleMiniMode(false);
  };

  const handleTogglePin = () => {
    void client.app.setMiniAlwaysOnTop?.(!isPinned);
  };

  const handleToggleLyricsPanel = () => {
    if (viewMode === 'expanded' && drawerTab === 'lyrics') {
      requestMode(lastCollapsedModeRef.current);
      return;
    }
    setDrawerTab('lyrics');
    requestMode('expanded');
  };

  const handleToggleQueuePanel = () => {
    if (viewMode === 'expanded' && drawerTab === 'queue') {
      requestMode(lastCollapsedModeRef.current);
      return;
    }
    setDrawerTab('queue');
    requestMode('expanded');
  };

  const handleCollapseFromArtwork = () => {
    requestMode(viewMode === 'expanded' ? 'artwork' : 'compact');
  };

  const handleToggleShuffle = () => {
    const nextMode: PlayMode = player.mode === 'shuffle' ? 'sequential' : 'shuffle';
    void client.player.setMode({ mode: nextMode });
  };

  const handleToggleRepeat = () => {
    const nextMode: PlayMode = player.mode === 'repeatOne' ? 'sequential' : 'repeatOne';
    void client.player.setMode({ mode: nextMode });
  };

  const cycleMode = () => {
    const idx = MODE_ORDER.indexOf(player.mode);
    const nextMode = MODE_ORDER[(idx + 1) % MODE_ORDER.length];
    void client.player.setMode({ mode: nextMode });
  };

  const handleToggleFavorite = () => {
    if (!track) return;
    void client.library.setFavorite({ key: track.key, favorite: !isFav });
  };

  const handleSeek = (nextPct: number) => {
    if (!player.playId || !hasDuration || !seekable) return;
    void client.player.seek({
      playId: player.playId,
      positionMs: Math.round((nextPct / 100) * durationMs),
    });
  };

  const handleWheelVolume = (e: React.WheelEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    if (target?.closest('.mini-expanded-drawer')) return;
    if (Math.abs(e.deltaY) < 1) return;
    e.preventDefault();
    const step = e.deltaY < 0 ? 5 : -5;
    const baseVol = player.muted ? 0 : player.volume;
    const nextVol = Math.max(0, Math.min(100, Math.round(baseVol + step)));
    void client.player.setVolume({ volume: nextVol });
    flashVolumeHud(nextVol);
  };

  const lyricsActive = viewMode === 'expanded' && drawerTab === 'lyrics';
  const queueActive = viewMode === 'expanded' && drawerTab === 'queue';

  const renderUtilityButtons = (glass: boolean) => (
    <div
      className={glass ? 'mini-glass-capsule' : 'mini-frameless-tools'}
      role="toolbar"
      aria-label="迷你播放器工具栏"
    >
      <button
        type="button"
        className={`mini-tool-btn ${lyricsActive ? 'on' : ''}`}
        onClick={handleToggleLyricsPanel}
        aria-label="歌词"
        aria-pressed={lyricsActive}
      >
        <LyricBubbleIcon size={13} />
      </button>
      <button
        type="button"
        className={`mini-tool-btn ${queueActive ? 'on' : ''}`}
        onClick={handleToggleQueuePanel}
        aria-label="待播队列"
        aria-pressed={queueActive}
      >
        <QueueIcon size={13} />
      </button>
      <button
        type="button"
        className={`mini-tool-btn mini-vol-trigger ${volumeOpen ? 'on' : ''}`}
        onClick={() => setVolumeOpen((prev) => !prev)}
        aria-label="音量控制"
        aria-pressed={volumeOpen}
      >
        <VolumeIcon volume={player.volume} muted={player.muted} size={13} />
      </button>
    </div>
  );

  const macTrafficLights = (
    <div className="mini-mac-lights" role="group" aria-label="窗口控制">
      <button
        type="button"
        className="mini-mac-dot close"
        onClick={handleCloseMini}
        aria-label="关闭迷你播放器"
      >
        <svg viewBox="0 0 12 12" width="6.5" height="6.5" aria-hidden="true">
          <path d="M3 3l6 6M9 3l-6 6" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
        </svg>
      </button>
      <button
        type="button"
        className="mini-mac-dot mode"
        onClick={() => requestMode(viewMode === 'compact' ? 'artwork' : 'compact')}
        aria-label={viewMode === 'compact' ? '展开大封面模式' : '切回紧凑模式'}
      >
        <svg viewBox="0 0 12 12" width="6.5" height="6.5" aria-hidden="true">
          <path d="M2.5 6h7" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
        </svg>
      </button>
      <button
        type="button"
        className="mini-mac-dot expand"
        onClick={handleBackToMain}
        aria-label="返回主窗口"
      >
        <svg viewBox="0 0 12 12" width="6.5" height="6.5" aria-hidden="true">
          <path
            d="M3.2 8.8L8.8 3.2M5.2 3.2h3.6v3.6M6.8 8.8H3.2V5.2"
            stroke="currentColor"
            strokeWidth="1.45"
            strokeLinecap="round"
            strokeLinejoin="round"
            fill="none"
          />
        </svg>
      </button>
    </div>
  );

  const renderWinControls = (glass: boolean) => (
    <div
      className={glass ? 'mini-win-controls glass' : 'mini-win-controls'}
      role="group"
      aria-label="窗口控制"
    >
      <button
        type="button"
        className={`mini-win-btn ${isPinned ? 'on' : ''}`}
        onClick={handleTogglePin}
        aria-label={isPinned ? '取消置顶' : '窗口置顶'}
        aria-pressed={isPinned}
      >
        <PinIcon size={12} pinned={isPinned} />
      </button>
      <button
        type="button"
        className="mini-win-btn"
        onClick={handleBackToMain}
        aria-label="返回主窗口"
      >
        <ReturnMainIcon size={12} />
      </button>
      <button
        type="button"
        className="mini-win-btn close"
        onClick={handleCloseMini}
        aria-label="关闭迷你播放器"
      >
        <CloseIcon size={12} />
      </button>
    </div>
  );

  const renderTopControls = (glass: boolean) =>
    isMac ? (
      <>
        {macTrafficLights}
        {renderUtilityButtons(glass)}
      </>
    ) : (
      <>
        {renderUtilityButtons(glass)}
        {renderWinControls(glass)}
      </>
    );

  const renderProgress = (withCenterBadge: boolean) => (
    <div className="mini-progress-section">
      <div
        className={`mini-prog-wrap ${isSeeking ? 'seeking' : ''}`}
        data-seeking={isSeeking ? 'true' : undefined}
      >
        <div className="mini-prog-track">
          <div className="mini-prog-fill" style={{ width: `${pct.toFixed(2)}%` }} />
        </div>
        <input
          type="range"
          min={0}
          max={100}
          step={0.25}
          disabled={!seekable}
          value={Number(pct.toFixed(2))}
          aria-label="迷你播放器进度"
          onPointerDown={() => setIsSeeking(true)}
          onPointerUp={() => setIsSeeking(false)}
          onBlur={() => setIsSeeking(false)}
          onChange={(e) => handleSeek(Number(e.target.value))}
        />
      </div>
      <div className="mini-time-row">
        <span className="mini-time-val">{elapsedLabel}</span>
        {withCenterBadge && track && (
          <span className="mini-art-quality">
            <LosslessWaveIcon size={12} />
            <span>{qualityLabel}</span>
          </span>
        )}
        {hasDuration ? (
          <button
            type="button"
            className="mini-time-val mini-time-toggle"
            onClick={() => setShowRemaining((prev) => !prev)}
            aria-label={showRemaining ? '切换显示总时长' : '切换显示剩余时长'}
          >
            {rightTimeLabel}
          </button>
        ) : (
          <span className="mini-time-val" />
        )}
      </div>
    </div>
  );

  const renderTransport = () => (
    <div className="mini-transport-bar">
      <button
        type="button"
        className={`mini-mode-btn ${player.mode === 'shuffle' ? 'on' : ''}`}
        onClick={handleToggleShuffle}
        aria-label="随机播放"
        aria-pressed={player.mode === 'shuffle'}
      >
        <ShuffleIcon size={14} />
      </button>

      <div className="mini-transport-center">
        <button
          type="button"
          className="mini-ctrl-btn"
          onClick={() => void client.player.previous()}
          aria-label="上一首"
        >
          <BackwardFillIcon size={21} />
        </button>
        <button
          type="button"
          className="mini-ctrl-btn mini-ctrl-play"
          onClick={() => void client.player.togglePlay()}
          aria-label={isPlaying ? '暂停' : '播放'}
        >
          {isPlaying ? <PauseIcon size={23} /> : <PlayIcon size={23} />}
        </button>
        <button
          type="button"
          className="mini-ctrl-btn"
          onClick={() => void client.player.next()}
          aria-label="下一首"
        >
          <ForwardFillIcon size={21} />
        </button>
      </div>

      <button
        type="button"
        className={`mini-mode-btn ${player.mode === 'repeatOne' ? 'on' : ''}`}
        onClick={handleToggleRepeat}
        aria-label="循环播放"
        aria-pressed={player.mode === 'repeatOne'}
      >
        <RepeatIcon size={14} one={player.mode === 'repeatOne'} />
      </button>
    </div>
  );

  const handleResizePointerDown = (edge: MiniResizeEdge) => (e: React.PointerEvent<HTMLDivElement>) => {
    if (!standalone || (typeof e.button === 'number' && e.button !== 0)) return;
    e.preventDefault();
    e.stopPropagation();
    activeResizeEdgeRef.current = edge;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    void client.app.resizeMiniWindow?.({ phase: 'start', edge });
  };

  const handleResizePointerMove = (edge: MiniResizeEdge) => (e: React.PointerEvent<HTMLDivElement>) => {
    if (!standalone || activeResizeEdgeRef.current !== edge) return;
    e.preventDefault();
    void client.app.resizeMiniWindow?.({ phase: 'move', edge });
  };

  const handleResizePointerEnd = (edge: MiniResizeEdge) => (e: React.PointerEvent<HTMLDivElement>) => {
    if (!standalone || activeResizeEdgeRef.current !== edge) return;
    e.preventDefault();
    activeResizeEdgeRef.current = null;
    if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    void client.app.resizeMiniWindow?.({ phase: 'end', edge });
  };

  const handleWindowDragDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!standalone || (typeof e.button === 'number' && e.button !== 0)) return;
    const target = e.target as HTMLElement | null;
    if (
      target?.closest(
        'button, input, a, .mini-art, .mini-prog-wrap, .mini-resize-handle, .mini-lyrics-panel, .mini-queue-panel, .mini-vol-popover'
      )
    ) {
      return;
    }
    draggingWindowRef.current = true;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    void client.app.dragMiniWindow?.({ phase: 'start' });
  };

  const handleWindowDragMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!standalone || !draggingWindowRef.current) return;
    e.preventDefault();
    void client.app.dragMiniWindow?.({ phase: 'move' });
  };

  const handleWindowDragEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!standalone || !draggingWindowRef.current) return;
    draggingWindowRef.current = false;
    if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    void client.app.dragMiniWindow?.({ phase: 'end' });
  };

  const controlsPinnedVisible = volumeOpen || isSeeking;

  const content = (
    <div
      ref={rootRef}
      id="mini-win"
      className={[
        'mini-window',
        `mini-mode-${viewMode}`,
        isMac ? 'mini-os-macos' : 'mini-os-windows',
        standalone ? 'mini-standalone' : 'mini-overlay',
        standalone && isNativeWindows ? 'mini-native-win' : '',
        controlsPinnedVisible ? 'controls-visible' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      data-mode={viewMode}
      data-os-style={isMac ? 'macos' : 'windows'}
      role="region"
      aria-label="迷你播放器"
      onWheel={handleWheelVolume}
      onPointerDown={handleWindowDragDown}
      onPointerMove={handleWindowDragMove}
      onPointerUp={handleWindowDragEnd}
      onPointerCancel={handleWindowDragEnd}
    >
      {/* 8-direction interactive resize handles (4 edges + 4 corners) for rock-solid frameless resizing */}
      {standalone &&
        (['n', 's', 'e', 'w', 'nw', 'ne', 'sw', 'se'] as const).map((edge) => (
          <div
            key={edge}
            className={`mini-resize-handle mini-resize-${edge}`}
            aria-hidden="true"
            onPointerDown={handleResizePointerDown(edge)}
            onPointerMove={handleResizePointerMove(edge)}
            onPointerUp={handleResizePointerEnd(edge)}
            onPointerCancel={handleResizePointerEnd(edge)}
          />
        ))}

      {/* Inline volume popover anchored beneath top utility icons */}
      {volumeOpen && (
        <div
          className={`mini-vol-popover ${isMac ? 'align-right' : 'align-left'}`}
          role="dialog"
          aria-label="调节音量"
        >
          <button
            type="button"
            className="mini-vol-mute"
            onClick={() => void client.player.toggleMute()}
            aria-label={player.muted ? '取消静音' : '静音'}
          >
            <VolumeIcon volume={player.volume} muted={player.muted} size={13} />
          </button>
          <div className="mini-vol-slider-wrap">
            <div className="mini-vol-track">
              <div
                className="mini-vol-fill"
                style={{ width: `${player.muted ? 0 : Math.round(player.volume)}%` }}
              />
            </div>
            <input
              type="range"
              min={0}
              max={100}
              step={1}
              value={player.muted ? 0 : Math.round(player.volume)}
              aria-label="音量"
              onChange={(e) => void client.player.setVolume({ volume: Number(e.target.value) })}
            />
          </div>
          <span className="mini-vol-pct">{player.muted ? 0 : Math.round(player.volume)}%</span>
        </div>
      )}

      {/* Wheel volume HUD toast */}
      {volumeHud !== null && !volumeOpen && (
        <div className="mini-vol-hud" role="status" aria-live="polite">
          <VolumeIcon volume={volumeHud} muted={volumeHud <= 0} size={12} />
          <span>{volumeHud}%</span>
        </div>
      )}

      {viewMode === 'compact' ? (
        <div className="mini-compact-surface">
          {/* Subtle radial ambient album bleed (<= 18% opacity) */}
          <div
            className="mini-ambient"
            aria-hidden="true"
            style={{ backgroundImage: `url("${coverUrl}")` }}
          />

          {/* Dedicated 26px top bar row — zero overlap with artwork & title */}
          <div className="mini-compact-topbar">{renderTopControls(false)}</div>

          <div className="mini-compact-body">
            {/* Tier 1: Info row (38px art + title/subtitle + quality badge) */}
            <div className="mini-compact-header">
              <div
                className="mini-art"
                role="button"
                tabIndex={0}
                onClick={() => requestMode('artwork')}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    requestMode('artwork');
                  }
                }}
                aria-label="展开全出血大封面模式"
              >
                <img className="img-fill" src={coverUrl} alt="" />
              </div>

              <div className="mini-meta">
                <div className="mini-title ellipsis">{track?.title || '未在播放'}</div>
                <div className="mini-subtitle ellipsis">{subtitle}</div>
              </div>

              <div className="mini-rest-quality" aria-hidden="true">
                <LosslessWaveIcon size={14.5} />
              </div>
            </div>

            {/* Tier 2: Full-width neutral progress bar + time row */}
            {renderProgress(false)}

            {/* Tier 3: Symmetric 5-key transport bar */}
            {renderTransport()}
          </div>
        </div>
      ) : (
        <div className="mini-artwork-shell">
          {/* Full-bleed blurred album-art ambient backdrop extending seamlessly behind the drawer */}
          <div
            className="mini-artwork-ambient"
            aria-hidden="true"
            style={{ backgroundImage: `url("${coverUrl}")` }}
          />

          {/* Artwork Hero Section (full height in Artwork mode, fixed 268px in Expanded mode) */}
          <div className="mini-artwork-surface">
            <img className="mini-artwork-bg" src={sizedArtworkUrl(coverUrl, 'large')} alt="" draggable={false} />

            {/* Absolute floating top bar with bare macOS dots + Dark Liquid Glass capsule */}
            <div className="mini-floating-top">{renderTopControls(true)}</div>

            {/* Bottom 62% progressive blur + dark gradient scrim */}
            <div className="mini-artwork-scrim" aria-hidden="true">
              <div className="mini-artwork-blur" />
              <div className="mini-artwork-grad" />
            </div>

            <div className="mini-artwork-overlay">
              {/* Tier 1: Track info + 2 translucent 26x26 glass circular buttons */}
              <div className="mini-artwork-header">
                <div className="mini-meta">
                  <div className="mini-title ellipsis">{track?.title || '未在播放'}</div>
                  <div className="mini-subtitle ellipsis">{subtitle}</div>
                </div>
                <div className="mini-artwork-actions">
                  <button
                    type="button"
                    className={`mini-art-circle-btn ${isFav ? 'on' : ''}`}
                    onClick={handleToggleFavorite}
                    aria-label="喜爱"
                    aria-pressed={isFav}
                  >
                    <StarIcon size={12.5} filled={isFav} />
                  </button>
                  <button
                    type="button"
                    className="mini-art-circle-btn"
                    onClick={handleCollapseFromArtwork}
                    aria-label={viewMode === 'expanded' ? '收起抽屉' : '收起至紧凑模式'}
                  >
                    <ChevDownIcon size={13} />
                  </button>
                </div>
              </div>

              {/* Tier 2: Full-width translucent white progress bar + quality emblem */}
              {renderProgress(true)}

              {/* Tier 3: Symmetric 5-key white transport bar */}
              {renderTransport()}
            </div>
          </div>

          {/* State 3: Internal Lyrics / Queue Drawer (h >= 375px) */}
          {viewMode === 'expanded' && (
            <div className="mini-expanded-drawer" role="region" aria-label="迷你播放器扩展内容">
              <div className="mini-drawer-tabs" role="tablist" aria-label="切换歌词或待播清单">
                <button
                  type="button"
                  role="tab"
                  aria-selected={drawerTab === 'lyrics'}
                  className={`mini-drawer-tab ${drawerTab === 'lyrics' ? 'active' : ''}`}
                  onClick={() => setDrawerTab('lyrics')}
                >
                  歌词
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={drawerTab === 'queue'}
                  className={`mini-drawer-tab ${drawerTab === 'queue' ? 'active' : ''}`}
                  onClick={() => setDrawerTab('queue')}
                >
                  待播清单
                  {totalCount > 0 && <span className="mini-tab-count">{totalCount}</span>}
                </button>
              </div>

              {drawerTab === 'lyrics' ? (
                <div className="mini-lyrics-panel" role="tabpanel" aria-label="实时歌词">
                  {lyricLines.length > 0 ? (
                    <div className="mini-lyrics-list" ref={lyricsListRef}>
                      {lyricLines.map((line, index) => {
                        const isActive = index === activeLyricIdx;
                        return (
                          <button
                            key={`${line.startMs}-${index}`}
                            ref={isActive ? activeLyricRef : undefined}
                            type="button"
                            className={`mini-lyric-line ${isActive ? 'active' : ''}`}
                            onClick={() => {
                              if (!player.playId || !seekable) return;
                              void client.player.seek({
                                playId: player.playId,
                                positionMs: line.startMs,
                              });
                            }}
                          >
                            <span className="mini-lyric-text">{line.text || '···'}</span>
                            {line.translation && (
                              <span className="mini-lyric-trans">{line.translation}</span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="mini-drawer-empty">
                      {track ? '当前曲目暂无同步歌词' : '播放任意歌曲以查看歌词'}
                    </div>
                  )}
                </div>
              ) : (
                <div className="mini-queue-panel" role="tabpanel" aria-label="待播清单">
                  <div className="mini-q-head">
                    <button
                      type="button"
                      className={`mini-q-pill ${player.mode !== 'sequential' ? 'on' : ''}`}
                      onClick={cycleMode}
                      aria-label={`播放模式：${MODE_LABEL[player.mode]}`}
                    >
                      <ModeIcon mode={player.mode} size={12} />
                      <span>{MODE_LABEL[player.mode]}</span>
                    </button>
                    <button
                      type="button"
                      className="mini-q-clear"
                      disabled={upcomingCount === 0}
                      onClick={() => void client.queue.clearUpcoming()}
                    >
                      清空
                    </button>
                  </div>

                  <div className="mini-q-list">
                    {queue.current && (
                      <div
                        className="mini-q-row playing"
                        role="button"
                        tabIndex={0}
                        onClick={() => void client.player.togglePlay()}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            void client.player.togglePlay();
                          }
                        }}
                      >
                        <div className="mini-q-art">
                          <img
                            className="img-fill"
                            src={queue.current.track.artwork.url || '/assets/desktop/cover-1.jpg'}
                            alt=""
                          />
                          <span className={`mini-q-eq ${isPlaying ? 'on' : ''}`} aria-hidden="true">
                            <i />
                            <i />
                            <i />
                          </span>
                        </div>
                        <div className="mini-q-info">
                          <div className="mini-q-name ellipsis">{queue.current.track.title}</div>
                          <div className="mini-q-sub ellipsis">
                            <span className="mini-q-now-tag">正在播放</span>
                            <span>{queue.current.track.artistText}</span>
                          </div>
                        </div>
                        <span className="mini-q-dur">
                          {formatMiniTime(queue.current.track.durationMs)}
                        </span>
                      </div>
                    )}

                    {queue.upcoming.length > 0 ? (
                      queue.upcoming.map((item, idx) => (
                        <div
                          key={item.queueItemId}
                          className="mini-q-row"
                          role="button"
                          tabIndex={0}
                          onClick={() => void client.player.playTrack({ key: item.track.key })}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              void client.player.playTrack({ key: item.track.key });
                            }
                          }}
                        >
                          <div className="mini-q-art">
                            <img
                              className="img-fill"
                              src={item.track.artwork.url || '/assets/desktop/cover-1.jpg'}
                              alt=""
                            />
                          </div>
                          <div className="mini-q-info">
                            <div className="mini-q-name ellipsis">{item.track.title}</div>
                            <div className="mini-q-sub ellipsis">{item.track.artistText}</div>
                          </div>
                          <span className="mini-q-dur">{formatMiniTime(item.track.durationMs)}</span>
                          <div className="mini-q-acts" onClick={(e) => e.stopPropagation()}>
                            {idx > 0 && (
                              <button
                                type="button"
                                className="mini-q-act"
                                aria-label={`将 ${item.track.title} 置顶为下一首`}
                                onClick={() =>
                                  void client.queue.moveToTop({
                                    queueItemId: item.queueItemId,
                                    queueRevision: queue.revision,
                                  })
                                }
                              >
                                <UpTopIcon size={12} />
                              </button>
                            )}
                            <button
                              type="button"
                              className="mini-q-act danger"
                              aria-label={`从队列移除 ${item.track.title}`}
                              onClick={() =>
                                void client.queue.remove({
                                  queueItemId: item.queueItemId,
                                  queueRevision: queue.revision,
                                })
                              }
                            >
                              <CloseIcon size={12} />
                            </button>
                          </div>
                        </div>
                      ))
                    ) : (
                      <div className="mini-drawer-empty">
                        {queue.current ? '接下来暂无待播歌曲' : '待播清单为空，播放任意歌曲即可加入'}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );

  if (standalone) return content;
  return <div className="mini-overlay-host">{content}</div>;
};
