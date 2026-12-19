import React, { useEffect, useMemo, useRef, useState } from 'react';
import { activeLyricIndex } from '../../shared/lyrics';
import { TimedLyric } from './TimedLyric';
import type { PlayMode } from '../../shared';
import {
  useDesktopClient,
  useDesktopSettings,
  useLibrarySnapshot,
  useLyricsTimeline,
  usePlaybackPosition,
  usePlayerSnapshot,
  useSourcesSnapshot,
  useWindowState,
} from '../client';
import { useNavigation } from '../state/NavigationContext';
import { permissionSource, sourcePermissionModal } from '../state/sourceSelection';
import { FP_EQ_PRESETS, fpEqToProEq, proEqToFpEq } from '../../shared/audioSettings';
import { useUI } from '../state/UIContext';
import {
  ChevDownIcon,
  CloseIcon,
  formatDurationMs,
  HeartIcon,
  ModeIcon,
  MoreVIcon,
  NextLineIcon,
  PauseIcon,
  PlayIcon,
  PrevLineIcon,
  qualityDisplayLabel,
  QueueIcon,
  VolumeIcon,
} from './Icons';

const MODE_ORDER: PlayMode[] = ['sequential', 'shuffle', 'repeatOne'];

const FP_EQ_BANDS = ['60Hz', '230Hz', '910Hz', '4kHz', '14kHz'];

