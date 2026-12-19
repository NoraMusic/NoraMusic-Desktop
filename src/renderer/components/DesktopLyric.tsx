import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  useDesktopClient,
  useDesktopSettings,
  useLyricsTimeline,
  usePlaybackPosition,
  usePlayerSnapshot,
  useWindowState,
} from '../client';
import { activeLyricIndex } from '../../shared/lyrics';
import { TimedLyric } from './TimedLyric';

const FONT_MIN = 18;
const FONT_MAX = 32;
const ALPHA_MIN = 25;
const ALPHA_MAX = 92;
const OFFSET_MIN = -2000;
const OFFSET_MAX = 2000;
const OFFSET_STEP = 100;

export interface DesktopLyricProps {
  standalone?: boolean;
}

const PrevIcon: React.FC = () => (
  <svg width="13.5" height="13.5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <rect x="4" y="5" width="2.4" height="14" rx="1.2" />
    <path d="M18.6 5.8a1.1 1.1 0 0 0-1.66-.95L8.2 10.65a1.55 1.55 0 0 0 0 2.7l8.74 5.8a1.1 1.1 0 0 0 1.66-.95V5.8Z" />
  </svg>
);

const PlaySolidIcon: React.FC = () => (
  <svg width="13.5" height="13.5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path d="M7.5 4.86a1.3 1.3 0 0 1 1.98-1.11l10.6 6.46a1.5 1.5 0 0 1 0 2.58l-10.6 6.46A1.3 1.3 0 0 1 7.5 18.14V4.86Z" />
  </svg>
);

const PauseSolidIcon: React.FC = () => (
  <svg width="13.5" height="13.5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <rect x="6" y="4.5" width="4.4" height="15" rx="1.5" />
    <rect x="13.6" y="4.5" width="4.4" height="15" rx="1.5" />
  </svg>
);

const NextIcon: React.FC = () => (
  <svg width="13.5" height="13.5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <rect x="17.6" y="5" width="2.4" height="14" rx="1.2" />
    <path d="M5.4 5.8a1.1 1.1 0 0 1 1.66-.95l8.74 5.8a1.55 1.55 0 0 1 0 2.7l-8.74 5.8a1.1 1.1 0 0 1-1.66-.95V5.8Z" />
  </svg>
);

const LockStrokeIcon: React.FC = () => (
  <svg
    width="13.5"
    height="13.5"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <rect x="5" y="11" width="14" height="10" rx="2.5" />
    <path d="M8.5 11V7.5a3.5 3.5 0 0 1 7 0V11" />
  </svg>
);

const UnlockStrokeIcon: React.FC = () => (
  <svg
    width="13"
    height="13"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <rect x="5" y="11" width="14" height="10" rx="2.5" />
    <path d="M8.5 11V7.5a3.5 3.5 0 0 1 6.6-1.6" />
  </svg>
);

const SlidersStrokeIcon: React.FC = () => (
  <svg
    width="13.5"
    height="13.5"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <line x1="4" y1="7" x2="20" y2="7" />
    <circle cx="9" cy="7" r="2.2" fill="rgba(20, 22, 28, 0.9)" />
    <line x1="4" y1="17" x2="20" y2="17" />
    <circle cx="15" cy="17" r="2.2" fill="rgba(20, 22, 28, 0.9)" />
  </svg>
);

const CloseStrokeIcon: React.FC = () => (
  <svg
    width="13.5"
    height="13.5"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <line x1="6" y1="6" x2="18" y2="18" />
    <line x1="18" y1="6" x2="6" y2="18" />
  </svg>
);

