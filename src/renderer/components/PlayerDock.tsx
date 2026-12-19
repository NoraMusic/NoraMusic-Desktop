import React, { useEffect, useState } from 'react';
import type { PlayMode } from '../../shared';
import {
  useDesktopClient,
  useLibrarySnapshot,
  usePlaybackPosition,
  usePlayerSnapshot,
  useQueueSnapshot,
  useSourcesSnapshot,
  useWindowState,
} from '../client';
import { useNavigation } from '../state/NavigationContext';
import { permissionSource, sourcePermissionModal } from '../state/sourceSelection';
import { useUI } from '../state/UIContext';
import {
  ExpandIcon,
  formatDurationMs,
  HeartIcon,
  ModeIcon,
  MoreIcon,
  NextLineIcon,
  PauseIcon,
  PlayIcon,
  PrevLineIcon,
  qualityDisplayLabel,
  QueueIcon,
  UnlockIcon,
  VolumeIcon,
} from './Icons';

const MODE_ORDER: PlayMode[] = ['sequential', 'shuffle', 'repeatOne'];
const MODE_LABEL: Record<PlayMode, string> = {
  sequential: '顺序播放',
  shuffle: '随机播放',
  repeatOne: '单曲循环',
};

const MiniPipIcon: React.FC<{ size?: number }> = ({ size = 15 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.85"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M21 9V6a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h4" />
    <rect x="12" y="12" width="9" height="7" rx="1.6" />
    <path d="M7.5 8.5l2.5 2.5" />
    <polyline points="10 8.5 10 11 7.5 11" />
  </svg>
);

export const PlayerDock: React.FC = () => {
  const client = useDesktopClient();
  const player = usePlayerSnapshot();
  const position = usePlaybackPosition();
  const queue = useQueueSnapshot();
  const library = useLibrarySnapshot();
  const sources = useSourcesSnapshot();
  const winState = useWindowState();
  const canUnlockLyrics = winState.desktopLyricLocked;
  const nav = useNavigation();
  const ui = useUI();

  const [draggingPct, setDraggingPct] = useState<number | null>(null);
  const [hoverPct, setHoverPct] = useState<number | null>(null);
  const [volDragging, setVolDragging] = useState(false);

  // Clear local drag preview if track switches mid-drag
  useEffect(() => {
    setDraggingPct(null);
    setHoverPct(null);
  }, [player.playId]);

  const track = player.track;
  const sourceToAuthorize = permissionSource(sources, player.error, track);
  const isPlaying = player.status === 'playing';
  const isBusy =
    player.status === 'resolving' || player.status === 'loading' || player.status === 'buffering';
  const isFav = track ? library.favoriteTrackIds.includes(track.id) : false;
  const durationMs = position.durationMs ?? player.durationMs;
  const seekable = position.seekable && durationMs !== null && durationMs > 0;
  const upcomingCount = queue.upcoming.length;

  const actualPct =
    durationMs && durationMs > 0
      ? Math.max(0, Math.min(100, (position.positionMs / durationMs) * 100))
      : 0;
  const displayPct = draggingPct !== null ? draggingPct : actualPct;
  const previewPct = draggingPct !== null ? draggingPct : hoverPct;
  const isPreviewingTime = previewPct !== null && seekable && durationMs !== null && durationMs > 0;
  const displayPosMs =
    isPreviewingTime && durationMs
      ? Math.round((previewPct / 100) * durationMs)
      : position.positionMs;

  const handleCycleMode = async () => {
    const idx = MODE_ORDER.indexOf(player.mode);
    const nextMode = MODE_ORDER[(idx + 1) % MODE_ORDER.length];
    await client.player.setMode({ mode: nextMode });
    ui.showToast(MODE_LABEL[nextMode]);
  };

  const handleTogglePlay = async () => {
    const res = await client.player.togglePlay();
    if (!res.ok) {
      ui.showToast(res.error.message);
      if (res.error.action === 'chooseSource') nav.openSettingsTab('sources');
    }
  };

  const handleCommitSeek = async (pct: number) => {
    setDraggingPct(null);
    if (!player.playId || !durationMs || !seekable) return;
    const targetMs = Math.round((pct / 100) * durationMs);
    const res = await client.player.seek({ playId: player.playId, positionMs: targetMs });
    if (!res.ok) ui.showToast(res.error.message);
  };

  const handleToggleFav = async () => {
    if (!track) return;
    await client.library.setFavorite({ key: track.key, favorite: !isFav });
    ui.showToast(!isFav ? `已添加到「喜爱的歌曲」` : `已取消喜爱`);
  };

  const handleErrorAction = async () => {
    const err = player.error;
    if (!err) return;
    if (err.action === 'chooseSource') {
      nav.openSettingsTab('sources');
    } else if (err.action === 'openPlugins') {
      nav.openSettingsTab('plugins', 'installed');
    } else if (err.action === 'pickLocalFile' && track && track.key.kind === 'local') {
      if (client.isElectron) {
        const res = await client.library.relocateLocalFile({ fileId: track.key.fileId });
        if (res.ok) ui.showToast(`已重新定位「${track.title}」`);
        else if (res.error.code !== 'CANCELLED') ui.showToast(res.error.message);
      } else {
        ui.openModal({
          kind: 'relocateLocalFile',
          fileId: track.key.fileId,
          trackTitle: track.title,
          oldPath: track.localDisplayPath,
        });
      }
    } else {
      void client.player.retryCurrent();
    }
  };

  const pendingStatusLabel =
    player.status === 'resolving'
      ? '准备播放中…'
      : player.status === 'loading'
        ? '加载音频中…'
        : player.status === 'buffering'
          ? '缓冲中…'
          : null;

  const effectiveVol = player.muted ? 0 : player.volume;

  return (
    <>
      {player.error && (
        <div className="player-error-banner lg-surface" role="alert">
          <div className="err-msg">
            <span className="err-dot" aria-hidden="true" />
            <span className="ellipsis">{player.error.message}</span>
          </div>
          <div className="err-actions">
            {sourceToAuthorize && (
              <button
                type="button"
                className="btn primary"
                onClick={() => ui.openModal(sourcePermissionModal(sourceToAuthorize))}
              >
                {sourceToAuthorize.originType === 'plugin' ? '确认音源权限' : '确认音源域名'}
              </button>
            )}
            {player.error.action === 'chooseSource' && (
              <button type="button" className="btn primary" onClick={handleErrorAction}>
                管理音源
              </button>
            )}
            {player.error.action === 'pickLocalFile' && (
              <button type="button" className="btn primary" onClick={handleErrorAction}>
                重新定位文件
              </button>
            )}
            {player.error.action === 'openPlugins' && (
              <button type="button" className="btn primary" onClick={handleErrorAction}>
                前往插件中心
              </button>
            )}
            {player.error.retryable && (
              <button
                type="button"
                className="btn"
                onClick={() => void client.player.retryCurrent()}
              >
                重试
              </button>
            )}
          </div>
        </div>
      )}

      <div className="player-dock-wrap">
        <footer className="player-dock lg-surface" aria-label="正在播放控制栏">
          {/* Left: Track Identity + Quick Actions */}
          <div className="pb-track">
            <button
              id="pb-art"
              type="button"
              className={`pb-art-btn ${isPlaying ? 'playing' : ''}`}
              onClick={() => ui.setFullPlay(true)}
              title="展开全屏播放"
              aria-label="展开全屏播放"
            >
              <img
                id="pb-art-img"
                className="img-fill"
                src={track?.artwork.url || '/assets/desktop/cover-1.jpg'}
                alt=""
              />
              <span className="pb-art-hover" aria-hidden="true">
                <svg
                  width="16"
                  height="16"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M18 15l-6-6-6 6" />
                </svg>
              </span>
            </button>

            <div
              className="pb-track-meta"
              role="button"
              tabIndex={0}
              onClick={() => ui.setFullPlay(true)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') ui.setFullPlay(true);
              }}
            >
              <div className="pb-title-row">
                <span id="pb-title" className="ellipsis pb-title">
                  {track ? track.title : '未在播放'}
                </span>
              </div>
              <div className="pb-sub-row">
                <span id="pb-artist" className="ellipsis pb-artist">
                  {track ? track.artistText : '选择本地或曲库曲目开始播放'}
                </span>
                {track && (
                  <span id="pb-q" className="pb-lossless mono">
                    {qualityDisplayLabel(player.quality || track.qualityBadge)}
                  </span>
                )}
                {pendingStatusLabel && (
                  <span className="unseekable-tag" role="status">
                    {pendingStatusLabel}
                  </span>
                )}
              </div>
            </div>

            <div className="pb-track-actions">
              <button
                type="button"
                className={`ic-btn pb-fav-btn ${isFav ? 'on' : ''}`}
                id="pb-fav"
                onClick={() => void handleToggleFav()}
                title={isFav ? '取消喜爱' : '喜欢当前歌曲'}
                aria-label={isFav ? '取消喜爱' : '喜欢当前歌曲'}
                aria-pressed={isFav}
              >
                <HeartIcon size={15} filled={isFav} />
              </button>
              {track && (
                <button
                  type="button"
                  className="ic-btn pb-more-btn"
                  onClick={(e) => ui.openTrackContextMenu(e, track)}
                  title="更多曲目操作"
                  aria-label="更多曲目操作"
                >
                  <MoreIcon size={15} />
                </button>
              )}
            </div>
          </div>

          {/* Center: Transport Controls + Inline Progress Bar */}
          <div className="pb-center">
            <div className="pb-transport">
              <button
                type="button"
                className={`ic-btn pb-mode-btn ${player.mode !== 'sequential' ? 'mode-active' : ''}`}
                id="pb-mode"
                onClick={() => void handleCycleMode()}
                title={`切换播放模式（当前：${MODE_LABEL[player.mode]}）`}
                aria-label={`切换播放模式，当前${MODE_LABEL[player.mode]}`}
              >
                <ModeIcon mode={player.mode} size={14} />
              </button>
              <button
                type="button"
                className="ic-btn pb-step-btn"
                onClick={() => void client.player.previous()}
                title="上一首"
                aria-label="上一首"
              >
                <PrevLineIcon size={16} />
              </button>
              <button
                type="button"
                className={`pb-play-btn ${isBusy ? 'is-busy' : ''}`}
                id="pb-play"
                onClick={() => void handleTogglePlay()}
                title={isPlaying ? '暂停' : '播放'}
                aria-label={isPlaying ? '暂停' : '播放'}
              >
                {isPlaying ? <PauseIcon size={15} /> : <PlayIcon size={15} />}
              </button>
              <button
                type="button"
                className="ic-btn pb-step-btn"
                onClick={() => void client.player.next()}
                title="下一首"
                aria-label="下一首"
              >
                <NextLineIcon size={16} />
              </button>
              <button
                type="button"
                className={`ic-btn pb-mini-btn ${winState.miniMode ? 'on' : ''}`}
                onClick={() => void client.app.toggleMiniMode()}
                title={winState.miniMode ? '关闭迷你播放器' : '切换迷你播放器'}
                aria-label={winState.miniMode ? '关闭迷你播放器' : '迷你播放器'}
                aria-pressed={winState.miniMode}
              >
                <MiniPipIcon size={15} />
              </button>
            </div>

            <div className="pb-progress-row">
              <span
                id="pb-cur"
                className={`pb-time mono ${isPreviewingTime ? 'previewing' : ''}`}
              >
                {formatDurationMs(displayPosMs)}
              </span>

              <div
                className={`pb-inline-scrub scrub-wrap ${!seekable ? 'unseekable' : ''}`}
                data-active={draggingPct !== null ? 'true' : undefined}
                title={
                  !seekable
                    ? player.unseekableReason || '当前音频时长未知或不支持随机定位'
                    : undefined
                }
                onPointerMove={(e) => {
                  if (!seekable) return;
                  const rect = e.currentTarget.getBoundingClientRect();
                  if (rect.width <= 0) return;
                  const pct = Math.max(0, Math.min(100, ((e.clientX - rect.left) / rect.width) * 100));
                  setHoverPct(pct);
                }}
                onPointerLeave={() => setHoverPct(null)}
              >
                <div className="scrub-track">
                  {hoverPct !== null && seekable && draggingPct === null && (
                    <div
                      className="scrub-hover-fill"
                      style={{ width: `${hoverPct.toFixed(2)}%` }}
                    />
                  )}
                  <div
                    id="pb-prog-fill"
                    className="scrub-fill"
                    style={{ width: `${displayPct.toFixed(2)}%` }}
                  />
                </div>
                <div
                  id="pb-prog-thumb"
                  className="scrub-thumb"
                  style={{ left: `${displayPct.toFixed(2)}%` }}
                />
                <input
                  id="pb-prog-range"
                  className="scrub-input"
                  type="range"
                  min={0}
                  max={100}
                  step={0.1}
                  value={Number(displayPct.toFixed(1))}
                  disabled={!seekable}
                  aria-label="播放进度"
                  onPointerDown={() => {
                    if (seekable) setDraggingPct(actualPct);
                  }}
                  onChange={(e) => {
                    if (!seekable) return;
                    const pct = Number(e.target.value);
                    if (draggingPct !== null) {
                      setDraggingPct(pct);
                    } else {
                      void handleCommitSeek(pct);
                    }
                  }}
                  onPointerUp={(e) => {
                    if (draggingPct !== null) {
                      void handleCommitSeek(Number(e.currentTarget.value));
                    }
                  }}
                  onPointerCancel={() => setDraggingPct(null)}
                />
              </div>

              <span id="pb-dur" className="pb-time pb-time-end mono">
                {formatDurationMs(durationMs)}
              </span>
            </div>
          </div>

          {/* Right: Utilities, Volume & Fullscreen */}
          <div className="pb-right">
            <button
              type="button"
              className={`ic-btn pb-lyric-btn ${winState.desktopLyricVisible ? 'on' : ''}`}
              id="pb-dlyric"
              onClick={() => {
                if (canUnlockLyrics) void client.app.setDesktopLyricLocked(false);
                else void client.app.toggleDesktopLyric();
              }}
              onContextMenu={(e) => {
                if (!winState.desktopLyricVisible) return;
                e.preventDefault();
                void client.app.setDesktopLyricLocked(!winState.desktopLyricLocked);
              }}
              title={
                canUnlockLyrics
                  ? '解锁桌面歌词（点击或右键解锁 · Ctrl+Alt+U）'
                  : winState.desktopLyricVisible
                    ? '桌面歌词（右键锁定/解锁穿透）'
                    : '桌面歌词'
              }
              aria-label={canUnlockLyrics ? '解锁桌面歌词' : '桌面歌词'}
              aria-pressed={canUnlockLyrics ? undefined : winState.desktopLyricVisible}
            >
              {canUnlockLyrics ? <UnlockIcon size={14} /> : <span className="pb-lyric-glyph" aria-hidden="true">词</span>}
            </button>

            <button
              type="button"
              className={`ic-btn pb-queue-btn ${ui.queueOpen ? 'on' : ''}`}
              id="btn-queue"
              onClick={(e) => {
                e.stopPropagation();
                ui.toggleQueue();
              }}
              title={upcomingCount > 0 ? `待播清单（${upcomingCount} 首）` : '待播清单'}
              aria-label="待播清单"
              aria-pressed={ui.queueOpen}
            >
              <QueueIcon size={15} />
              {upcomingCount > 0 && (
                <span className="pb-queue-count mono" aria-hidden="true">
                  {upcomingCount > 99 ? '99+' : upcomingCount}
                </span>
              )}
            </button>

            <div className="vol-wrap">
              <button
                id="pb-vol-btn"
                type="button"
                className="ic-btn"
                onClick={() => void client.player.toggleMute()}
                title={player.muted ? '取消静音' : `静音（当前 ${effectiveVol}%）`}
                aria-label={player.muted ? '取消静音' : '静音'}
              >
                <VolumeIcon volume={player.volume} muted={player.muted} size={15} />
              </button>
              <div className="vol-scrub" data-active={volDragging ? 'true' : undefined}>
                <div className="vol-track">
                  <div
                    id="pb-vol-fill"
                    className="vol-fill"
                    style={{ width: `${effectiveVol}%` }}
                  />
                </div>
                <div
                  id="pb-vol-thumb"
                  className="vol-thumb"
                  style={{ left: `${effectiveVol}%` }}
                />
                <input
                  id="pb-vol"
                  type="range"
                  min={0}
                  max={100}
                  value={effectiveVol}
                  aria-label="音量"
                  title={`音量 ${effectiveVol}%`}
                  onPointerDown={() => setVolDragging(true)}
                  onPointerUp={() => setVolDragging(false)}
                  onPointerCancel={() => setVolDragging(false)}
                  onChange={(e) =>
                    void client.player.setVolume({ volume: Number(e.target.value) })
                  }
                />
              </div>
            </div>

            <button
              type="button"
              className="ic-btn pb-expand-btn"
              onClick={() => ui.setFullPlay(true)}
              title="进入全屏沉浸播放 (F)"
              aria-label="进入全屏沉浸播放"
            >
              <ExpandIcon size={14} />
            </button>
          </div>
        </footer>
      </div>
    </>
  );
};
