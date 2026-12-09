import React, { useEffect, useState } from 'react';
import type { AudioOutputSnapshot, DesktopSettings, DlnaSnapshot, Quality, Result } from '../../../shared';
import {
  useDesktopClient,
  useDesktopSettings,
  usePlayerSnapshot,
  useQueueSnapshot,
} from '../../client';
import { DEFAULT_FX, PRO_EQ_FREQS, PRO_EQ_PRESETS } from '../../../shared/audioSettings';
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
  const ui = useUI();
  const [outputs, setOutputs] = useState<AudioOutputSnapshot>({ devices: [], activeDeviceId: '', ready: false, canSelect: false });
  const [dlna, setDlna] = useState<DlnaSnapshot>({ devices: [], scanning: false, selected: null });
  const [busy, setBusy] = useState(false);
  const [testId, setTestId] = useState<string | null>(null);
  const showError = (result: Result<unknown>) => { if (!result.ok && result.error.code !== 'CANCELLED') ui.showToast(result.error.message); };
  const patchPrefs = (patch: Partial<DesktopSettings>) => { void client.settings.patch(patch).then(showError); };
  const allPresets = { ...PRO_EQ_PRESETS, ...settings.customEqPresets };
  const applyProEqPreset = (name: string) => {
    const values = allPresets[name];
    if (Array.isArray(values)) patchPrefs({ proEqOn: true, proEqPreset: name, proEqVals: values, fpEqPreset: '' });
  };
  const setProEqBand = (index: number, value: number) => {
    patchPrefs({ proEqOn: true, proEqPreset: '自定义', fpEqPreset: '', proEqVals: settings.proEqVals.map((band, i) => i === index ? value : band) });
  };
  const resetProEq = () => patchPrefs({ proEqPreset: 'Flat (原声)', proEqVals: PRO_EQ_PRESETS['Flat (原声)'], fpEqPreset: '默认' });
  const resetAllFx = () => patchPrefs(DEFAULT_FX);
  const outputLabel = (id: string) => outputs.devices.find((device) => device.id === id)?.label ?? (id ? '设备已断开' : '跟随系统默认输出');

  useEffect(() => {
    let alive = true;
    const listeners = [client.subscribe('audio.outputs', setOutputs), client.subscribe('audio.dlna', setDlna)];
    void client.audio.outputs().then((result) => { if (alive && result.ok) setOutputs(result.data); });
    void client.audio.dlna().then((result) => { if (alive && result.ok) setDlna(result.data); });
    return () => { alive = false; listeners.forEach((unsubscribe) => unsubscribe()); };
  }, [client]);

  const scrollSec = (id: string) => {
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const outItems = outputs.devices.map(({ id, label }) => ({ value: id, label }));
  const eqPresetItems = Object.keys(allPresets).map((k) => ({ value: k, label: k }));

  const activeTracks = [
    ...(player.track ? [player.track] : []),
    ...queue.upcoming.map((i) => i.track),
  ];
  const totalSec = Math.round(
    activeTracks.reduce((sum, t) => sum + ((t.durationMs ?? 0) / 1000), 0)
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

  const run = async (work: () => Promise<Result<unknown>>) => {
    setBusy(true);
    try { showError(await work()); } finally { setBusy(false); }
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
            {!outputs.ready && <div className="set-row" role="status">正在读取音频设备…</div>}
            {outputs.error && <div className="set-row set-row-sub" role="status">{outputs.error}</div>}
            {outputs.ready && !outputs.canSelect && <div className="set-row set-row-sub">此环境仅支持系统默认音频输出。</div>}
            {outputs.devices.map((device) => {
              const isActive = outputs.activeDeviceId === device.id;
              return <div key={device.id} className={`out-row ${isActive ? 'active' : ''}`}>
                <button type="button" className="text-link out-row-l" aria-pressed={isActive} disabled={busy || (!!device.id && !outputs.canSelect)}
                  onClick={() => void run(() => client.audio.setOutput(device.id))}>
                  <span className={`radio-dot ${isActive ? 'on' : ''}`} />
                  <span className="set-row-title ellipsis">{device.label}</span>
                  {isActive && <span className="out-badge">当前使用</span>}
                </button>
                <button type="button" className="ic-btn" disabled={testId !== null || (!!device.id && !outputs.canSelect)}
                  onClick={async () => { setTestId(device.id); try { showError(await client.audio.testOutput(device.id)); } finally { setTestId(null); } }}
                  aria-label={`试音测试：${device.label}`} title="试音测试"><PlayIcon size={12} /></button>
              </div>;
            })}
          </div>
        </div>

        <div className="set-card">
          <div className="set-row">
            <div>
              <div className="set-row-title">流媒体优先音质</div>
              <div className="set-row-sub">按偏好上限与当前音源协商，本地文件按原格式读取</div>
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
                {dlna.scanning ? '正在扫描局域网…' : dlna.error ?? (dlna.devices.length ? `已发现 ${dlna.devices.length} 台设备` : '请刷新以搜索同网段的 DLNA 设备。')}
              </div>
            </div>
            <button type="button" className="btn" disabled={dlna.scanning} onClick={() => void client.audio.scanDlna().then(showError)}>
              {dlna.scanning ? '扫描中…' : '刷新设备'}
            </button>
          </div>
          {dlna.devices.map((device) => {
            const connected = device.id === dlna.selected;
            return <div key={device.id} className={`out-row ${connected ? 'active' : ''}`}>
              <div><div className="set-row-title">{device.name}</div><div className="set-row-sub mono">{device.address}</div></div>
              <button type="button" className="btn" disabled={busy} onClick={() => void run(() => client.audio.cast(connected ? null : device.id))}>
                {connected ? '断开' : '连接'}
              </button>
            </div>;
          })}
        </div>

        <div className="set-card">
          <div className="set-row" style={{ paddingBottom: 10 }}>
            <div>
              <div className="set-row-title">A/B 输出对比模式</div>
              <div className="set-row-sub">一键快速盲听切换两台音频输出设备</div>
            </div>
            <span className="mini-tag mono">当前：设备 {settings.abActive}</span>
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
                  ui.openSelectMenu(e.currentTarget, outItems, settings.abDeviceA, (id) => void run(() => client.audio.assignOutput('A', id)));
                }}
              >
                <span className="ellipsis">{outputLabel(settings.abDeviceA)}</span>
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
                  ui.openSelectMenu(e.currentTarget, outItems, settings.abDeviceB, (id) => void run(() => client.audio.assignOutput('B', id)));
                }}
              >
                <span className="ellipsis">{outputLabel(settings.abDeviceB)}</span>
                <ChevDownIcon size={12} />
              </button>
            </div>
          </div>
          <div className="ab-switch-wrap">
            <button
              type="button"
              className="ab-switch-btn" disabled={busy || !outputs.canSelect}
              onClick={() => void run(client.audio.toggleAB)}
            >
              <span>切换 A/B（当前：{settings.abActive}）</span>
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
                aria-checked={settings.proEqOn}
                className={`switch ${settings.proEqOn ? 'on' : ''}`}
                onClick={() => patchPrefs({ proEqOn: !settings.proEqOn })}
              />
            </div>
          </div>

          <div className={`pro-eq-body ${settings.proEqOn ? '' : 'off'}`}>
            <div className="pro-eq-canvas">
              <div className="pro-eq-db-marks mono">
                <span>+12</span>
                <span>0dB</span>
                <span>-12</span>
              </div>
              <div style={{ width: '100%', height: '100%' }}>{buildProEqSvg(settings.proEqVals)}</div>
            </div>

            <div className="pro-eq-bar">
              <button
                type="button"
                className="glass-select-btn"
                style={{ minWidth: 168 }}
                onClick={(e) => {
                  e.stopPropagation();
                  ui.openSelectMenu(e.currentTarget, eqPresetItems, settings.proEqPreset, (v) => {
                    applyProEqPreset(v);
                    ui.showToast(`已应用预设：${v}`);
                  });
                }}
              >
                <span className="ellipsis">{settings.proEqPreset}</span>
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
                <button type="button" className="btn" onClick={() => void run(client.audio.exportEq)} disabled={busy}>
                  导出配置
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={() => void run(client.audio.importEq)} disabled={busy}
                >
                  导入配置
                </button>
              </div>
            </div>

            <div className="pro-eq-bands">
              {PRO_EQ_FREQS.map((freq, idx) => {
                const val = settings.proEqVals[idx] || 0;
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
          <div className={`fx-card ${settings.fxBassOn ? 'active' : ''}`}>
            <div className="fx-head">
              <span className="fx-title">低音增强 (Bass Boost)</span>
              <button
                type="button"
                role="switch"
                aria-checked={settings.fxBassOn}
                className={`switch ${settings.fxBassOn ? 'on' : ''}`}
                onClick={() => patchPrefs({ fxBassOn: !settings.fxBassOn })}
              />
            </div>
            <div className="fx-body">
              <div className="fx-meta-row">
                <span>低频增益</span>
                <span className="mono">{settings.fxBassGain}%</span>
              </div>
              <input
                type="range"
                className="fx-range"
                min={0}
                max={100}
                value={settings.fxBassGain}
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
                    className={`fx-seg-btn ${settings.fxBassLevel === lvl ? 'active' : ''}`}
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

          <div className={`fx-card ${settings.fxSurroundOn ? 'active' : ''}`}>
            <div className="fx-head">
              <span className="fx-title">环绕音效 (Surround)</span>
              <button
                type="button"
                role="switch"
                aria-checked={settings.fxSurroundOn}
                className={`switch ${settings.fxSurroundOn ? 'on' : ''}`}
                onClick={() =>
                  patchPrefs({
                    fxSurroundOn: !settings.fxSurroundOn,
                    fxSurroundRoom:
                      !settings.fxSurroundOn && settings.fxSurroundRoom === '关闭'
                        ? '中厅堂'
                        : settings.fxSurroundRoom,
                  })
                }
              />
            </div>
            <div className="fx-body">
              <div className="fx-meta-row">
                <span>环境模拟</span>
                <span>{settings.fxSurroundRoom}</span>
              </div>
              <div className="fx-seg">
                {(['关闭', '小房间', '中厅堂', '大教堂'] as const).map((rm) => (
                  <button
                    key={rm}
                    type="button"
                    className={`fx-seg-btn ${settings.fxSurroundRoom === rm ? 'active' : ''}`}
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

          <div className={`fx-card ${settings.fxBalanceOn ? 'active' : ''}`}>
            <div className="fx-head">
              <span className="fx-title">声道平衡 (Balance)</span>
              <button
                type="button"
                role="switch"
                aria-checked={settings.fxBalanceOn}
                className={`switch ${settings.fxBalanceOn ? 'on' : ''}`}
                onClick={() => patchPrefs({ fxBalanceOn: !settings.fxBalanceOn })}
              />
            </div>
            <div className="fx-body">
              <div className="fx-meta-row">
                <span>L</span>
                <span style={{ color: 'var(--text-1)', fontWeight: 600 }}>
                  {formatBalanceLabel(settings.fxBalanceVal)}
                </span>
                <span>R</span>
              </div>
              <input
                type="range"
                className="fx-range"
                min={-100}
                max={100}
                step={2}
                value={settings.fxBalanceVal}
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

          <div className={`fx-card ${settings.fxLoudnessOn ? 'active' : ''}`}>
            <div className="fx-head">
              <span className="fx-title">响度均衡 (Loudness)</span>
              <button
                type="button"
                role="switch"
                aria-checked={settings.fxLoudnessOn}
                className={`switch ${settings.fxLoudnessOn ? 'on' : ''}`}
                onClick={() => patchPrefs({ fxLoudnessOn: !settings.fxLoudnessOn })}
              />
            </div>
            <div className="fx-body">
              <div className="fx-meta-row">
                <span>归一化强度</span>
                <span>{settings.fxLoudnessLevel}</span>
              </div>
              <div className="fx-seg">
                {(['轻度', '标准', '强力'] as const).map((lvl) => (
                  <button
                    key={lvl}
                    type="button"
                    className={`fx-seg-btn ${settings.fxLoudnessLevel === lvl ? 'active' : ''}`}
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
              aria-checked={settings.visBounceLyric}
              className={`switch ${settings.visBounceLyric ? 'on' : ''}`}
              onClick={() => patchPrefs({ visBounceLyric: !settings.visBounceLyric })}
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
              aria-checked={settings.visBgMotion}
              className={`switch ${settings.visBgMotion ? 'on' : ''}`}
              onClick={() => patchPrefs({ visBgMotion: !settings.visBgMotion })}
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
              aria-checked={settings.visAudioSpectrum}
              className={`switch ${settings.visAudioSpectrum ? 'on' : ''}`}
              onClick={() => patchPrefs({ visAudioSpectrum: !settings.visAudioSpectrum })}
            />
          </div>
          <div className="set-row">
            <div>
              <div className="set-row-title">曲目淡入淡出</div>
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
              <button type="button" className="btn primary" onClick={() => void run(client.queue.exportPlaylist)} disabled={busy}>
                <span>导出播放列表</span>
              </button>
              <button
                type="button"
                className="btn"
                onClick={async () => {
                  const result = await client.queue.importPlaylist();
                  showError(result);
                  if (result.ok) {
                    const { imported, unmatched, skipped } = result.data;
                    ui.showToast(`已加入 ${imported} 首，未匹配 ${unmatched} 首${skipped ? `，队列容量不足跳过 ${skipped} 首` : ''}。`);
                  }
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
