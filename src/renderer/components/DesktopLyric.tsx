import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { DesktopLyricStyle } from '../../shared';
import {
  useDesktopClient,
  useDesktopSettings,
  useLyricsTimeline,
  usePlaybackPosition,
  usePlayerSnapshot,
  useWindowState,
} from '../client';
import { LRC_FONT_OPTIONS } from '../data/seed';
import { usePreferences } from '../state/PreferencesContext';
import {
  CloseIcon,
  LockIcon,
  NextSolidIcon,
  PauseIcon,
  PlayIcon,
  PrevSolidIcon,
  UnlockIcon,
} from './Icons';

const STYLE_ORDER: DesktopLyricStyle[] = ['glass', 'float', 'compact'];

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
  const { prefs } = usePreferences();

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
      const w = box?.offsetWidth || 420;
      const h = box?.offsetHeight || 86;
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

  const activeIdx = useMemo(() => {
    if (lyrics.lines.length === 0) return -1;
    const t = position.positionMs + lyrics.offsetMs;
    let idx = 0;
    for (let i = 0; i < lyrics.lines.length; i += 1) {
      if (lyrics.lines[i].startMs <= t) idx = i;
      else break;
    }
    return idx;
  }, [lyrics.lines, position.positionMs, lyrics.offsetMs]);

  if (!visible) return null;

  const currentLine = activeIdx >= 0 ? lyrics.lines[activeIdx] : null;
  const nextLine =
    activeIdx >= 0 && lyrics.lines.length > 1
      ? lyrics.lines[(activeIdx + 1) % lyrics.lines.length]
      : null;

  const mainText = currentLine
    ? currentLine.text
    : track
      ? `${track.title} — 暂无时间轴歌词`
      : 'NoraMusic 桌面歌词';

  const subText =
    !currentLine
      ? track?.artistText || ''
      : settings.dlSubMode === 'trans'
        ? currentLine.translation || nextLine?.text || ''
        : settings.dlSubMode === 'next'
          ? nextLine?.text || ''
          : '';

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
      const w = box.offsetWidth || 420;
      const h = box.offsetHeight || 86;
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
    isPlaying ? '' : 'paused',
    alignCls,
    pos ? 'dragged' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const surfaceStyle: React.CSSProperties =
    settings.dlUseCustomStyle && settings.lrcMaskOn && !locked
      ? { background: settings.lrcMaskColor }
      : {};

  const mainStyle: React.CSSProperties = settings.dlUseCustomStyle
    ? {
        fontSize: `${settings.dlFontSize}px`,
        fontFamily: fontStack,
        fontWeight: settings.lrcWeight,
        color: settings.lrcColor,
        textShadow: `0 2px 14px ${settings.lrcShadow}`,
      }
    : {
        fontSize: `${settings.dlFontSize}px`,
        fontFamily: fontStack,
        fontWeight: settings.lrcWeight,
      };

  const cycleStyle = () => {
    const next = STYLE_ORDER[(STYLE_ORDER.indexOf(settings.dlStyle) + 1) % STYLE_ORDER.length];
    void client.settings.patch({ dlStyle: next });
  };

  const stepFont = (delta: number) => {
    const next = Math.max(15, Math.min(44, settings.dlFontSize + delta));
    void client.settings.patch({ dlFontSize: next });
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

      <div className="dl-toolbar lg-surface" inert={locked}>
        <button
          type="button"
          className="dl-tbtn"
          onClick={() => void client.player.previous()}
          aria-label="上一首"
        >
          <PrevSolidIcon size={12} />
        </button>
        <button
          type="button"
          className="dl-tbtn"
          onClick={() => void client.player.togglePlay()}
          aria-label={isPlaying ? '暂停' : '播放'}
        >
          {isPlaying ? <PauseIcon size={12} /> : <PlayIcon size={12} />}
        </button>
        <button
          type="button"
          className="dl-tbtn"
          onClick={() => void client.player.next()}
          aria-label="下一首"
        >
          <NextSolidIcon size={12} />
        </button>
        <span className="dl-tsep" />
        <button type="button" className="dl-tbtn" onClick={cycleStyle}>
          外观
        </button>
        <button type="button" className="dl-tbtn" onClick={() => stepFont(-2)}>
          A-
        </button>
        <button type="button" className="dl-tbtn" onClick={() => stepFont(2)}>
          A+
        </button>
        <button
          type="button"
          className="dl-tbtn"
          onClick={() => void client.app.setDesktopLyricLocked(true)}
          title="锁定并启用鼠标穿透"
          aria-label="锁定桌面歌词"
        >
          <LockIcon size={12} />
        </button>
        <button
          type="button"
          className="dl-tbtn"
          onClick={() => void client.app.toggleDesktopLyric(false)}
          aria-label="关闭桌面歌词"
        >
          <CloseIcon size={12} />
        </button>
      </div>

      <div
        className="dl-surface lg-surface"
        style={surfaceStyle}
        onMouseDown={startDrag}
        onDoubleClick={() => {
          if (nextLine && player.playId && position.seekable) {
            void client.player.seek({ playId: player.playId, positionMs: nextLine.startMs });
          }
        }}
      >
        <div className="dl-cover">
          <img
            className="img-fill"
            src={track?.artwork.url || '/assets/desktop/cover-1.jpg'}
            alt=""
          />
        </div>
        <div className="dl-text-col">
          {settings.lrcAlwaysSongInfo && track && (
            <div className="dl-song-info">
              {track.title} — {track.artistText}
            </div>
          )}
          <div
            className={`dl-main ${settings.dlUseCustomStyle || !prefs.lrcWordByWord ? 'no-sweep' : ''}`}
            style={mainStyle}
          >
            {mainText}
          </div>
          {subText && <div className="dl-sub">{subText}</div>}
        </div>
      </div>
    </div>
  );
};