function buildFpEqSvg(vals: number[]) {
  const w = 310;
  const h = 54;
  const padX = 24;
  const padY = 10;
  const step = (w - padX * 2) / (vals.length - 1);
  const pts = vals.map((v, i) => ({
    x: padX + i * step,
    y: h / 2 - (Math.max(-6, Math.min(6, v)) / 6) * (h / 2 - padY),
  }));
  let d = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i += 1) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(pts.length - 1, i + 2)];
    d += ` C ${(p1.x + (p2.x - p0.x) / 6).toFixed(1)} ${(p1.y + (p2.y - p0.y) / 6).toFixed(1)}, ${(p2.x - (p3.x - p1.x) / 6).toFixed(1)} ${(p2.y - (p3.y - p1.y) / 6).toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
  }
  const area = `${d} L ${pts[pts.length - 1].x.toFixed(1)} ${h} L ${pts[0].x.toFixed(1)} ${h} Z`;
  return (
    <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden="true">
      <defs>
        <linearGradient id="fpEqG" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#ffffff" stopOpacity="0.22" />
          <stop offset="100%" stopColor="#ffffff" stopOpacity="0" />
        </linearGradient>
      </defs>
      <line
        x1="0"
        y1={h / 2}
        x2={w}
        y2={h / 2}
        stroke="rgba(255,255,255,0.12)"
        strokeDasharray="3 4"
      />
      <path d={area} fill="url(#fpEqG)" />
      <path d={d} fill="none" stroke="rgba(255,255,255,0.92)" strokeWidth="2" strokeLinecap="round" />
      {pts.map((p, idx) => (
        <circle key={idx} cx={p.x} cy={p.y} r="2.8" fill="#ffffff" />
      ))}
    </svg>
  );
}

export const FullPlay: React.FC = () => {
  const client = useDesktopClient();
  const settings = useDesktopSettings();
  const player = usePlayerSnapshot();
  const position = usePlaybackPosition();
  const lyrics = useLyricsTimeline();
  const library = useLibrarySnapshot();
  const sources = useSourcesSnapshot();
  const winState = useWindowState();
  const nav = useNavigation();
  const fpEqVals = proEqToFpEq(settings.proEqVals);
  const applyFpEqPreset = (name: string) => void client.settings.patch({ proEqOn: name !== '默认', proEqVals: fpEqToProEq(FP_EQ_PRESETS[name]), fpEqPreset: name, proEqPreset: name === '默认' ? 'Flat (原声)' : name });
  const setFpEqBand = (index: number, value: number) => {
    const proEqVals = [...settings.proEqVals];
    proEqVals.splice(index * 2, 2, value * 2, value * 2);
    void client.settings.patch({ proEqOn: true, proEqVals, proEqPreset: '自定义', fpEqPreset: '' });
  };
  const ui = useUI();
  const sourceToAuthorize = permissionSource(sources, player.error, player.track);

  const [volOpen, setVolOpen] = useState(false);
  const [eqOpen, setEqOpen] = useState(false);
  const [chromeIdle, setChromeIdle] = useState(false);
  const [draggingPct, setDraggingPct] = useState<number | null>(null);
  const lyricsBoxRef = useRef<HTMLDivElement | null>(null);
  const idleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const track = player.track;
  const isPlaying = player.status === 'playing';
  const isFav = track ? library.favoriteTrackIds.includes(track.id) : false;
  const durationMs = position.durationMs ?? player.durationMs;
  const seekable = position.seekable && durationMs !== null && durationMs > 0;

  const actualPct =
    durationMs && durationMs > 0
      ? Math.max(0, Math.min(100, (position.positionMs / durationMs) * 100))
      : 0;
  const displayPct = draggingPct !== null ? draggingPct : actualPct;
  const displayPosMs =
    draggingPct !== null && durationMs
      ? Math.round((draggingPct / 100) * durationMs)
      : position.positionMs;

  const hasTranslation = useMemo(
    () => lyrics.lines.some((l) => Boolean(l.translation && l.translation.trim())),
    [lyrics.lines]
  );

  const syncedPosMs = position.positionMs + lyrics.offsetMs;
  const activeLyricIdx = useMemo(
    () => lyrics.playId === position.playId ? activeLyricIndex(lyrics.lines, syncedPosMs) : -1,
    [lyrics.lines, lyrics.playId, position.playId, syncedPosMs]
  );

  // During an interlude (activeLyricIdx === -1), anchor around the last passed line so lyrics never all blur out
  const anchorLyricIdx = useMemo(() => {
    if (activeLyricIdx >= 0) return activeLyricIdx;
    if (lyrics.playId !== position.playId || lyrics.lines.length === 0) return -1;
    let last = -1;
    for (let i = 0; i < lyrics.lines.length; i += 1) {
      if (lyrics.lines[i].startMs <= syncedPosMs) last = i;
      else break;
    }
    return last;
  }, [activeLyricIdx, lyrics.lines, lyrics.playId, position.playId, syncedPosMs]);

  const inInterlude =
    lyrics.playId === position.playId &&
    lyrics.lines.length > 0 &&
    activeLyricIdx === -1 &&
    (anchorLyricIdx < 0 || anchorLyricIdx < lyrics.lines.length - 1);

  const bumpChromeActivity = () => {
    setChromeIdle(false);
    if (idleTimerRef.current) clearTimeout(idleTimerRef.current);
    if (!ui.fullPlay || !isPlaying || eqOpen || volOpen || ui.queueOpen) return;
    idleTimerRef.current = setTimeout(() => setChromeIdle(true), 3600);
  };

  useEffect(() => {
    if (!ui.fullPlay || !isPlaying || eqOpen || volOpen || ui.queueOpen) {
      setChromeIdle(false);
      if (idleTimerRef.current) clearTimeout(idleTimerRef.current);
      return;
    }
    idleTimerRef.current = setTimeout(() => setChromeIdle(true), 3600);
    return () => {
      if (idleTimerRef.current) clearTimeout(idleTimerRef.current);
    };
  }, [ui.fullPlay, isPlaying, eqOpen, volOpen, ui.queueOpen]);

  // Smoothly scroll current lyric line to 26% anchor when fullPlay is open and line changes
  useEffect(() => {
    const scrollIdx = anchorLyricIdx >= 0 ? anchorLyricIdx : 0;
    if (!ui.fullPlay || lyrics.lines.length === 0) return;
    const box = lyricsBoxRef.current;
    if (!box) return;
    const target = box.querySelector<HTMLElement>(`[data-lrc-idx="${scrollIdx}"]`);
    if (!target) return;
    const top = Math.max(0, target.offsetTop - box.clientHeight * 0.38);
    if (typeof box.scrollTo === 'function') {
      box.scrollTo({ top, behavior: settings.lrcAnim && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'smooth' : 'instant' });
    } else {
      box.scrollTop = top;
    }
  }, [anchorLyricIdx, ui.fullPlay, ui.fpPure, lyrics.playId, lyrics.lines.length, settings.lrcAnim]);

  const handleCommitSeek = async (pct: number) => {
    setDraggingPct(null);
    if (!player.playId || !durationMs || !seekable) return;
    const res = await client.player.seek({
      playId: player.playId,
      positionMs: Math.round((pct / 100) * durationMs),
    });
    if (!res.ok) ui.showToast(res.error.message);
  };

  const handleSeekToLine = async (startMs: number) => {
    if (!player.playId || !seekable) {
      ui.showToast(player.unseekableReason || '当前音频流不支持点击歌词跳转');
      return;
    }
    const targetMs = Math.max(0, startMs - lyrics.offsetMs);
    await client.player.seek({ playId: player.playId, positionMs: targetMs });
  };

  const handleCycleMode = async () => {
    const nextMode = MODE_ORDER[(MODE_ORDER.indexOf(player.mode) + 1) % MODE_ORDER.length];
    await client.player.setMode({ mode: nextMode });
  };

  const handleToggleFav = async () => {
    if (!track) return;
    await client.library.setFavorite({ key: track.key, favorite: !isFav });
  };

  const effectiveVol = player.muted ? 0 : player.volume;

  return (
    <section
      id="fullplay"
      className={`fullplay ${ui.fullPlay ? '' : 'closed'} ${settings.visBgMotion && ui.fullPlay ? 'fp-motion' : ''} ${chromeIdle ? 'fp-chrome-idle' : ''}`}
      aria-label="全屏沉浸播放"
      aria-hidden={!ui.fullPlay}
      onMouseMove={bumpChromeActivity}
      onPointerDown={bumpChromeActivity}
      onClick={() => {
        setVolOpen(false);
        setEqOpen(false);
      }}
    >
      <img
        className="fp-bg-img"
        src={track?.artwork.url || '/assets/desktop/cover-1.jpg'}
        alt=""
      />
      <img
        className="fp-bg-orb"
        src={track?.artwork.url || '/assets/desktop/cover-1.jpg'}
        alt=""
        aria-hidden="true"
      />
      <img
        className="fp-bg-orb-2"
        src={track?.artwork.url || '/assets/desktop/cover-1.jpg'}
        alt=""
        aria-hidden="true"
      />
      <div className="fp-bg-vignette" />
      <div className="fp-bg-grain" aria-hidden="true" />
      {settings.visAudioSpectrum && ui.fullPlay && <LiveSpectrum playing={isPlaying} />}

      <div className="fp-top" onMouseEnter={() => setChromeIdle(false)}>
        <button
          type="button"
          className="fp-close-btn"
          onClick={() => ui.setFullPlay(false)}
          title="收起全屏播放"
          aria-label="收起全屏播放"
        >
          <ChevDownIcon size={17} />
        </button>

        <div className="fp-top-right">
          <div
            className={`fp-seg ${ui.fpPure ? 'hidden' : ''}`}
            style={{ '--fp-idx': ui.fpStyle === 'vinyl' ? 1 : 0 } as React.CSSProperties}
            role="tablist"
            aria-label="视觉模式"
          >
            <span className="fp-seg-droplet" aria-hidden="true" />
            <button
              type="button"
              role="tab"
              aria-selected={ui.fpStyle === 'cover'}
              className={`fp-seg-btn ${ui.fpStyle === 'cover' ? 'on' : ''}`}
              onClick={() => ui.setFpStyle('cover')}
            >
              封面
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={ui.fpStyle === 'vinyl'}
              className={`fp-seg-btn ${ui.fpStyle === 'vinyl' ? 'on' : ''}`}
              onClick={() => ui.setFpStyle('vinyl')}
            >
              黑胶
            </button>
          </div>

          <div className="fp-glass-pill">
            <button
              type="button"
              className={`fp-btn ic ${ui.fpTrans && hasTranslation ? 'on' : ''} ${!hasTranslation ? 'muted' : ''}`}
              onClick={() => {
                const next = !ui.fpTrans;
                ui.setFpTrans(next);
                if (next && !hasTranslation) ui.showToast('当前歌曲暂无双语译文');
              }}
              title="显示翻译"
              aria-label="显示翻译"
            >
              译
            </button>
            <button
              type="button"
              className={`fp-btn ic ${winState.desktopLyricVisible ? 'on' : ''}`}
              onClick={() => {
                if (winState.desktopLyricLocked) void client.app.setDesktopLyricLocked(false);
                else void client.app.toggleDesktopLyric();
              }}
              onContextMenu={(e) => {
                if (!winState.desktopLyricVisible) return;
                e.preventDefault();
                void client.app.setDesktopLyricLocked(!winState.desktopLyricLocked);
              }}
              title={winState.desktopLyricLocked ? '解锁桌面歌词（点击或右键解锁 · Ctrl+Alt+U）' : '桌面歌词（右键锁定/解锁穿透）'}
              aria-label={winState.desktopLyricLocked ? '解锁桌面歌词' : '桌面歌词'}
            >
              词
            </button>
            <button
              type="button"
              className={`fp-btn ${ui.fpPure ? 'on' : ''}`}
              onClick={() => ui.setFpPure(!ui.fpPure)}
              title="纯净歌词模式"
            >
              纯净
            </button>
            <span className="fp-pill-sep" aria-hidden="true" />
            <button
              type="button"
              className={`fp-btn ${eqOpen ? 'on' : ''}`}
              onClick={(e) => {
                e.stopPropagation();
                const next = !eqOpen;
                setEqOpen(next);
                if (next && ui.queueOpen) ui.setQueueOpen(false);
              }}
              title="均衡器"
            >
              EQ
            </button>
            <button
              type="button"
              className={`fp-btn ic ${ui.queueOpen ? 'on' : ''}`}
              onClick={(e) => {
                e.stopPropagation();
                if (!ui.queueOpen) setEqOpen(false);
                ui.toggleQueue();
              }}
              title="待播清单"
              aria-label="待播清单"
            >
              <QueueIcon size={14} />
            </button>
          </div>
        </div>
      </div>

      <div
        className={`eq-popover ${eqOpen ? '' : 'hidden'}`}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <strong style={{ fontSize: 13.5, fontWeight: 600 }}>均衡器（同步 10 段 EQ）</strong>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <button
              type="button"
              className="fp-btn"
              style={{ height: 24, padding: '0 8px', fontSize: 11.5 }}
              onClick={() => applyFpEqPreset('默认')}
            >
              重置
            </button>
            <button
              type="button"
              className="ic-btn"
              style={{ width: 26, height: 26, color: 'rgba(255,255,255,0.8)' }}
              onClick={() => setEqOpen(false)}
              aria-label="关闭均衡器"
            >
              <CloseIcon size={14} />
            </button>
          </div>
        </div>
        <div className="eq-presets-row">
          {Object.keys(FP_EQ_PRESETS).map((k) => (
            <button
              key={k}
              type="button"
              className={`eq-preset-pill ${settings.fpEqPreset === k ? 'active' : ''}`}
              onClick={() => applyFpEqPreset(k)}
            >
              {k}
            </button>
          ))}
        </div>
        <div className="eq-mini-curve">{buildFpEqSvg(fpEqVals)}</div>
        <div className="eq-sliders">
          {FP_EQ_BANDS.map((band, idx) => {
            const v = fpEqVals[idx] || 0;
            return (
              <div key={band} className="eq-col mono">
                <span className="eq-db">{(v > 0 ? '+' : '') + v}dB</span>
                <input
                  type="range"
                  className="fp-eq-slider"
                  min={-6}
                  max={6}
                  step={1}
                  value={v}
                  aria-label={`${band} 增益`}
                  onChange={(e) => setFpEqBand(idx, Number(e.target.value))}
                />
                <span>{band}</span>
              </div>
            );
          })}
        </div>
      </div>

      <div className={`fp-body ${ui.fpPure ? 'pure' : ''}`}>
        <div className="fp-left">
          <div className="fp-stage">
            {ui.fpStyle === 'vinyl' ? (
              <div
                className={`vinyl-stage ${isPlaying ? 'playing' : 'paused'}`}
                role="button"
                tabIndex={0}
                aria-label={isPlaying ? '暂停播放' : '开始播放'}
                onClick={() => void client.player.togglePlay()}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void client.player.togglePlay();
                }}
              >
                {/* Dynamic Album-Art Luminous Aura & Rotating Halo Corona */}
                <div className="vinyl-aura" aria-hidden="true">
                  <img
                    className="vinyl-aura-img"
                    src={track?.artwork.url || '/assets/desktop/cover-1.jpg'}
                    alt=""
                  />
                  <div className="vinyl-aura-corona" />
                </div>
                <div className="vinyl-platter">
                  <div className={`vinyl-disc ${isPlaying ? '' : 'paused'}`}>
                    <div className="vinyl-label">
                      <img
                        className="img-fill"
                        src={track?.artwork.url || '/assets/desktop/cover-1.jpg'}
                        alt=""
                      />
                    </div>
                    <div className="vinyl-spindle" />
                  </div>
                  <div className="vinyl-sheen" />
                </div>
                <svg className="vinyl-arm-svg" viewBox="0 0 396 388" fill="none" aria-hidden="true">
                  <defs>
                    <radialGradient id="vinylPivotOuter" cx="35%" cy="30%" r="70%">
                      <stop offset="0%" stopColor="#52525b" />
                      <stop offset="55%" stopColor="#27272a" />
                      <stop offset="100%" stopColor="#121215" />
                    </radialGradient>
                    <radialGradient id="vinylPivotInner" cx="35%" cy="30%" r="70%">
                      <stop offset="0%" stopColor="#f4f4f5" />
                      <stop offset="50%" stopColor="#a1a1aa" />
                      <stop offset="100%" stopColor="#52525b" />
                    </radialGradient>
                    <linearGradient id="vinylArmMetal" x1="342" y1="64" x2="292" y2="264" gradientUnits="userSpaceOnUse">
                      <stop offset="0%" stopColor="#e4e4e7" />
                      <stop offset="42%" stopColor="#a1a1aa" />
                      <stop offset="76%" stopColor="#d4d4d8" />
                      <stop offset="100%" stopColor="#71717a" />
                    </linearGradient>
                    <linearGradient id="vinylHeadShell" x1="-9" y1="0" x2="9" y2="30" gradientUnits="userSpaceOnUse">
                      <stop offset="0%" stopColor="#3f3f46" />
                      <stop offset="55%" stopColor="#1f1f23" />
                      <stop offset="100%" stopColor="#09090b" />
                    </linearGradient>
                  </defs>
                  {/* Pivot Base */}
                  <circle cx="342" cy="64" r="24" fill="url(#vinylPivotOuter)" stroke="rgba(255,255,255,0.18)" strokeWidth="1" />
                  <circle cx="342" cy="64" r="16" fill="none" stroke="rgba(255,255,255,0.12)" strokeWidth="1" />
                  <g className={`vinyl-arm ${isPlaying ? '' : 'paused'}`}>
                    {/* Counterweight tail */}
                    <line x1="344" y1="42" x2="342" y2="64" stroke="#71717a" strokeWidth="7" strokeLinecap="round" />
                    <rect x="336" y="34" width="14" height="10" rx="3" fill="#27272a" stroke="rgba(255,255,255,0.2)" strokeWidth="0.8" />
                    {/* Tonearm Metallic Tube */}
                    <path
                      d="M342 64 L328 192 C325 218 308 234 294 262"
                      stroke="url(#vinylArmMetal)"
                      strokeWidth="5.4"
                      strokeLinecap="round"
                    />
                    {/* Specular highlight edge */}
                    <path
                      d="M340.5 68 L326.8 192 C324 216 307.5 232 294.5 258"
                      stroke="rgba(255,255,255,0.45)"
                      strokeWidth="1.2"
                      strokeLinecap="round"
                    />
                    {/* Center Pivot Cap */}
                    <circle cx="342" cy="64" r="9.5" fill="url(#vinylPivotInner)" stroke="rgba(255,255,255,0.35)" strokeWidth="0.8" />
                    <circle cx="342" cy="64" r="3" fill="#27272a" />
                    {/* Headshell & Stylus Cartridge */}
                    <g transform="translate(294 262) rotate(26)">
                      <rect
                        x="-8.5"
                        y="1"
                        width="17"
                        height="29"
                        rx="4.5"
                        fill="url(#vinylHeadShell)"
                        stroke="rgba(255,255,255,0.24)"
                        strokeWidth="0.9"
                      />
                      <line x1="-5" y1="8" x2="5" y2="8" stroke="rgba(255,255,255,0.18)" strokeWidth="1.2" strokeLinecap="round" />
                      <rect x="-3.5" y="19" width="7" height="7" rx="1.5" fill="#d4d4d8" />
                      <circle cx="0" cy="24" r="1.4" fill="#e83b48" />
                    </g>
                  </g>
                </svg>
              </div>
            ) : (
              <div className={`fp-cover-wrap ${isPlaying ? 'playing' : 'paused'}`}>
                <div className="fp-cover-aura" aria-hidden="true">
                  <img
                    className="fp-cover-aura-img"
                    src={track?.artwork.url || '/assets/desktop/cover-1.jpg'}
                    alt=""
                  />
                </div>
                <div
                  className={`fp-cover ${isPlaying ? 'playing' : 'paused'}`}
                  role="button"
                  tabIndex={0}
                  aria-label={isPlaying ? '暂停播放' : '开始播放'}
                  onClick={() => void client.player.togglePlay()}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void client.player.togglePlay();
                  }}
                >
                  <img
                    className="img-fill"
                    src={track?.artwork.url || '/assets/desktop/cover-1.jpg'}
                    alt=""
                  />
                </div>
              </div>
            )}
          </div>

          <div className="fp-meta">
            <div style={{ minWidth: 0, flex: 1 }}>
              <div className="ellipsis fp-title">{track?.title || '未在播放'}</div>
              <div className="fp-artist-row">
                <span className="ellipsis fp-artist">
                  {track
                    ? !track.album || track.album.trim() === track.title.trim()
                      ? track.artistText
                      : `${track.artistText} · ${track.album}`
                    : '选择曲目开始播放'}
                </span>
                {track && (
                  <span className="fp-q-badge">
                    {qualityDisplayLabel(player.quality || track.qualityBadge)}
                  </span>
                )}
              </div>
            </div>
            <div className="fp-meta-actions">
              <button
                type="button"
                className={`fp-heart ${isFav ? 'liked' : ''}`}
                onClick={() => void handleToggleFav()}
                title="收藏"
                aria-label="收藏"
                aria-pressed={isFav}
              >
                <HeartIcon size={20} filled={isFav} />
              </button>
              {track && (
                <button
                  type="button"
                  className="fp-more"
                  onClick={(e) => ui.openTrackContextMenu(e, track)}
                  title="更多操作"
                  aria-label="更多操作"
                >
                  <MoreVIcon size={18} />
                </button>
              )}
            </div>
          </div>

          <div className="fp-prog">
            <div
              className={`scrub-wrap ${!seekable ? 'unseekable' : ''}`}
              data-active={draggingPct !== null ? 'true' : undefined}
            >
              <div className="scrub-track">
                <div
                  id="fp-scrub-fill"
                  className="scrub-fill"
                  style={{ width: `${displayPct.toFixed(2)}%` }}
                />
              </div>
              <div
                id="fp-scrub-thumb"
                className="scrub-thumb"
                style={{ left: `${displayPct.toFixed(2)}%` }}
              />
              <input
                id="fp-prog-range"
                className="scrub-input"
                type="range"
                min={0}
                max={100}
                step={0.1}
                disabled={!seekable}
                value={Number(displayPct.toFixed(1))}
                aria-label="全屏播放进度"
                onPointerDown={() => {
                  if (seekable) setDraggingPct(actualPct);
                }}
                onChange={(e) => {
                  if (!seekable) return;
                  const pct = Number(e.target.value);
                  if (draggingPct !== null) setDraggingPct(pct);
                  else void handleCommitSeek(pct);
                }}
                onPointerUp={(e) => {
                  if (draggingPct !== null) void handleCommitSeek(Number(e.currentTarget.value));
                }}
                onPointerCancel={() => setDraggingPct(null)}
              />
            </div>
            <div className="fp-time-row">
              <span id="fp-cur-time" className="mono">{formatDurationMs(displayPosMs)}</span>
              {(player.status === 'resolving' ||
                player.status === 'loading' ||
                player.status === 'buffering' ||
                !seekable) && (
                <span className="fp-status-note">
                  {player.status === 'resolving'
                    ? '解析音源中…'
                    : player.status === 'loading'
                      ? '加载音频中…'
                      : player.status === 'buffering'
                        ? '缓冲中…'
                        : '流媒体不可拖动'}
                </span>
              )}
              <span className="mono" style={{ textAlign: 'right' }}>{formatDurationMs(durationMs)}</span>
            </div>
          </div>

          <div className="fp-controls">
            <button
              type="button"
              id="fp-mode-btn"
              className="fp-ctrl-icon fp-edge-l"
              onClick={() => void handleCycleMode()}
              title="播放模式"
              aria-label="播放模式"
            >
              <ModeIcon mode={player.mode} size={19} />
            </button>
            <button
              type="button"
              className="fp-ctrl-icon fp-step"
              onClick={() => void client.player.previous()}
              title="上一首"
              aria-label="上一首"
            >
              <PrevLineIcon size={23} />
            </button>
            <button
              type="button"
              className="fp-play"
              onClick={() => void client.player.togglePlay()}
              aria-label={isPlaying ? '暂停' : '播放'}
            >
              {isPlaying ? <PauseIcon size={22} /> : <PlayIcon size={22} />}
            </button>
            <button
              type="button"
              className="fp-ctrl-icon fp-step"
              onClick={() => void client.player.next()}
              title="下一首"
              aria-label="下一首"
            >
              <NextLineIcon size={23} />
            </button>
            <div
              className="fp-vol-wrap"
              onMouseEnter={() => setVolOpen(true)}
              onMouseLeave={() => setVolOpen(false)}
            >
              <button
                type="button"
                id="fp-vol-btn"
                className="fp-ctrl-icon"
                onClick={(e) => {
                  e.stopPropagation();
                  setVolOpen((v) => !v);
                }}
                title="音量"
                aria-label="音量"
              >
                <VolumeIcon volume={player.volume} muted={player.muted} size={19} />
              </button>
              <div
                id="fp-vol-popover"
                className={`fp-vol-popover ${volOpen ? '' : 'hidden'}`}
                onClick={(e) => e.stopPropagation()}
              >
                <input
                  id="fp-vol-range"
                  className="fp-vol-range"
                  type="range"
                  min={0}
                  max={100}
                  value={effectiveVol}
                  aria-label="音量调节"
                  onChange={(e) =>
                    void client.player.setVolume({ volume: Number(e.target.value) })
                  }
                />
              </div>
            </div>
          </div>
        </div>

        <div ref={lyricsBoxRef} className={`fp-lyrics ${settings.lrcAnim ? '' : 'lyric-static'}`} aria-label="同步歌词">
          {player.error && (
            <div className="fp-lyric-empty" role="alert">
              <strong>播放受阻</strong>
              <div>{player.error.message}</div>
              <div style={{ display: 'flex', gap: 8, marginTop: 6 }}>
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
                  <button
                    type="button"
                    className="btn primary"
                    onClick={() => {
                      ui.setFullPlay(false);
                      nav.openSettingsTab('sources');
                    }}
                  >
                    前往音乐源设置
                  </button>
                )}
                {player.error.retryable && (
                  <button
                    type="button"
                    className="btn"
                    onClick={() => void client.player.retryCurrent()}
                  >
                    重新解析播放
                  </button>
                )}
              </div>
            </div>
          )}
          {!player.error && lyrics.lines.length === 0 && (
            <div className="fp-lyric-empty">
              <strong>暂无时间轴歌词</strong>
              <div>当前曲目为纯音乐或尚未匹配到同目录 LRC / 内嵌标签 / 曲库歌词。</div>
              <span style={{ fontSize: 12, opacity: 0.72 }}>
                歌词来源优先级：手动关联 → 同名 LRC → 内嵌标签 → 曲库提供
              </span>
            </div>
          )}
          {lyrics.lines.length > 0 && (
            <>
              <div className="fp-lyric-offset-bar">
                <span className="mono">
                  偏移 {lyrics.offsetMs >= 0 ? `+${lyrics.offsetMs}` : lyrics.offsetMs}ms
                </span>
                <button
                  type="button"
                  onClick={() =>
                    void client.catalog.setLyricOffset({ offsetMs: lyrics.offsetMs - 200 })
                  }
                >
                  -0.2s
                </button>
                <button
                  type="button"
                  onClick={() => void client.catalog.setLyricOffset({ offsetMs: 0 })}
                >
                  归零
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void client.catalog.setLyricOffset({ offsetMs: lyrics.offsetMs + 200 })
                  }
                >
                  +0.2s
                </button>
              </div>
              {inInterlude && anchorLyricIdx < 0 && (
                <div className={`fp-interlude-dots ${isPlaying ? 'is-live' : ''}`} aria-hidden="true">
                  <i />
                  <i />
                  <i />
                </div>
              )}
              {lyrics.lines.map((line, idx) => {
                const dist = anchorLyricIdx >= 0 ? Math.abs(idx - anchorLyricIdx) : idx + 1;
                const stateCls =
                  idx === activeLyricIdx
                    ? 'now'
                    : dist === 0
                      ? 'near'
                      : dist === 1
                        ? 'near'
                        : dist === 2
                          ? 'mid'
                          : '';
                return (
                  <React.Fragment key={`${line.startMs}-${idx}`}>
                    <div
                      data-lrc-idx={idx}
                      className={`fp-lrc-line ${stateCls}`}
                      role="button"
                      tabIndex={0}
                      onClick={() => void handleSeekToLine(line.startMs)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') void handleSeekToLine(line.startMs);
                      }}
                    >
                      <div className={idx === activeLyricIdx ? (settings.visBounceLyric ? 'fp-lyric-bounce' : settings.lrcAnim ? 'lyric-enter' : undefined) : undefined}>
                        <TimedLyric
                          line={line}
                          nextStartMs={lyrics.lines[idx + 1]?.startMs}
                          positionMs={syncedPosMs}
                          playing={isPlaying}
                          enabled={idx === activeLyricIdx && settings.lrcWordByWord}
                        />
                      </div>
                      {ui.fpTrans && line.translation && (
                        <div className="fp-lrc-trans">{line.translation}</div>
                      )}
                    </div>
                    {inInterlude && idx === anchorLyricIdx && (
                      <div className={`fp-interlude-dots ${isPlaying ? 'is-live' : ''}`} aria-hidden="true">
                        <i />
                        <i />
                        <i />
                      </div>
                    )}
                  </React.Fragment>
                );
              })}
            </>
          )}
        </div>

        <div className="fp-pure-dock" aria-label="纯净模式播放控制">
          <div style={{ width: 38, height: 38, borderRadius: 8, overflow: 'hidden', flexShrink: 0 }}>
            <img
              className="img-fill"
              src={track?.artwork.url || '/assets/desktop/cover-1.jpg'}
              alt=""
            />
          </div>
          <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 4 }}>
            <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8 }}>
              <div className="ellipsis" style={{ fontSize: 13, fontWeight: 600, color: '#fff' }}>
                {track?.title || '未在播放'}{' '}
                <span style={{ fontWeight: 400, color: 'rgba(255,255,255,0.64)' }}>
                  — {track?.artistText || ''}
                </span>
              </div>
              <span
                className="mono"
                style={{ fontSize: 11, color: 'rgba(255,255,255,0.62)', flexShrink: 0 }}
              >
                {formatDurationMs(displayPosMs)} / {formatDurationMs(durationMs)}
              </span>
            </div>
            <div className="scrub-wrap" style={{ height: 12 }}>
              <div className="scrub-track" style={{ height: 4, background: 'rgba(255,255,255,0.18)' }}>
                <div
                  className="scrub-fill"
                  style={{ width: `${displayPct.toFixed(2)}%`, background: '#fff' }}
                />
              </div>
              <input
                className="scrub-input"
                type="range"
                min={0}
                max={100}
                step={0.1}
                disabled={!seekable}
                value={Number(displayPct.toFixed(1))}
                aria-label="纯净模式进度"
                onChange={(e) => void handleCommitSeek(Number(e.target.value))}
              />
            </div>
          </div>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
            <button
              type="button"
              className="fp-ctrl-icon"
              style={{ width: 32, height: 32 }}
              onClick={() => void client.player.previous()}
              aria-label="上一首"
            >
              <PrevLineIcon size={17} />
            </button>
            <button
              type="button"
              className="fp-ctrl-icon"
              style={{ width: 36, height: 36, color: '#fff', background: 'rgba(255,255,255,0.14)' }}
              onClick={() => void client.player.togglePlay()}
              aria-label={isPlaying ? '暂停' : '播放'}
            >
              {isPlaying ? <PauseIcon size={18} /> : <PlayIcon size={18} />}
            </button>
            <button
              type="button"
              className="fp-ctrl-icon"
              style={{ width: 32, height: 32 }}
              onClick={() => void client.player.next()}
              aria-label="下一首"
            >
              <NextLineIcon size={17} />
            </button>
            <button
              type="button"
              className={`fp-heart ${isFav ? 'liked' : ''}`}
              style={{ width: 30, height: 30 }}
              onClick={() => void handleToggleFav()}
              aria-label="收藏"
            >
              <HeartIcon size={16} filled={isFav} />
            </button>
          </div>
        </div>
      </div>
    </section>
  );
};

function drawRoundedBar(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
) {
  const r = Math.min(radius, width / 2, height);
  ctx.beginPath();
  ctx.moveTo(x, y + height);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.lineTo(x + width - r, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + r);
  ctx.lineTo(x + width, y + height);
  ctx.closePath();
  ctx.fill();
}

function LiveSpectrum({ playing }: { playing: boolean }) {
  const client = useDesktopClient();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const playingRef = useRef(playing);
  const targetRef = useRef<Float32Array>(new Float32Array(32));
  const currentRef = useRef<Float32Array>(new Float32Array(32));
  const wakeRef = useRef<() => void>(() => {});

  useEffect(() => {
    playingRef.current = playing;
    if (!playing) {
      targetRef.current.fill(0);
    }
    wakeRef.current();
  }, [playing]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let width = canvas.clientWidth || 640;
    let height = canvas.clientHeight || 60;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);
    let rafId = 0;
    let alive = true;
    const reducedMotion = Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);

    const resize = () => {
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = canvas.clientWidth || 640;
      height = canvas.clientHeight || 60;
      const nextW = Math.max(1, Math.round(width * dpr));
      const nextH = Math.max(1, Math.round(height * dpr));
      if (canvas.width !== nextW || canvas.height !== nextH) {
        canvas.width = nextW;
        canvas.height = nextH;
      }
    };

    const draw = () => {
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);

      const bins = currentRef.current;
      const half = bins.length;
      const totalBars = half * 2;
      const step = width / totalBars;
      const barW = Math.max(2, Math.min(5.5, step * 0.44));
      const xOffset = (step - barW) / 2;
      const maxBarH = Math.max(8, height - 4);
      const radius = barW / 2;

      const grad = ctx.createLinearGradient(0, 0, 0, height);
      grad.addColorStop(0, 'rgba(255, 255, 255, 0.06)');
      grad.addColorStop(0.55, 'rgba(255, 255, 255, 0.24)');
      grad.addColorStop(1, 'rgba(255, 255, 255, 0.44)');
      ctx.fillStyle = grad;

      for (let i = 0; i < half; i++) {
        const taper = 1 - (i / half) * 0.28;
        const level = bins[i] * taper;
        const barH = Math.max(2, level * maxBarH);
        const y = height - barH;
        const leftX = (half - 1 - i) * step + xOffset;
        const rightX = (half + i) * step + xOffset;
        drawRoundedBar(ctx, leftX, y, barW, barH, radius);
        drawRoundedBar(ctx, rightX, y, barW, barH, radius);
      }
    };

    const tick = () => {
      rafId = 0;
      if (!alive || document.visibilityState === 'hidden') return;
      const target = targetRef.current;
      const current = currentRef.current;
      let active = false;
      for (let i = 0; i < current.length; i++) {
        const t = playingRef.current ? target[i] : 0;
        const diff = t - current[i];
        if (Math.abs(diff) > 0.002) {
          current[i] += diff * (diff > 0 ? 0.36 : 0.14);
          active = true;
        } else {
          current[i] = t;
          if (t > 0.002) active = true;
        }
      }
      draw();
      if (active || playingRef.current) {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    const wake = () => {
      if (!alive || document.visibilityState === 'hidden') return;
      if (reducedMotion) {
        const target = targetRef.current;
        const current = currentRef.current;
        for (let i = 0; i < current.length; i++) {
          current[i] = playingRef.current ? target[i] : 0;
        }
        draw();
        return;
      }
      if (!rafId) rafId = window.requestAnimationFrame(tick);
    };
    wakeRef.current = wake;

    resize();
    const observer = typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(() => { resize(); draw(); })
      : null;
    observer?.observe(canvas);

    const sync = () => {
      const visible = document.visibilityState !== 'hidden';
      void client.audio.setSpectrum(visible);
      if (visible) wake();
      else if (rafId) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
    };

    const unsubscribe = client.subscribe('audio.spectrum', (bins) => {
      const target = targetRef.current;
      for (let i = 0; i < target.length; i++) {
        const raw = Math.max(0, Math.min(255, bins[i] ?? 0)) / 255;
        target[i] = playingRef.current ? Math.pow(raw, 1.15) : 0;
      }
      wake();
    });

    document.addEventListener('visibilitychange', sync);
    sync();

    return () => {
      alive = false;
      wakeRef.current = () => {};
      if (rafId) window.cancelAnimationFrame(rafId);
      observer?.disconnect();
      unsubscribe();
      document.removeEventListener('visibilitychange', sync);
      void client.audio.setSpectrum(false);
    };
  }, [client]);

  return <canvas ref={canvasRef} className="fp-live-spectrum" aria-hidden="true" />;
}
