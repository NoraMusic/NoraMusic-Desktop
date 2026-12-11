import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { DesktopLyricSubMode } from '../../shared';
import {
  useDesktopClient,
  useDesktopSettings,
  useLyricsTimeline,
  usePlaybackPosition,
  usePlayerSnapshot,
  useWindowState,
} from '../client';
import { LRC_FONT_OPTIONS } from '../data/seed';
import { activeLyricIndex } from '../../shared/lyrics';
import { TimedLyric } from './TimedLyric';
import {
  CloseIcon,
  LockIcon,
  NextSolidIcon,
  PauseIcon,
  PlayIcon,
  PrevSolidIcon,
  UnlockIcon,
} from './Icons';

const SUB_MODE_ORDER: DesktopLyricSubMode[] = ['next', 'trans', 'none'];
const SUB_MODE_LABEL: Record<DesktopLyricSubMode, string> = {
  next: '双行',
  trans: '译文',
  none: '单行',
};

export interface DesktopLyricProps {
  standalone?: boolean;
}

export const DesktopLyric: React.FC<DesktopLyricProps> = ({ standalone = false }) => {
  const client = useDesktopClient();
  const player = usePlayerSnapshot();
  const position = usePlaybackPosition();
  const lyrics = useLyricsTimeline();
  const settings = useDesktopSettings();
  const winState = useWindowState();

  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);

  const visible = standalone || winState.desktopLyricVisible;
  const locked = winState.desktopLyricLocked;
  const isPlaying = player.status === 'playing';
  const track = player.track;

  // Clamp dragged position on window resize
  useEffect(() => {
    if (standalone || !pos) return;
    const onResize = () => {
      const box = wrapRef.current;
      const w = box?.offsetWidth || 440;
      const h = box?.offsetHeight || 96;
      setPos((cur) =>
        cur
          ? {
              x: Math.max(12, Math.min(cur.x, window.innerWidth - w - 12)),
              y: Math.max(12, Math.min(cur.y, window.innerHeight - h - 12)),
            }
          : null
      );
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [standalone, pos]);

  const lyricPosition = position.positionMs + lyrics.offsetMs;
  const activeIdx = useMemo(
    () => (lyrics.playId === position.playId ? activeLyricIndex(lyrics.lines, lyricPosition) : -1),
    [lyrics.lines, lyrics.playId, position.playId, lyricPosition]
  );

  const displayIdx = useMemo(() => {
    if (lyrics.playId !== position.playId || lyrics.lines.length === 0) return -1;
    if (activeIdx >= 0) return activeIdx;
    const upcomingIdx = lyrics.lines.findIndex((line) => line.startMs > lyricPosition);
    return upcomingIdx >= 0 ? upcomingIdx : lyrics.lines.length - 1;
  }, [activeIdx, lyrics.lines, lyrics.playId, position.playId, lyricPosition]);

  if (!visible) return null;

  const currentLine = displayIdx >= 0 ? lyrics.lines[displayIdx] : null;
  const nextLine = displayIdx >= 0 ? lyrics.lines[displayIdx + 1] ?? null : null;

  const mainText = currentLine
    ? currentLine.text
    : track
      ? track.title
      : 'NoraMusic 桌面歌词';

  const subText =
    settings.dlSubMode === 'none'
      ? ''
      : !currentLine
        ? nextLine?.text || (track ? `${track.artistText} · 暂无时间轴歌词` : '')
        : settings.dlSubMode === 'trans'
          ? currentLine.translation || nextLine?.text || ''
          : nextLine?.text || '';

  const fontStack =
    settings.lrcFonts
      .map((id) => LRC_FONT_OPTIONS.find((o) => o.id === id)?.family)
      .filter(Boolean)
      .join(', ') || 'inherit';

  const startDrag = (e: React.MouseEvent) => {
    if (standalone || locked) return;
    const box = wrapRef.current;
    if (!box) return;
    const rect = box.getBoundingClientRect();
    dragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      origX: rect.left,
      origY: rect.top,
    };

    const onMove = (ev: MouseEvent) => {
      if (!dragRef.current) return;
      const dx = ev.clientX - dragRef.current.startX;
      const dy = ev.clientY - dragRef.current.startY;
      const w = box.offsetWidth || 440;
      const h = box.offsetHeight || 96;
      setPos({
        x: Math.max(12, Math.min(dragRef.current.origX + dx, window.innerWidth - w - 12)),
        y: Math.max(12, Math.min(dragRef.current.origY + dy, window.innerHeight - h - 12)),
      });
    };

    const onUp = () => {
      dragRef.current = null;
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const alignCls =
    settings.dlAlign === 'left'
      ? 'align-left'
      : settings.dlAlign === 'right'
        ? 'align-right'
        : '';

  const wrapClasses = [
    'desktop-lyric-wrap',
    `style-${settings.dlStyle}`,
    locked ? 'locked' : '',
    isPlaying ? 'playing' : 'paused',
    settings.dlUseCustomStyle ? 'custom-style' : '',
    alignCls,
    pos ? 'dragged' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const mainStyle = (settings.dlUseCustomStyle
    ? {
        fontSize: `${settings.dlFontSize}px`,
        fontFamily: fontStack,
        fontWeight: settings.lrcWeight,
        color: settings.lrcColor,
        '--dl-custom-color': settings.lrcColor,
        filter: `drop-shadow(0 1px 2px ${settings.lrcShadow}) drop-shadow(0 2px 8px ${settings.lrcShadow})`,
      }
    : {
        fontSize: `${settings.dlFontSize}px`,
        fontFamily: fontStack,
        fontWeight: settings.lrcWeight,
      }) as React.CSSProperties;

  const subFontSize = Math.max(13, Math.round(settings.dlFontSize * 0.68));
  const subStyle: React.CSSProperties = {
    fontSize: `${subFontSize}px`,
    fontFamily: fontStack,
  };

  const textColStyle: React.CSSProperties | undefined = settings.lrcMaskOn
    ? {
        background: settings.lrcMaskColor || 'rgba(0, 0, 0, 0.32)',
        padding: '10px 18px',
        borderRadius: 12,
      }
    : undefined;

  const songInfo = settings.lrcAlwaysSongInfo && track
    ? `${track.title}${track.artistText ? ` — ${track.artistText}` : ''}`
    : '';

  const cycleSubMode = () => {
    const idx = SUB_MODE_ORDER.indexOf(settings.dlSubMode);
    const next = SUB_MODE_ORDER[(idx + 1) % SUB_MODE_ORDER.length];
    void client.settings.patch({
      dlSubMode: next,
      lrcShowTrans: next === 'trans',
      lrcDoubleLine: next === 'next',
    });
  };

  const stepFont = (delta: number) => {
    const next = Math.max(16, Math.min(44, settings.dlFontSize + delta));
    void client.settings.patch({ dlFontSize: next, lrcSize: next });
  };

  return (
    <div
      ref={wrapRef}
      id="desktop-lyric"
      className={wrapClasses}
      style={pos ? { left: `${pos.x}px`, top: `${pos.y}px`, bottom: 'auto' } : undefined}
      role="region"
      aria-label="桌面歌词"
    >
      {!standalone && (
        <button
          type="button"
          className="dl-unlock-pill"
          onClick={() => void client.app.setDesktopLyricLocked(false)}
          aria-label="解锁桌面歌词"
        >
          <UnlockIcon size={12} />
          <span>解锁</span>
        </button>
      )}

      <div className="dl-toolbar" inert={locked}>
        <button
          type="button"
          className="dl-tbtn"
          onClick={() => void client.player.previous()}
          title="上一首"
          aria-label="上一首"
        >
          <PrevSolidIcon size={12} />
        </button>
        <button
          type="button"
          className="dl-tbtn dl-tbtn-play"
          onClick={() => void client.player.togglePlay()}
          title={isPlaying ? '暂停' : '播放'}
          aria-label={isPlaying ? '暂停' : '播放'}
        >
          {isPlaying ? <PauseIcon size={11} /> : <PlayIcon size={11} />}
        </button>
        <button
          type="button"
          className="dl-tbtn"
          onClick={() => void client.player.next()}
          title="下一首"
          aria-label="下一首"
        >
          <NextSolidIcon size={12} />
        </button>
        <span className="dl-tsep" aria-hidden="true" />
        <button
          type="button"
          className="dl-tbtn dl-tbtn-text"
          onClick={cycleSubMode}
          title="切换双行 / 译文 / 单行"
        >
          {SUB_MODE_LABEL[settings.dlSubMode] ?? '双行'}
        </button>
        <button
          type="button"
          className="dl-tbtn dl-tbtn-text mono"
          onClick={() => stepFont(-2)}
          title="减小字号"
          aria-label="减小字号"
        >
          A-
        </button>
        <button
          type="button"
          className="dl-tbtn dl-tbtn-text mono"
          onClick={() => stepFont(2)}
          title="增大字号"
          aria-label="增大字号"
        >
          A+
        </button>
        <span className="dl-tsep" aria-hidden="true" />
        <button
          type="button"
          className="dl-tbtn"
          onClick={() => void client.app.setDesktopLyricLocked(true)}
          title="锁定并启用鼠标穿透 (Ctrl+Alt+U 解锁)"
          aria-label="锁定桌面歌词"
        >
          <LockIcon size={12} />
        </button>
        <button
          type="button"
          className="dl-tbtn dl-tbtn-close"
          onClick={() => void client.app.toggleDesktopLyric(false)}
          title="关闭桌面歌词"
          aria-label="关闭桌面歌词"
        >
          <CloseIcon size={12} />
        </button>
      </div>

      <div
        className="dl-surface"
        onMouseDown={startDrag}
        onDoubleClick={() => {
          if (nextLine && player.playId && position.seekable) {
            void client.player.seek({
              playId: player.playId,
              positionMs: Math.max(0, nextLine.startMs - lyrics.offsetMs),
            });
          }
        }}
      >
        <div className="dl-text-col" style={textColStyle}>
          {songInfo && (
            <div className="dl-song" style={{ fontFamily: fontStack }}>
              {songInfo}
            </div>
          )}
          <div
            key={`${lyrics.playId}-${displayIdx}`}
            className={`dl-main no-sweep ${settings.lrcAnim ? 'lyric-enter' : ''}`}
            style={mainStyle}
          >
            {currentLine ? (
              <TimedLyric
                line={currentLine}
                nextStartMs={nextLine?.startMs}
                positionMs={lyricPosition}
                playing={isPlaying}
                enabled={settings.lrcWordByWord}
              />
            ) : (
              mainText
            )}
          </div>
          {subText && (
            <div className="dl-sub" style={subStyle}>
              {subText}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
