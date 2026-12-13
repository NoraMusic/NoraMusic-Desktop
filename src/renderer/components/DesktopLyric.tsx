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
  const [hovered, setHovered] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const toolbarRef = useRef<HTMLDivElement | null>(null);
  const unlockRef = useRef<HTMLButtonElement | null>(null);
  const textColRef = useRef<HTMLDivElement | null>(null);
  const interactiveRef = useRef(false);
  const hoveredRef = useRef(false);
  const draggingWinRef = useRef(false);
  const dragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);

  const visible = standalone || winState.desktopLyricVisible;
  const locked = winState.desktopLyricLocked;
  const isPlaying = player.status === 'playing';
  const track = player.track;

  // Dynamic click-through on transparent areas around standalone Electron desktop lyrics
  useEffect(() => {
    if (!standalone || !visible) return;

    const applyInteractive = (next: boolean, allowWhenLocked = false) => {
      if (interactiveRef.current === next) return;
      interactiveRef.current = next;
      void client.app.setDesktopLyricInteractive?.(next, allowWhenLocked);
    };

    const applyHovered = (next: boolean) => {
      if (hoveredRef.current === next) return;
      hoveredRef.current = next;
      setHovered(next);
    };

    // Start click-through on transparent background until cursor enters actual lyric/control area
    interactiveRef.current = false;
    hoveredRef.current = false;
    setHovered(false);
    void client.app.setDesktopLyricInteractive?.(false, false);

    const inRect = (rect: DOMRect | undefined, x: number, y: number, pad = 6) =>
      Boolean(rect && rect.width > 0 && rect.height > 0
        && x >= rect.left - pad && x <= rect.right + pad
        && y >= rect.top - pad && y <= rect.bottom + pad);

    const inBridge = (topRect: DOMRect | undefined, bottomRect: DOMRect | undefined, x: number, y: number) => {
      if (!topRect || !bottomRect || topRect.width <= 0 || bottomRect.width <= 0) return false;
      const left = Math.min(topRect.left, bottomRect.left) - 6;
      const right = Math.max(topRect.right, bottomRect.right) + 6;
      const top = topRect.bottom - 2;
      const bottom = bottomRect.top + 6;
      return x >= left && x <= right && y >= top && y <= bottom;
    };

    const onPointerMove = (ev: MouseEvent) => {
      if (draggingWinRef.current) return;
      const x = ev.clientX;
      const y = ev.clientY;
      const textRect = textColRef.current?.getBoundingClientRect();

      if (locked) {
        // When locked: lyric text stays 100% click-through; hovering lyrics reveals frameless Unlock button,
        // and ONLY hovering directly over the Unlock button temporarily accepts clicks to unlock!
        const unlockRect = unlockRef.current?.getBoundingClientRect();
        const overText = inRect(textRect, x, y, 8);
        const overUnlock = hoveredRef.current && inRect(unlockRect, x, y, 6);
        const overBridge = hoveredRef.current && inBridge(unlockRect, textRect, x, y);
        applyHovered(overText || overUnlock || overBridge);
        applyInteractive(overUnlock, true);
        return;
      }

      const barRect = toolbarRef.current?.getBoundingClientRect();
      const overText = inRect(textRect, x, y, 8);
      const overBar = inRect(barRect, x, y, 8);
      const overBridge = hoveredRef.current && inBridge(barRect, textRect, x, y);
      const active = overText || overBar || overBridge;
      applyHovered(active);
      applyInteractive(active, false);
    };

    const onLeave = () => {
      if (draggingWinRef.current) return;
      applyHovered(false);
      applyInteractive(false, false);
    };

    window.addEventListener('mousemove', onPointerMove, { passive: true });
    document.documentElement.addEventListener('mouseleave', onLeave);
    window.addEventListener('blur', onLeave);
    return () => {
      window.removeEventListener('mousemove', onPointerMove);
      document.documentElement.removeEventListener('mouseleave', onLeave);
      window.removeEventListener('blur', onLeave);
    };
  }, [standalone, visible, locked, client]);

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
    if (locked || e.button !== 0) return;

    if (standalone) {
      e.preventDefault();
      draggingWinRef.current = true;
      interactiveRef.current = true;
      void client.app.setDesktopLyricInteractive?.(true);
      void client.app.dragDesktopLyric?.({ phase: 'start' });

      const startScreenX = e.screenX;
      const startScreenY = e.screenY;
      let rafId = 0;
      let latestDx = 0;
      let latestDy = 0;

      const onMove = (ev: MouseEvent) => {
        latestDx = ev.screenX - startScreenX;
        latestDy = ev.screenY - startScreenY;
        if (!rafId) {
          rafId = window.requestAnimationFrame(() => {
            rafId = 0;
            void client.app.dragDesktopLyric?.({ phase: 'move', dx: latestDx, dy: latestDy });
          });
        }
      };

      const finish = () => {
        if (rafId) {
          window.cancelAnimationFrame(rafId);
          rafId = 0;
        }
        draggingWinRef.current = false;
        void client.app.dragDesktopLyric?.({ phase: 'end' });
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', finish);
        window.removeEventListener('blur', finish);
      };

      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', finish);
      window.addEventListener('blur', finish);
      return;
    }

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
    hovered ? 'dl-hovered' : '',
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

  const textColStyle: React.CSSProperties | undefined = undefined;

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
      <button
        ref={unlockRef}
        type="button"
        className="dl-unlock-pill"
        onClick={() => void client.app.setDesktopLyricLocked(false)}
        title="解锁桌面歌词 (Ctrl+Alt+U)"
        aria-label="解锁桌面歌词"
      >
        <UnlockIcon size={13} />
        <span>解锁</span>
      </button>

      <div ref={toolbarRef} className="dl-toolbar" inert={locked}>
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
        <button
          type="button"
          className="dl-tbtn"
          onClick={() => {
            if (standalone) void client.app.dragDesktopLyric?.({ phase: 'center' });
            else setPos(null);
          }}
          title="恢复底部水平居中"
          aria-label="桌面歌词居中"
        >
          <svg
            width="12"
            height="12"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <line x1="12" y1="3" x2="12" y2="21" />
            <polyline points="8 8 4 12 8 16" />
            <polyline points="16 8 20 12 16 16" />
          </svg>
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
        onDoubleClick={() => {
          if (nextLine && player.playId && position.seekable) {
            void client.player.seek({
              playId: player.playId,
              positionMs: Math.max(0, nextLine.startMs - lyrics.offsetMs),
            });
          }
        }}
      >
        <div ref={textColRef} className="dl-text-col" style={textColStyle} onMouseDown={startDrag}>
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
