import React, { useState } from 'react';
import type { Quality } from '../../../shared';
import {
  useDesktopClient,
  useDesktopSettings,
  usePlayerSnapshot,
  useQueueSnapshot,
} from '../../client';
import {
  OUTPUT_DEVICES,
  PRO_EQ_FREQS,
  PRO_EQ_PRESETS,
  usePreferences,
} from '../../state/PreferencesContext';
import { useUI } from '../../state/UIContext';
import { ChevDownIcon, PlayIcon, PlusIcon } from '../../components/Icons';

function buildProEqSvg(vals: number[]) {
  const w = 520;
  const h = 92;
  const padX = 24;
  const padY = 12;
  const step = (w - padX * 2) / (vals.length - 1);
  const pts = vals.map((v, i) => ({
    x: padX + i * step,
    y: h / 2 - (Math.max(-12, Math.min(12, v)) / 12) * (h / 2 - padY),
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
        <linearGradient id="proEqFill" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="var(--accent-vivid)" stopOpacity="0.28" />
          <stop offset="100%" stopColor="var(--accent-vivid)" stopOpacity="0" />
        </linearGradient>
      </defs>
      <line
        x1="0"
        y1={h / 2}
        x2={w}
        y2={h / 2}
        stroke="var(--hairline-strong)"
        strokeDasharray="4 4"
      />
      <path d={area} fill="url(#proEqFill)" />
      <path d={d} fill="none" stroke="var(--accent-vivid)" strokeWidth="2.2" strokeLinecap="round" />
      {pts.map((p, idx) => (
        <circle key={idx} cx={p.x} cy={p.y} r="3.4" fill="var(--accent-vivid)" />
      ))}
    </svg>
  );
}

function formatBalanceLabel(v: number): string {
  if (v === 0) return '居中 (0)';
  return v < 0 ? `偏左 ${Math.abs(v)}%` : `偏右 ${v}%`;
}

export const AudioSettingsPanel: React.FC = () => {
  const client = useDesktopClient();
  const settings = useDesktopSettings();
  const player = usePlayerSnapshot();
  const queue = useQueueSnapshot();
  const {
    prefs,
    patchPrefs,
    setProEqBand,
    applyProEqPreset,
    resetProEq,
    resetAllFx,
    toggleABDevice,
  } = usePreferences();
  const ui = useUI();
  const [dlnaScanning, setDlnaScanning] = useState(false);

  const scrollSec = (id: string) => {
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const outItems = OUTPUT_DEVICES.map((d) => ({ value: d, label: d }));
  const allPresets = { ...PRO_EQ_PRESETS, ...prefs.customEqPresets };
  const eqPresetItems = Object.keys(allPresets).map((k) => ({ value: k, label: k }));

  const activeTracks = [
    ...(player.track ? [player.track] : []),
    ...queue.upcoming.map((i) => i.track),
  ];
  const totalSec = Math.round(
    activeTracks.reduce((sum, t) => sum + ((t.durationMs ?? 240_000) / 1000), 0)
  );
  const totalMin = Math.floor(totalSec / 60);
  const remSec = totalSec % 60;
  const durText =
    totalMin >= 60 ? `${Math.floor(totalMin / 60)}小时${totalMin % 60}分` : `${totalMin}分${remSec}秒`;
  const artistCount = new Set(activeTracks.map((t) => t.artistText)).size;

  const qualityChoices: Array<{ value: Quality; label: string }> = [
    { value: '320k', label: '320k' },
    { value: 'flac', label: 'FLAC' },
    { value: 'flac24bit', label: 'Hi-Res' },
  ];

  const handleScanDlna = () => {
    if (dlnaScanning) return;
    setDlnaScanning(true);
    setTimeout(() => {
      setDlnaScanning(false);
      patchPrefs({
        dlnaDevices: [
          { id: 'dlna_1', name: '客厅 Apple TV 4K', meta: 'DLNA / AirPlay · 192.168.1.24' },
          { id: 'dlna_2', name: '书房 HomePod Stereo', meta: 'DLNA Renderer · 192.168.1.38' },
        ],
      });
      ui.showToast('已发现 2 台局域网投屏设备');
    }, 500);
  };

  const handleExportEq = () => {
    const payload = JSON.stringify(
      { preset: prefs.proEqPreset, bands: PRO_EQ_FREQS, values: prefs.proEqVals },
      null,
      2
    );
    try {
      const blob = new Blob([payload], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `noramusic-eq-${Date.now()}.json`;
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      // ignore
    }
    ui.showToast('已导出 10 段均衡器配置');
  };

  const handleExportPlaylist = () => {
    const payload = JSON.stringify(
      activeTracks.map((t) => ({ id: t.id, title: t.title, artist: t.artistText, album: t.album })),
      null,
      2
    );
    try {
      const blob = new Blob([payload], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `noramusic-queue-${Date.now()}.json`;
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      // ignore
    }
    ui.showToast(`已导出当前播放列表（${activeTracks.length} 首）`);
  };

  return (
    <>
      <div className="audio-toc" aria-label="本页快捷目录">
        <button type="button" className="audio-toc-pill" onClick={() => scrollSec('aud-output')}>
          输出与投屏
        </button>
        <button type="button" className="audio-toc-pill" onClick={() => scrollSec('aud-eq')}>
          均衡器
        </button>
        <button type="button" className="audio-toc-pill" onClick={() => scrollSec('aud-fx')}>
          高级音效
        </button>
        <button type="button" className="audio-toc-pill" onClick={() => scrollSec('aud-visual')}>
          播放画面
        </button>
        <button type="button" className="audio-toc-pill" onClick={() => scrollSec('aud-playlist')}>
          播放列表
        </button>
      </div>

      <section id="aud-output" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div>
          <div className="set-sec-head">
            <span className="set-group-title">音频输出</span>
            <span style={{ fontSize: 11.5, color: 'var(--text-3)' }}>点击设备切换 · 右侧试音</span>
          </div>
          <div className="set-card">
            {OUTPUT_DEVICES.map((dev) => {
              const isAct = prefs.outputDevice === dev;
              return (
                <div
                  key={dev}
                  className={`out-row ${isAct ? 'active' : ''}`}
                  onClick={() => {
                    patchPrefs({ outputDevice: dev });
                    ui.showToast(`输出设备已切换：${dev}`);
                  }}
                >
                  <div className="out-row-l">
                    <span className={`radio-dot ${isAct ? 'on' : ''}`} />
                    <span className="set-row-title ellipsis">{dev}</span>
                    {isAct && <span className="out-badge">当前使用</span>}
                  </div>
                  <button
                    type="button"
                    className="ic-btn"
                    style={{ width: 28, height: 28 }}
                    onClick={(e) => {
                      e.stopPropagation();
                      ui.showToast(`正在通过「${dev}」播放左右声道试音`);
                    }}
                    title="试音测试"
                    aria-label={`试音测试：${dev}`}
                  >
                    <PlayIcon size={12} />
                  </button>
                </div>
              );
            })}
          </div>
        </div>

        <div className="set-card">
          <div className="set-row">
            <div>
              <div className="set-row-title">流媒体优先音质</div>
              <div className="set-row-sub">按偏好上限与当前 LX 音源协商，本地文件始终无损直出</div>
            </div>
            <div className="seg-control">
              {qualityChoices.map((q) => (
                <button
                  key={q.value}
                  type="button"
                  className={`seg-tab ${settings.prefQuality === q.value ? 'active' : ''}`}
                  onClick={() => {
                    void client.settings.patch({ prefQuality: q.value });
                    ui.showToast(`流媒体优先音质已设为 ${q.label}`);
                  }}
                >
                  {q.label}
                </button>
              ))}
            </div>
          </div>

          <div className="set-row">
            <div>
              <div className="set-row-title">DLNA 投屏设备</div>
              <div className="set-row-sub">
                {dlnaScanning
                  ? '正在扫描局域网投屏设备…'
                  : prefs.dlnaDevices.length > 0
                    ? `已发现 ${prefs.dlnaDevices.length} 台设备`
                    : '未检测到 DLNA 投屏设备'}
              </div>
            </div>
            <button type="button" className="btn" onClick={handleScanDlna}>
              <span>{dlnaScanning ? '扫描中…' : '刷新设备'}</span>
            </button>
          </div>

          {prefs.dlnaDevices.map((d) => {
            const connected = prefs.dlnaSelected === d.id;
            return (
              <div
                key={d.id}
                className={`out-row ${connected ? 'active' : ''}`}
                onClick={() => {
                  const next = connected ? '' : d.id;
                  patchPrefs({ dlnaSelected: next });
                  ui.showToast(next ? `已投屏至 ${d.name}` : '已断开 DLNA 投屏');
                }}
              >
                <div className="out-row-l">
                  <span className={`radio-dot ${connected ? 'on' : ''}`} />
                  <div>
                    <div className="set-row-title">{d.name}</div>
                    <div className="set-row-sub mono">{d.meta}</div>
                  </div>
                </div>
                <span className="mini-tag">{connected ? '已连接' : '连接'}</span>
              </div>
            );
          })}
        </div>

        <div className="set-card">
          <div className="set-row" style={{ paddingBottom: 10 }}>
            <div>
              <div className="set-row-title">A/B 输出对比模式</div>
              <div className="set-row-sub">一键快速盲听切换两台音频输出设备</div>
            </div>
            <span className="mini-tag mono">当前：设备 {prefs.abActive}</span>
          </div>
          <div className="ab-grid">
            <div className="ab-field">
              <span className="ab-label">设备 A（主设备）</span>
              <button
                type="button"
                className="glass-select-btn"
                style={{ width: '100%' }}
                onClick={(e) => {
                  e.stopPropagation();
                  ui.openSelectMenu(e.currentTarget, outItems, prefs.abDeviceA, (v) => {
                    patchPrefs({
                      abDeviceA: v,
                      ...(prefs.abActive === 'A' ? { outputDevice: v } : {}),
                    });
                  });
                }}
              >
                <span className="ellipsis">{prefs.abDeviceA}</span>
                <ChevDownIcon size={12} />
              </button>
            </div>
            <div className="ab-field">
              <span className="ab-label">设备 B（对比设备）</span>
              <button
                type="button"
                className="glass-select-btn"
                style={{ width: '100%' }}
                onClick={(e) => {
                  e.stopPropagation();
                  ui.openSelectMenu(e.currentTarget, outItems, prefs.abDeviceB, (v) => {
                    patchPrefs({
                      abDeviceB: v,
                      ...(prefs.abActive === 'B' ? { outputDevice: v } : {}),
                    });
                  });
                }}
              >
                <span className="ellipsis">{prefs.abDeviceB}</span>
                <ChevDownIcon size={12} />
              </button>
            </div>
          </div>
          <div className="ab-switch-wrap">
            <button
              type="button"
              className="ab-switch-btn"
              onClick={() => {
                const res = toggleABDevice();
                ui.showToast(`已切换至设备 ${res.active}：${res.device}`);
              }}
            >
              <span>切换 A/B（当前：{prefs.abActive}）</span>
              <span className="ab-kbd mono">Alt+O</span>
            </button>
          </div>
        </div>
      </section>

      <section id="aud-eq">
        <div className="set-sec-head">
          <span className="set-group-title">音频均衡器</span>
          <span style={{ fontSize: 11.5, color: 'var(--text-3)' }}>与全屏播放 EQ 实时双向同步</span>
        </div>
        <div className="set-card">
          <div className="set-row">
            <div>
              <div className="set-row-title">全局均衡器 (Professional EQ)</div>
              <div className="set-row-sub">10 段参量调节，支持自定义预设与配置导入导出</div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <button
                type="button"
                className="set-text-btn"
                onClick={() => {
                  resetProEq();
                  ui.showToast('均衡器已重置为原声 Flat');
                }}
              >
                重置
              </button>
              <button
                type="button"
                role="switch"
                aria-checked={prefs.proEqOn}
                className={`switch ${prefs.proEqOn ? 'on' : ''}`}
                onClick={() => patchPrefs({ proEqOn: !prefs.proEqOn })}
              />
            </div>
          </div>

          <div className={`pro-eq-body ${prefs.proEqOn ? '' : 'off'}`}>
            <div className="pro-eq-canvas">
              <div className="pro-eq-db-marks mono">
                <span>+12</span>
                <span>0dB</span>
                <span>-12</span>
              </div>
              <div style={{ width: '100%', height: '100%' }}>{buildProEqSvg(prefs.proEqVals)}</div>
            </div>

            <div className="pro-eq-bar">
              <button
                type="button"
                className="glass-select-btn"
                style={{ minWidth: 168 }}
                onClick={(e) => {
                  e.stopPropagation();
                  ui.openSelectMenu(e.currentTarget, eqPresetItems, prefs.proEqPreset, (v) => {
                    applyProEqPreset(v);
                    ui.showToast(`已应用预设：${v}`);
                  });
                }}
              >
                <span className="ellipsis">{prefs.proEqPreset}</span>
                <ChevDownIcon size={12} />
              </button>
              <div className="pro-eq-acts">
                <button
                  type="button"
                  className="btn tinted"
                  onClick={() => ui.openModal({ kind: 'saveEqPreset' })}
                >
                  保存预设
                </button>
                <button type="button" className="btn" onClick={handleExportEq}>
                  导出配置
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    applyProEqPreset('流行现场');
                    ui.showToast('已导入并应用 EQ 预设配置');
                  }}
                >
                  导入配置
                </button>
              </div>
            </div>

            <div className="pro-eq-bands">
              {PRO_EQ_FREQS.map((freq, idx) => {
                const val = prefs.proEqVals[idx] || 0;
                return (
                  <div key={freq} className="pro-eq-col">
                    <input
                      type="range"
                      className="pro-eq-slider"
                      min={-12}
                      max={12}
                      step={0.5}
                      value={val}
                      aria-label={`${freq}Hz 增益`}
                      onChange={(e) => setProEqBand(idx, Number(e.target.value))}
                    />
                    <span className="pro-eq-freq mono">{freq}</span>
                    <span className="pro-eq-val mono">
                      {(val > 0 ? '+' : '') + val.toFixed(1)}dB
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </section>

      <section id="aud-fx">
        <div className="set-sec-head">
          <span className="set-group-title">高级音效处理</span>
          <button
            type="button"
            className="set-text-btn"
            onClick={() => {
              resetAllFx();
              ui.showToast('已重置全部高级音效');
            }}
          >
            重置全部
          </button>
        </div>
        <div className="fx-grid">
          <div className={`fx-card ${prefs.fxBassOn ? 'active' : ''}`}>
            <div className="fx-head">
              <span className="fx-title">低音增强 (Bass Boost)</span>
              <button
                type="button"
                role="switch"
                aria-checked={prefs.fxBassOn}
                className={`switch ${prefs.fxBassOn ? 'on' : ''}`}
                onClick={() => patchPrefs({ fxBassOn: !prefs.fxBassOn })}
              />
            </div>
            <div className="fx-body">
              <div className="fx-meta-row">
                <span>低频增益</span>
                <span className="mono">{prefs.fxBassGain}%</span>
              </div>
              <input
                type="range"
                className="fx-range"
                min={0}
                max={100}
                value={prefs.fxBassGain}
                aria-label="低频增益"
                onChange={(e) =>
                  patchPrefs({ fxBassGain: Number(e.target.value), fxBassOn: true })
                }
              />
              <div className="fx-seg">
                {(['轻度', '中度', '重度'] as const).map((lvl) => (
                  <button
                    key={lvl}
                    type="button"
                    className={`fx-seg-btn ${prefs.fxBassLevel === lvl ? 'active' : ''}`}
                    onClick={() =>
                      patchPrefs({
                        fxBassLevel: lvl,
                        fxBassOn: true,
                        fxBassGain: lvl === '轻度' ? 30 : lvl === '中度' ? 60 : 88,
                      })
                    }
                  >
                    {lvl}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className={`fx-card ${prefs.fxSurroundOn ? 'active' : ''}`}>
            <div className="fx-head">
              <span className="fx-title">环绕音效 (Surround)</span>
              <button
                type="button"
                role="switch"
                aria-checked={prefs.fxSurroundOn}
                className={`switch ${prefs.fxSurroundOn ? 'on' : ''}`}
                onClick={() =>
                  patchPrefs({
                    fxSurroundOn: !prefs.fxSurroundOn,
                    fxSurroundRoom:
                      !prefs.fxSurroundOn && prefs.fxSurroundRoom === '关闭'
                        ? '中厅堂'
                        : prefs.fxSurroundRoom,
                  })
                }
              />
            </div>
            <div className="fx-body">
              <div className="fx-meta-row">
                <span>环境模拟</span>
                <span>{prefs.fxSurroundRoom}</span>
              </div>
              <div className="fx-seg">
                {(['关闭', '小房间', '中厅堂', '大教堂'] as const).map((rm) => (
                  <button
                    key={rm}
                    type="button"
                    className={`fx-seg-btn ${prefs.fxSurroundRoom === rm ? 'active' : ''}`}
                    onClick={() =>
                      patchPrefs({ fxSurroundRoom: rm, fxSurroundOn: rm !== '关闭' })
                    }
                  >
                    {rm}
                  </button>
                ))}
              </div>
              <div className="fx-hint">模拟 5.1 / 7.1 虚拟声场与环境混响。</div>
            </div>
          </div>

          <div className={`fx-card ${prefs.fxBalanceOn ? 'active' : ''}`}>
            <div className="fx-head">
              <span className="fx-title">声道平衡 (Balance)</span>
              <button
                type="button"
                role="switch"
                aria-checked={prefs.fxBalanceOn}
                className={`switch ${prefs.fxBalanceOn ? 'on' : ''}`}
                onClick={() => patchPrefs({ fxBalanceOn: !prefs.fxBalanceOn })}
              />
            </div>
            <div className="fx-body">
              <div className="fx-meta-row">
                <span>L</span>
                <span style={{ color: 'var(--text-1)', fontWeight: 600 }}>
                  {formatBalanceLabel(prefs.fxBalanceVal)}
                </span>
                <span>R</span>
              </div>
              <input
                type="range"
                className="fx-range"
                min={-100}
                max={100}
                step={2}
                value={prefs.fxBalanceVal}
                aria-label="声道平衡"
                onChange={(e) =>
                  patchPrefs({ fxBalanceVal: Number(e.target.value), fxBalanceOn: true })
                }
              />
              <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                <button
                  type="button"
                  className="set-text-btn"
                  onClick={() => {
                    patchPrefs({ fxBalanceVal: 0 });
                    ui.showToast('声道已居中校准');
                  }}
                >
                  居中校准
                </button>
              </div>
            </div>
          </div>

          <div className={`fx-card ${prefs.fxLoudnessOn ? 'active' : ''}`}>
            <div className="fx-head">
              <span className="fx-title">响度均衡 (Loudness)</span>
              <button
                type="button"
                role="switch"
                aria-checked={prefs.fxLoudnessOn}
                className={`switch ${prefs.fxLoudnessOn ? 'on' : ''}`}
                onClick={() => patchPrefs({ fxLoudnessOn: !prefs.fxLoudnessOn })}
              />
            </div>
            <div className="fx-body">
              <div className="fx-meta-row">
                <span>归一化强度</span>
                <span>{prefs.fxLoudnessLevel}</span>
              </div>
              <div className="fx-seg">
                {(['轻度', '标准', '强力'] as const).map((lvl) => (
                  <button
                    key={lvl}
                    type="button"
                    className={`fx-seg-btn ${prefs.fxLoudnessLevel === lvl ? 'active' : ''}`}
                    onClick={() => patchPrefs({ fxLoudnessLevel: lvl, fxLoudnessOn: true })}
                  >
                    {lvl}
                  </button>
                ))}
              </div>
              <div className="fx-hint">拉平不同歌曲间响度差异；仅作用于本软件播放。</div>
            </div>
          </div>
        </div>
      </section>

      <section id="aud-visual">
        <div className="set-sec-head">
          <span className="set-group-title">播放画面与动效</span>
        </div>
        <div className="set-card">
          <div className="set-row">
            <div>
              <div className="set-row-title">跳动歌词</div>
              <div className="set-row-sub">使用弹簧引擎效果跳动歌词，占用更高的性能</div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={prefs.visBounceLyric}
              className={`switch ${prefs.visBounceLyric ? 'on' : ''}`}
              onClick={() => patchPrefs({ visBounceLyric: !prefs.visBounceLyric })}
            />
          </div>
          <div className="set-row">
            <div>
              <div className="set-row-title">背景动画</div>
              <div className="set-row-sub">启用布朗运动流光背景动画，占用更高的性能</div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={prefs.visBgMotion}
              className={`switch ${prefs.visBgMotion ? 'on' : ''}`}
              onClick={() => patchPrefs({ visBgMotion: !prefs.visBgMotion })}
            />
          </div>
          <div className="set-row">
            <div>
              <div className="set-row-title">音频可视化</div>
              <div className="set-row-sub">显示实时频谱 / 波形可视化，占用更高的性能</div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={prefs.visAudioSpectrum}
              className={`switch ${prefs.visAudioSpectrum ? 'on' : ''}`}
              onClick={() => patchPrefs({ visAudioSpectrum: !prefs.visAudioSpectrum })}
            />
          </div>
          <div className="set-row">
            <div>
              <div className="set-row-title">曲目无缝淡入淡出</div>
              <div className="set-row-sub">切歌时保持柔和过渡衔接</div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={settings.crossfade}
              className={`switch ${settings.crossfade ? 'on' : ''}`}
              onClick={() => void client.settings.patch({ crossfade: !settings.crossfade })}
            />
          </div>
        </div>
      </section>

      <section id="aud-playlist">
        <div className="set-sec-head">
          <span className="set-group-title">播放列表管理</span>
        </div>
        <div className="set-card">
          <div className="pl-stat-strip">
            <div className="pl-stat-cell">
              <span className="pl-stat-lbl">歌曲数量</span>
              <span className="pl-stat-val mono">{activeTracks.length} 首</span>
            </div>
            <div className="pl-stat-cell">
              <span className="pl-stat-lbl">总时长</span>
              <span className="pl-stat-val mono">{durText}</span>
            </div>
            <div className="pl-stat-cell">
              <span className="pl-stat-lbl">艺术家</span>
              <span className="pl-stat-val mono">{artistCount} 位</span>
            </div>
          </div>
          <div className="pl-mgr-bar">
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <button type="button" className="btn primary" onClick={handleExportPlaylist}>
                <span>导出播放列表</span>
              </button>
              <button
                type="button"
                className="btn"
                onClick={async () => {
                  await client.queue.refillRecommended();
                  ui.showToast('已导入推荐曲目到当前播放列表');
                }}
              >
                <PlusIcon size={13} />
                <span>导入播放列表</span>
              </button>
            </div>
            <button
              type="button"
              className="danger-btn"
              onClick={() => ui.openModal({ kind: 'confirmClearQueue' })}
            >
              清空播放列表
            </button>
          </div>
          <div className="pl-mgr-note">
            支持将当前播放列表导出为 JSON 备份；导入时自动与现有列表合并，清空前会弹出确认提示。
          </div>
        </div>
      </section>
    </>
  );
};
