import React from 'react';
import {
  useDesktopClient,
  useLibrarySnapshot,
  usePlaybackPosition,
  usePlayerSnapshot,
  useWindowState,
} from '../client';
import { useUI } from '../state/UIContext';
import {
  ExpandIcon,
  HeartIcon,
  NextSolidIcon,
  PauseIcon,
  PlayIcon,
  PrevSolidIcon,
  UnlockIcon,
} from './Icons';

export interface MiniWindowProps {
  standalone?: boolean;
}

export const MiniWindow: React.FC<MiniWindowProps> = ({ standalone = false }) => {
  const client = useDesktopClient();
  const player = usePlayerSnapshot();
  const position = usePlaybackPosition();
  const library = useLibrarySnapshot();
  const winState = useWindowState();
  const ui = useUI();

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

  const content = (
    <div id="mini-win" className="mini-window" role="region" aria-label="迷你播放器">
      <div
        className="mini-art"
        role="button"
        tabIndex={0}
        onClick={() => {
          void client.app.showMainWindow();
          if (!standalone) ui.setFullPlay(true);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            void client.app.showMainWindow();
            if (!standalone) ui.setFullPlay(true);
          }
        }}
        title="返回主窗口并展开沉浸播放"
      >
        <img
          className="img-fill"
          src={track?.artwork.url || '/assets/desktop/cover-1.jpg'}
          alt=""
        />
      </div>
      <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
          <div style={{ minWidth: 0 }}>
            <div className="ellipsis" style={{ fontSize: '13.5px', fontWeight: 600 }}>
              {track?.title || '未在播放'}
            </div>
            <div className="ellipsis" style={{ fontSize: 12, color: 'var(--text-3)' }}>
              {track?.artistText || 'NoraMusic'}
            </div>
          </div>
          <button
            type="button"
            className="ic-btn"
            onClick={() => void client.app.showMainWindow()}
            title="返回主窗口"
            aria-label="返回主窗口"
          >
            <ExpandIcon size={14} />
          </button>
        </div>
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
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <button
            type="button"
            className="ic-btn"
            onClick={() => void client.player.previous()}
            aria-label="上一首"
          >
            <PrevSolidIcon size={14} />
          </button>
          <button
            type="button"
            className="pb-play-btn"
            onClick={() => void client.player.togglePlay()}
            aria-label={isPlaying ? '暂停' : '播放'}
          >
            {isPlaying ? <PauseIcon size={15} /> : <PlayIcon size={15} />}
          </button>
          <button
            type="button"
            className="ic-btn"
            onClick={() => void client.player.next()}
            aria-label="下一首"
          >
            <NextSolidIcon size={14} />
          </button>
          <button
            type="button"
            className={`ic-btn ${isFav ? 'on' : ''}`}
            onClick={() => {
              if (!track) return;
              void client.library.setFavorite({ key: track.key, favorite: !isFav });
            }}
            aria-label="喜爱"
            aria-pressed={isFav}
          >
            <HeartIcon size={14} filled={isFav} />
          </button>
          <button
            type="button"
            className={`ic-btn pb-lyric-btn ${winState.desktopLyricVisible ? 'on' : ''}`}
            onClick={() => {
              if (canUnlockLyrics) void client.app.setDesktopLyricLocked(false);
              else void client.app.toggleDesktopLyric();
            }}
            title={canUnlockLyrics ? '解锁桌面歌词' : '桌面歌词'}
            aria-label={canUnlockLyrics ? '解锁桌面歌词' : '桌面歌词'}
            aria-pressed={canUnlockLyrics ? undefined : winState.desktopLyricVisible}
          >
            {canUnlockLyrics ? <UnlockIcon size={13} /> : <span className="pb-lyric-glyph" aria-hidden="true">词</span>}
          </button>
        </div>
      </div>
    </div>
  );

  if (standalone) return content;
  return <div className="mini-overlay-host">{content}</div>;
};
