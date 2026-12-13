import React, { useEffect, useState } from 'react';
import type { PlayMode } from '../../shared';
import {
  useDesktopClient,
  useLibrarySnapshot,
  usePlaybackPosition,
  usePlayerSnapshot,
  useQueueSnapshot,
  useWindowState,
} from '../client';
import { useUI } from '../state/UIContext';
import {
  CloseIcon,
  ExpandIcon,
  HeartIcon,
  ModeIcon,
  NextLineIcon,
  PauseIcon,
  PlayIcon,
  PrevLineIcon,
  QueueIcon,
  UnlockIcon,
  formatDurationMs,
} from './Icons';

export interface MiniWindowProps {
  standalone?: boolean;
}

const MODE_ORDER: PlayMode[] = ['sequential', 'shuffle', 'repeatOne'];
const MODE_LABEL: Record<PlayMode, string> = {
  sequential: '顺序播放',
  shuffle: '随机播放',
  repeatOne: '单曲循环',
};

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
  const winState = useWindowState();
  const ui = useUI();
  const [queueOpen, setQueueOpen] = useState(false);

  // Keep standalone Electron window height synced with drawer open state
  useEffect(() => {
    if (!standalone) return;
    void client.app.setMiniExpanded?.(queueOpen);
  }, [client, queueOpen, standalone]);

  // Collapse queue when returning to main window or hiding mini overlay
  useEffect(() => {
    if (!standalone && !winState.miniMode && queueOpen) {
      setQueueOpen(false);
    }
  }, [queueOpen, standalone, winState.miniMode]);

  useEffect(() => {
    if (!standalone) return;
    const onVisibility = () => {
      if (document.hidden) {
        setQueueOpen(false);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [standalone]);

  if (!standalone && !winState.miniMode) return null;

  const track = player.track;
  const isPlaying = player.status === 'playing';
  const isFav = track ? library.favoriteTrackIds.includes(track.id) : false;
  const canUnlockLyrics = winState.isElectron && winState.desktopLyricLocked;
  const durationMs = position.durationMs ?? player.durationMs;
  const seekable = position.seekable && durationMs !== null && durationMs > 0;
  const pct =
    durationMs && durationMs > 0
      ? Math.max(0, Math.min(100, (position.positionMs / durationMs) * 100))
      : 0;

  const coverUrl = track?.artwork.url || '/assets/desktop/cover-1.jpg';
  const upcomingCount = queue.upcoming.length;
  const totalCount = (queue.current ? 1 : 0) + upcomingCount;

  const cycleMode = () => {
    const idx = MODE_ORDER.indexOf(player.mode);
    const nextMode = MODE_ORDER[(idx + 1) % MODE_ORDER.length];
    void client.player.setMode({ mode: nextMode });
  };

  const handleBackToMain = () => {
    if (queueOpen) setQueueOpen(false);
    void client.app.showMainWindow();
  };

  const handleOpenFullPlay = () => {
    if (queueOpen) setQueueOpen(false);
    void client.app.showMainWindow();
    if (!standalone) ui.setFullPlay(true);
  };

  const content = (
    <div
      id="mini-win"
      className={`mini-window ${queueOpen ? 'queue-open' : ''}`}
      role="region"
      aria-label="迷你播放器"
    >
      {/* Subtle album-art ambient bleed inside frosted glass card */}
      <div
        className="mini-ambient"
        aria-hidden="true"
        style={{ backgroundImage: `url("${coverUrl}")` }}
      />

      {/* Compact main playback header */}
      <div className="mini-main">
        <div
          className="mini-art"
          role="button"
          tabIndex={0}
          onClick={handleOpenFullPlay}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              handleOpenFullPlay();
            }
          }}
          title="返回主窗口并展开沉浸播放"
        >
          <img className="img-fill" src={coverUrl} alt="" />
        </div>

        <div className="mini-body">
          <div className="mini-top-row">
            <div className="mini-meta">
              <div className="mini-title ellipsis">{track?.title || '未在播放'}</div>
              <div className="mini-artist ellipsis">{track?.artistText || 'NoraMusic'}</div>
            </div>
            <div className="mini-top-actions">
              <button
                type="button"
                className={`mini-ic-btn mini-fav-btn ${isFav ? 'on' : ''}`}
                onClick={() => {
                  if (!track) return;
                  void client.library.setFavorite({ key: track.key, favorite: !isFav });
                }}
                title={isFav ? '取消喜爱' : '喜爱'}
                aria-label="喜爱"
                aria-pressed={isFav}
              >
                <HeartIcon size={14} filled={isFav} />
              </button>
              <button
                type="button"
                className="mini-ic-btn mini-expand-btn"
                onClick={handleBackToMain}
                title="返回主窗口"
                aria-label="返回主窗口"
              >
                <ExpandIcon size={13} />
              </button>
            </div>
          </div>

          <div className="mini-prog-row">
            <span className="mini-time">{formatDurationMs(position.positionMs)}</span>
            <div className="mini-prog-wrap">
              <div className="mini-prog-track">
                <div className="mini-prog-fill" style={{ width: `${pct.toFixed(2)}%` }} />
              </div>
              <input
                type="range"
                min={0}
                max={100}
                step={0.5}
                disabled={!seekable}
                value={Number(pct.toFixed(1))}
                aria-label="迷你播放器进度"
                onChange={(e) => {
                  if (!player.playId || !durationMs || !seekable) return;
                  void client.player.seek({
                    playId: player.playId,
                    positionMs: Math.round((Number(e.target.value) / 100) * durationMs),
                  });
                }}
              />
            </div>
            <span className="mini-time">{formatDurationMs(durationMs)}</span>
          </div>

          <div className="mini-controls-row">
            <div className="mini-transport">
              <button
                type="button"
                className="mini-ic-btn"
                onClick={() => void client.player.previous()}
                title="上一首"
                aria-label="上一首"
              >
                <PrevLineIcon size={15} />
              </button>
              <button
                type="button"
                className="mini-play-btn"
                onClick={() => void client.player.togglePlay()}
                title={isPlaying ? '暂停' : '播放'}
                aria-label={isPlaying ? '暂停' : '播放'}
              >
                {isPlaying ? <PauseIcon size={14} /> : <PlayIcon size={14} />}
              </button>
              <button
                type="button"
                className="mini-ic-btn"
                onClick={() => void client.player.next()}
                title="下一首"
                aria-label="下一首"
              >
                <NextLineIcon size={15} />
              </button>
            </div>

            <div className="mini-utils">
              <button
                type="button"
                className={`mini-ic-btn pb-lyric-btn ${winState.desktopLyricVisible ? 'on' : ''}`}
                onClick={() => {
                  if (canUnlockLyrics) void client.app.setDesktopLyricLocked(false);
                  else void client.app.toggleDesktopLyric();
                }}
                title={canUnlockLyrics ? '解锁桌面歌词' : '桌面歌词'}
                aria-label={canUnlockLyrics ? '解锁桌面歌词' : '桌面歌词'}
                aria-pressed={canUnlockLyrics ? undefined : winState.desktopLyricVisible}
              >
                {canUnlockLyrics ? (
                  <UnlockIcon size={12.5} />
                ) : (
                  <span className="pb-lyric-glyph" aria-hidden="true">
                    词
                  </span>
                )}
              </button>
              <button
                type="button"
                className={`mini-ic-btn mini-queue-btn ${queueOpen ? 'on' : ''}`}
                onClick={() => setQueueOpen((prev) => !prev)}
                title={queueOpen ? '收起待播队列' : `待播队列 (${totalCount})`}
                aria-label="待播队列"
                aria-pressed={queueOpen}
              >
                <QueueIcon size={14} />
                {totalCount > 0 && <span className="mini-q-badge">{totalCount > 99 ? '99+' : totalCount}</span>}
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Expandable downward queue drawer */}
      {queueOpen && (
        <div className="mini-queue-drawer" role="region" aria-label="迷你播放器待播队列">
          <div className="mini-q-head">
            <div className="mini-q-heading">
              <span className="mini-q-title">待播清单</span>
              <span className="mini-q-count">{totalCount}</span>
            </div>
            <div className="mini-q-head-actions">
              <button
                type="button"
                className={`mini-q-pill ${player.mode !== 'sequential' ? 'on' : ''}`}
                onClick={cycleMode}
                title={`切换播放模式：${MODE_LABEL[player.mode]}`}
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
                title="清空待播歌曲"
              >
                清空
              </button>
            </div>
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
                  {formatDurationMs(queue.current.track.durationMs)}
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
                  <span className="mini-q-dur">{formatDurationMs(item.track.durationMs)}</span>
                  <div className="mini-q-acts" onClick={(e) => e.stopPropagation()}>
                    {idx > 0 && (
                      <button
                        type="button"
                        className="mini-q-act"
                        title="置顶下一首"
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
                      title="移出队列"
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
              <div className="mini-q-empty">
                {queue.current ? '接下来暂无待播歌曲' : '待播清单为空，播放任意歌曲即可加入'}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );

  if (standalone) return content;
  return <div className="mini-overlay-host">{content}</div>;
};
