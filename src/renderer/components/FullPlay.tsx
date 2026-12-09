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
import { FP_EQ_PRESETS, fpEqToProEq, proEqToFpEq } from '../../shared/audioSettings';
import { useUI } from '../state/UIContext';
import {
  ChevDownIcon,
  CloseIcon,
  formatDurationMs,
  HeartIcon,
  ModeIcon,
  MoreVIcon,
  NextSolidIcon,
  PauseIcon,
  PlayIcon,
  PrevSolidIcon,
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
  const { sources } = useSourcesSnapshot();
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
  const permissionSource = player.error?.action === 'grantPermission'
    ? sources.find((source) => source.id === player.error?.targetId && source.pendingOrigins.length > 0)
    : undefined;

  const [volOpen, setVolOpen] = useState(false);
  const [eqOpen, setEqOpen] = useState(false);
  const [draggingPct, setDraggingPct] = useState<number | null>(null);
  const lyricsBoxRef = useRef<HTMLDivElement | null>(null);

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

  const activeLyricIdx = useMemo(
    () => lyrics.playId === position.playId ? activeLyricIndex(lyrics.lines, position.positionMs + lyrics.offsetMs) : -1,
    [lyrics.lines, lyrics.playId, position.playId, position.positionMs, lyrics.offsetMs]
  );

  // Smoothly scroll current lyric line to 22% anchor when fullPlay is open and line changes
  useEffect(() => {
    if (!ui.fullPlay || activeLyricIdx < 0) return;
    const box = lyricsBoxRef.current;
    if (!box) return;
    const target = box.querySelector<HTMLElement>(`[data-lrc-idx="${activeLyricIdx}"]`);
    if (!target) return;
    const top = Math.max(0, target.offsetTop - box.clientHeight * 0.22);
    if (typeof box.scrollTo === 'function') {
      box.scrollTo({ top, behavior: settings.lrcAnim && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'smooth' : 'instant' });
    } else {
      box.scrollTop = top;
    }
  }, [activeLyricIdx, ui.fullPlay, ui.fpPure, lyrics.playId, settings.lrcAnim]);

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
      className={`fullplay ${ui.fullPlay ? '' : 'closed'} ${settings.visBgMotion && ui.fullPlay ? 'fp-motion' : ''}`}
      aria-label="全屏沉浸播放"
      aria-hidden={!ui.fullPlay}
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
      <div className="fp-bg-vignette" />
      {settings.visAudioSpectrum && ui.fullPlay && <LiveSpectrum />}

      <div className="fp-top">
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
              className={`fp-btn ic ${ui.fpTrans ? 'on' : ''}`}
              style={hasTranslation ? undefined : { opacity: 0.48 }}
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
              onClick={() => void client.app.toggleDesktopLyric()}
              title="桌面歌词"
              aria-label="桌面歌词"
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
          {ui.fpStyle === 'vinyl' ? (
            <div
              className="vinyl-stage"
              role="button"
              tabIndex={0}
              aria-label={isPlaying ? '暂停播放' : '开始播放'}
              onClick={() => void client.player.togglePlay()}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void client.player.togglePlay();
              }}
            >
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
                <circle cx="342" cy="64" r="23" fill="#27272a" stroke="rgba(255,255,255,0.18)" />
                <g className={`vinyl-arm ${isPlaying ? '' : 'paused'}`}>
                  <path
                    d="M342 64 L328 192 C325 218 308 233 294 262"
                    stroke="#e4e4e7"
                    strokeWidth="5.2"
                    strokeLinecap="round"
                  />
                  <circle cx="342" cy="64" r="9.5" fill="#f4f4f5" />
                  <g transform="translate(294 262) rotate(26)">
                    <rect
                      x="-8"
                      y="2"
                      width="16"
                      height="26"
                      rx="4"
                      fill="#27272a"
                      stroke="rgba(255,255,255,0.28)"
                    />
                    <circle cx="0" cy="23" r="2" fill="#fff" />
                  </g>
                </g>
              </svg>
            </div>
          ) : (
            <div
              className={`fp-cover ${isPlaying ? '' : 'paused'}`}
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
          )}

          <div className="fp-meta">
            <div style={{ minWidth: 0, flex: 1 }}>
              <div className="ellipsis fp-title">{track?.title || '未在播放'}</div>
              <div className="ellipsis fp-artist">
                {track
                  ? !track.album || track.album.trim() === track.title.trim()
                    ? track.artistText
                    : `${track.artistText} · ${track.album}`
                  : '选择曲目开始播放'}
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
              <span id="fp-cur-time">{formatDurationMs(displayPosMs)}</span>
              <span className="fp-q-badge">
                {player.status === 'resolving'
                  ? '解析音源中…'
                  : player.status === 'loading'
                    ? '加载音频中…'
                    : player.status === 'buffering'
                      ? '缓冲中…'
                      : seekable
                        ? qualityDisplayLabel(player.quality || track?.qualityBadge)
                        : '流媒体不可拖动'}
              </span>
              <span style={{ textAlign: 'right' }}>{formatDurationMs(durationMs)}</span>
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
              <PrevSolidIcon size={24} />
            </button>
            <button
              type="button"
              className="fp-play"
              onClick={() => void client.player.togglePlay()}
              aria-label={isPlaying ? '暂停' : '播放'}
            >
              {isPlaying ? <PauseIcon size={36} /> : <PlayIcon size={36} />}
            </button>
            <button
              type="button"
              className="fp-ctrl-icon fp-step"
              onClick={() => void client.player.next()}
              title="下一首"
              aria-label="下一首"
            >
              <NextSolidIcon size={24} />
            </button>
            <div className="fp-vol-wrap">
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
                {permissionSource && (
                  <button
                    type="button"
                    className="btn primary"
                    onClick={() => ui.openModal({ kind: 'sourcePermission', sourceId: permissionSource.id })}
                  >
                    确认音源域名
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
              {lyrics.lines.map((line, idx) => {
                const stateCls =
                  idx === activeLyricIdx
                    ? 'now'
                    : Math.abs(idx - activeLyricIdx) === 1
                      ? 'near'
                      : '';
                return (
                  <div
                    key={`${line.startMs}-${idx}`}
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
                      <TimedLyric line={line} positionMs={position.positionMs + lyrics.offsetMs} enabled={idx === activeLyricIdx && settings.lrcWordByWord} />
                    </div>
                    {ui.fpTrans && line.translation && (
                      <div className="fp-lrc-trans">{line.translation}</div>
                    )}
                  </div>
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
              <PrevSolidIcon size={17} />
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
              <NextSolidIcon size={17} />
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

function LiveSpectrum() {
  const client = useDesktopClient();
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const sync = () => void client.audio.setSpectrum(document.visibilityState !== 'hidden');
    const unsubscribe = client.subscribe('audio.spectrum', (bins) => {
      const context = canvas.current?.getContext('2d');
      if (!context) return;
      const { width, height } = context.canvas;
      context.clearRect(0, 0, width, height);
      context.fillStyle = '#ffffff';
      for (let i = 0; i < bins.length; i++) {
        const bar = Math.max(1, bins[i] / 255 * height);
        context.fillRect(i * width / bins.length, height - bar, width / bins.length - 3, bar);
      }
    });
    document.addEventListener('visibilitychange', sync);
    sync();
    return () => { unsubscribe(); document.removeEventListener('visibilitychange', sync); void client.audio.setSpectrum(false); };
  }, [client]);
  return <canvas ref={canvas} className="fp-live-spectrum" width={320} height={66} aria-hidden="true" />;
}