function formatOffset(ms: number): string {
  if (ms === 0) return '0 ms';
  return `${ms > 0 ? '+' : ''}${ms} ms`;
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
  const [settingsOpen, setSettingsOpen] = useState(false);

  const rootRef = useRef<HTMLDivElement | null>(null);
  const subtitleBarRef = useRef<HTMLDivElement | null>(null);
  const hoverBarRef = useRef<HTMLDivElement | null>(null);
  const unlockBtnRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const settingsBtnRef = useRef<HTMLButtonElement | null>(null);

  const interactiveRef = useRef(false);
  const hoveredRef = useRef(false);
  const settingsOpenRef = useRef(false);
  const draggingWinRef = useRef(false);
  const dragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);

  settingsOpenRef.current = settingsOpen;

  const visible = standalone || winState.desktopLyricVisible;
  const locked = winState.desktopLyricLocked;
  const isPlaying = player.status === 'playing';
  const track = player.track;

  // Immediately close popover & hover when locked
  useEffect(() => {
    if (!locked) return;
    setSettingsOpen(false);
    setHovered(false);
    hoveredRef.current = false;
    interactiveRef.current = false;
    if (standalone) {
      void client.app.setDesktopLyricInteractive?.(false, false);
    }
  }, [locked, standalone, client]);

  // Close settings popover on outside click or Escape
  useEffect(() => {
    if (!settingsOpen) return;

    const onPointerDown = (ev: MouseEvent) => {
      const target = ev.target as Node | null;
      if (!target) return;
      if (popoverRef.current?.contains(target)) return;
      if (settingsBtnRef.current?.contains(target)) return;
      setSettingsOpen(false);
    };

    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') setSettingsOpen(false);
    };

    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [settingsOpen]);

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

    // Start click-through on transparent background until cursor enters subtitle bar / controls
    if (!settingsOpenRef.current) {
      interactiveRef.current = false;
      hoveredRef.current = false;
      setHovered(false);
      void client.app.setDesktopLyricInteractive?.(false, false);
    }

    const inRect = (rect: DOMRect | undefined, x: number, y: number, pad = 6) =>
      Boolean(
        rect &&
          rect.width > 0 &&
          rect.height > 0 &&
          x >= rect.left - pad &&
          x <= rect.right + pad &&
          y >= rect.top - pad &&
          y <= rect.bottom + pad
      );

    const inBridge = (topRect: DOMRect | undefined, bottomRect: DOMRect | undefined, x: number, y: number) => {
      if (!topRect || !bottomRect || topRect.width <= 0 || bottomRect.width <= 0) return false;
      const left = Math.min(topRect.left, bottomRect.left) - 8;
      const right = Math.max(topRect.right, bottomRect.right) + 8;
      const top = topRect.bottom - 2;
      const bottom = bottomRect.top + 8;
      return x >= left && x <= right && y >= top && y <= bottom;
    };

    const onPointerMove = (ev: MouseEvent) => {
      if (draggingWinRef.current) return;
      const x = ev.clientX;
      const y = ev.clientY;

      const subRect = subtitleBarRef.current?.getBoundingClientRect();

      if (locked) {
        // Locked state: subtitle bar stays 100% click-through; hovering reveals a minimal Unlock pill
        // and ONLY hovering directly over the Unlock pill temporarily accepts clicks to unlock.
        const unlockRect = unlockBtnRef.current?.getBoundingClientRect();
        const overSub = inRect(subRect, x, y, 4);
        const overUnlock = hoveredRef.current && inRect(unlockRect, x, y, 6);
        const overBridge = hoveredRef.current && inBridge(unlockRect, subRect, x, y);
        applyHovered(overSub || overUnlock || overBridge);
        applyInteractive(overUnlock, true);
        return;
      }

      const barRect = hoverBarRef.current?.getBoundingClientRect();
      const popRect = settingsOpenRef.current ? popoverRef.current?.getBoundingClientRect() : undefined;

      const overSub = inRect(subRect, x, y, 4);
      const overBar = (hoveredRef.current || settingsOpenRef.current) && inRect(barRect, x, y, 6);
      const overSubBarBridge = (hoveredRef.current || settingsOpenRef.current) && inBridge(barRect, subRect, x, y);
      const overPop = settingsOpenRef.current && inRect(popRect, x, y, 6);
      const overPopBridge = settingsOpenRef.current && inBridge(popRect, barRect, x, y);

      const active = overSub || overBar || overSubBarBridge || overPop || overPopBridge;
      applyHovered(active || settingsOpenRef.current);
      applyInteractive(active, false);
    };

    const onLeave = () => {
      if (draggingWinRef.current) return;
      if (!settingsOpenRef.current) {
        applyHovered(false);
        applyInteractive(false, false);
      } else {
        applyInteractive(false, false);
      }
    };

    const onBlur = () => {
      if (draggingWinRef.current) return;
      setSettingsOpen(false);
      applyHovered(false);
      applyInteractive(false, false);
    };

    window.addEventListener('mousemove', onPointerMove, { passive: true });
    document.documentElement.addEventListener('mouseleave', onLeave);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('mousemove', onPointerMove);
      document.documentElement.removeEventListener('mouseleave', onLeave);
      window.removeEventListener('blur', onBlur);
    };
  }, [standalone, visible, locked, client]);

  // Clamp dragged position on window resize (in-app overlay preview mode)
  useEffect(() => {
    if (standalone || !pos) return;
    const onResize = () => {
      const box = rootRef.current;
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

  const isSingleLine = settings.dlSubMode === 'none';
  const isWordSweep = settings.lrcWordByWord;
  const isFrameless = settings.dlStyle === 'float';
  const fontSize = Math.max(FONT_MIN, Math.min(FONT_MAX, Math.round(settings.dlFontSize || 24)));
  const bgAlphaPct = Math.max(ALPHA_MIN, Math.min(ALPHA_MAX, Math.round(settings.dlBgAlpha ?? 74)));
  const offsetMs = Math.max(OFFSET_MIN, Math.min(OFFSET_MAX, Math.round(settings.lyricOffsetMs ?? 0)));

  const mainText = currentLine ? currentLine.text : track ? track.title : 'NoraMusic 桌面歌词';
  const subText = isSingleLine
    ? ''
    : !currentLine
      ? nextLine?.text || ''
      : currentLine.translation || nextLine?.text || '';

  const trackLabel = track
    ? `${track.title}${track.artistText ? ` — ${track.artistText}` : ''}`
    : '未在播放';

  const startDrag = (e: React.MouseEvent) => {
    if (locked || e.button !== 0) return;

    if (standalone) {
      e.preventDefault();
      draggingWinRef.current = true;
      interactiveRef.current = true;
      void client.app.setDesktopLyricInteractive?.(true, false);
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

    const box = rootRef.current;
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

  const handleLock = () => {
    setSettingsOpen(false);
    setHovered(false);
    void client.app.setDesktopLyricLocked(true);
  };

  const setLineMode = (single: boolean) => {
    void client.settings.patch({
      dlSubMode: single ? 'none' : 'next',
      lrcDoubleLine: !single,
      lrcShowTrans: !single,
    });
  };

  const setSweepMode = (wordByWord: boolean) => {
    void client.settings.patch({ lrcWordByWord: wordByWord });
  };

  const setBarStyle = (frameless: boolean) => {
    void client.settings.patch({ dlStyle: frameless ? 'float' : 'glass' });
  };

  const setFontSize = (next: number) => {
    const clamped = Math.max(FONT_MIN, Math.min(FONT_MAX, Math.round(next)));
    void client.settings.patch({ dlFontSize: clamped, lrcSize: clamped });
  };

  const setBgAlpha = (next: number) => {
    const clamped = Math.max(ALPHA_MIN, Math.min(ALPHA_MAX, Math.round(next)));
    void client.settings.patch({ dlBgAlpha: clamped });
  };

  const stepOffset = (delta: number) => {
    const next = Math.max(OFFSET_MIN, Math.min(OFFSET_MAX, offsetMs + delta));
    void client.settings.patch({ lyricOffsetMs: next });
  };

  const fontPct = ((fontSize - FONT_MIN) / (FONT_MAX - FONT_MIN)) * 100;
  const alphaPct = ((bgAlphaPct - ALPHA_MIN) / (ALPHA_MAX - ALPHA_MIN)) * 100;

  const alignCls =
    settings.dlAlign === 'left'
      ? 'align-left'
      : settings.dlAlign === 'right'
        ? 'align-right'
        : '';

  const rootClasses = [
    'lx-lyric-root',
    isFrameless ? 'style-float' : 'style-glass',
    isSingleLine ? 'single-line' : 'double-line',
    isWordSweep ? 'sweep-word' : 'sweep-line',
    locked ? 'locked' : '',
    hovered ? 'lx-hovered' : '',
    settingsOpen && !locked ? 'lx-popover-open' : '',
    alignCls,
    pos ? 'dragged' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const rootStyle = {
    '--bar-alpha': (bgAlphaPct / 100).toFixed(2),
    '--lx-font-size': `${fontSize}px`,
    ...(pos ? { left: `${pos.x}px`, top: `${pos.y}px`, bottom: 'auto' } : {}),
  } as React.CSSProperties;

  return (
    <div
      ref={rootRef}
      id="desktop-lyric"
      className={rootClasses}
      style={rootStyle}
      role="region"
      aria-label="桌面歌词"
    >
      <div className="lx-anchor">
        {/* Minimalist Unlock Pill shown on hover while locked (subtitle bar itself stays 100% click-through) */}
        {locked && (
          <button
            ref={unlockBtnRef}
            type="button"
            className="lx-unlock-pill"
            onClick={() => void client.app.setDesktopLyricLocked(false)}
            title="解锁桌面歌词 (Ctrl+Alt+U)"
            aria-label="解锁桌面歌词"
          >
            <UnlockStrokeIcon />
            <span>解锁</span>
          </button>
        )}

        {/* Level-1 Floating Capsule Hover Bar (positioned 8px above subtitle bar) */}
        <div
          ref={hoverBarRef}
          className="lx-hover-bar"
          role="toolbar"
          aria-label="桌面歌词控制栏"
          aria-hidden={locked || undefined}
          inert={locked}
        >
          <span className="lx-track-info" title={trackLabel}>
            {trackLabel}
          </span>

          <span className="lx-sep" aria-hidden="true" />

          <button
            type="button"
            className="lx-icon-btn"
            onClick={() => void client.player.previous()}
            title="上一首"
            aria-label="上一首"
          >
            <PrevIcon />
          </button>
          <button
            type="button"
            className="lx-icon-btn"
            onClick={() => void client.player.togglePlay()}
            title={isPlaying ? '暂停' : '播放'}
            aria-label={isPlaying ? '暂停' : '播放'}
          >
            {isPlaying ? <PauseSolidIcon /> : <PlaySolidIcon />}
          </button>
          <button
            type="button"
            className="lx-icon-btn"
            onClick={() => void client.player.next()}
            title="下一首"
            aria-label="下一首"
          >
            <NextIcon />
          </button>

          <span className="lx-sep" aria-hidden="true" />

          <button
            type="button"
            className="lx-icon-btn"
            onClick={handleLock}
            title="锁定穿透 (Ctrl+Alt+U 解锁)"
            aria-label="锁定穿透"
          >
            <LockStrokeIcon />
          </button>
          <button
            ref={settingsBtnRef}
            type="button"
            className={`lx-icon-btn ${settingsOpen ? 'active' : ''}`}
            onClick={() => setSettingsOpen((prev) => !prev)}
            title="外观设置"
            aria-label="外观设置"
            aria-expanded={settingsOpen}
            aria-haspopup="dialog"
          >
            <SlidersStrokeIcon />
          </button>
          <button
            type="button"
            className="lx-icon-btn danger"
            onClick={() => void client.app.toggleDesktopLyric(false)}
            title="关闭桌面歌词"
            aria-label="关闭桌面歌词"
          >
            <CloseStrokeIcon />
          </button>

          {/* Level-2 Appearance Settings Popover (anchored above right edge of hover bar) */}
          {settingsOpen && !locked && (
            <div
              ref={popoverRef}
              className="lx-popover"
              role="dialog"
              aria-label="桌面歌词外观设置"
            >
              <div className="lx-pop-row">
                <span className="lx-pop-label">显示行数</span>
                <div className="lx-seg" role="group" aria-label="显示行数">
                  <button
                    type="button"
                    className={`lx-seg-btn ${!isSingleLine ? 'active' : ''}`}
                    aria-pressed={!isSingleLine}
                    onClick={() => setLineMode(false)}
                  >
                    双行
                  </button>
                  <button
                    type="button"
                    className={`lx-seg-btn ${isSingleLine ? 'active' : ''}`}
                    aria-pressed={isSingleLine}
                    onClick={() => setLineMode(true)}
                  >
                    单行
                  </button>
                </div>
              </div>

              <div className="lx-pop-row">
                <span className="lx-pop-label">扫词动效</span>
                <div className="lx-seg" role="group" aria-label="扫词动效">
                  <button
                    type="button"
                    className={`lx-seg-btn ${isWordSweep ? 'active' : ''}`}
                    aria-pressed={isWordSweep}
                    onClick={() => setSweepMode(true)}
                  >
                    逐字柔光
                  </button>
                  <button
                    type="button"
                    className={`lx-seg-btn ${!isWordSweep ? 'active' : ''}`}
                    aria-pressed={!isWordSweep}
                    onClick={() => setSweepMode(false)}
                  >
                    整行高亮
                  </button>
                </div>
              </div>

              <div className="lx-pop-row">
                <span className="lx-pop-label">底框样式</span>
                <div className="lx-seg" role="group" aria-label="底框样式">
                  <button
                    type="button"
                    className={`lx-seg-btn ${!isFrameless ? 'active' : ''}`}
                    aria-pressed={!isFrameless}
                    onClick={() => setBarStyle(false)}
                  >
                    磨砂黑条
                  </button>
                  <button
                    type="button"
                    className={`lx-seg-btn ${isFrameless ? 'active' : ''}`}
                    aria-pressed={isFrameless}
                    onClick={() => setBarStyle(true)}
                  >
                    纯无框
                  </button>
                </div>
              </div>

              <div className="lx-pop-divider" aria-hidden="true" />

              <div className="lx-pop-row">
                <span className="lx-pop-label">字号大小</span>
                <div className="lx-slider-wrap">
                  <div className="lx-slider-track">
                    <div className="lx-slider-fill" style={{ width: `${fontPct}%` }} />
                  </div>
                  <div className="lx-slider-thumb" style={{ left: `${fontPct}%` }} />
                  <input
                    type="range"
                    className="lx-slider-input"
                    min={FONT_MIN}
                    max={FONT_MAX}
                    step={1}
                    value={fontSize}
                    aria-label="字号大小"
                    onChange={(e) => setFontSize(Number(e.target.value))}
                  />
                </div>
                <span className="lx-pop-val">{fontSize}px</span>
              </div>

              <div className="lx-pop-row">
                <span className="lx-pop-label">背景浓淡</span>
                <div className="lx-slider-wrap">
                  <div className="lx-slider-track">
                    <div className="lx-slider-fill" style={{ width: `${alphaPct}%` }} />
                  </div>
                  <div className="lx-slider-thumb" style={{ left: `${alphaPct}%` }} />
                  <input
                    type="range"
                    className="lx-slider-input"
                    min={ALPHA_MIN}
                    max={ALPHA_MAX}
                    step={1}
                    value={bgAlphaPct}
                    aria-label="背景浓淡"
                    onChange={(e) => setBgAlpha(Number(e.target.value))}
                  />
                </div>
                <span className="lx-pop-val">{bgAlphaPct}%</span>
              </div>

              <div className="lx-pop-row">
                <span className="lx-pop-label">歌词偏移</span>
                <div className="lx-stepper" role="group" aria-label="歌词偏移">
                  <button
                    type="button"
                    className="lx-step-btn"
                    disabled={offsetMs <= OFFSET_MIN}
                    onClick={() => stepOffset(-OFFSET_STEP)}
                    aria-label="歌词提前 100 毫秒"
                  >
                    −
                  </button>
                  <span className="lx-step-val">{formatOffset(offsetMs)}</span>
                  <button
                    type="button"
                    className="lx-step-btn"
                    disabled={offsetMs >= OFFSET_MAX}
                    onClick={() => stepOffset(OFFSET_STEP)}
                    aria-label="歌词延后 100 毫秒"
                  >
                    +
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Bottom Subtitle Bar (Idle Body — absolute screen Y stays completely stationary) */}
        <div
          ref={subtitleBarRef}
          className="lx-subtitle-bar"
          onMouseDown={startDrag}
          onDoubleClick={() => {
            if (!locked && nextLine && player.playId && position.seekable) {
              void client.player.seek({
                playId: player.playId,
                positionMs: Math.max(0, nextLine.startMs - lyrics.offsetMs),
              });
            }
          }}
        >
          <div
            key={`${lyrics.playId}-${displayIdx}`}
            className={`lx-main-line ${settings.lrcAnim ? 'lyric-enter' : ''}`}
          >
            {currentLine ? (
              <TimedLyric
                line={currentLine}
                nextStartMs={nextLine?.startMs}
                positionMs={lyricPosition}
                playing={isPlaying}
                enabled={isWordSweep}
              />
            ) : (
              mainText
            )}
          </div>
          {!isSingleLine && subText && (
            <div className="lx-sub-line">{subText}</div>
          )}
        </div>
      </div>
    </div>
  );
};
