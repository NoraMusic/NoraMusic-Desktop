import React, { useState } from 'react';
import type { DesktopSettings, MusicSourceDTO, MusicSourceTestResult, PluginKind, Quality, Result, SourcesSnapshot } from '../../shared';
import {
  useDesktopClient,
  useDesktopSettings,
  usePluginsSnapshot,
  useSourcesSnapshot,
  useWindowState,
} from '../client';
import {
  ACCENTS,
  LOCAL_SHORTCUTS,
  LRC_FONT_OPTIONS,
} from '../data/seed';
import {
  useNavigation,
  type PluginSubTab,
  type SettingsTab,
} from '../state/NavigationContext';
import { BACKGROUND_PRESETS } from '../../shared/settings';
import { usePlayerSnapshot } from '../client';
import { useUI } from '../state/UIContext';
import { enabledSources, sourcePermissionModal } from '../state/sourceSelection';
import { AudioSettingsPanel } from './settings/AudioSettingsPanel';
import {
  AiSettingsPanel,
  CloudSettingsPanel,
  NetworkSettingsPanel,
  StorageSettingsPanel,
} from './settings/MoreSettingsPanels';
import {
  CheckIcon,
  ChevDownIcon,
  CloseIcon,
  GearIcon,
  LyricLinesIcon,
  PingIcon,
  PlusIcon,
  SignalIcon,
  TrashIcon,
} from '../components/Icons';
import { PluginIcon } from '../components/CatalogSourceBadge';
import { PluginCustomView } from '../components/PluginCustomView';
import { AppUpdateSettings } from '../components/AppUpdates';

const PLUGIN_CATS: Array<{ id: 'all' | PluginKind; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'catalog', label: '曲库' },
  { id: 'source', label: '音乐源' },
  { id: 'lyrics', label: '歌词' },
  { id: 'tool', label: '工具' },
  { id: 'sync', label: '同步' },
];

const LRC_WEIGHTS = [
  { value: '400', label: '常规 (400)' },
  { value: '500', label: '中等 (500)' },
  { value: '600', label: '半粗 (600)' },
  { value: '700', label: '粗体 (700)' },
];

const QUALITY_OPTIONS: Array<{ value: Quality; label: string; desc: string }> = [
  { value: 'flac24bit', label: 'Hi-Res', desc: '最高 24-bit 母带' },
  { value: 'flac', label: 'FLAC', desc: 'CD 级无损' },
  { value: '320k', label: '320k', desc: '极高音质' },
  { value: '128k', label: '128k', desc: '标准流畅' },
];

const SOURCE_PLATFORM_LABELS: Record<string, string> = {
  wy: '网易云',
  tx: 'QQ',
  kg: '酷狗',
  kw: '酷我',
  mg: '咪咕',
  qs: '汽水',
};

const SOURCE_QUALITY_LABELS: Record<string, string> = {
  flac24bit: 'Hi-Res',
  flac: 'FLAC',
  '320k': '320k',
  '128k': '128k',
};

const formatSourceVersion = (version?: string): string => {
  const trimmed = version?.trim();
  if (!trimmed) return '';
  return /^v/i.test(trimmed) ? `v${trimmed.slice(1)}` : `v${trimmed}`;
};

const formatSourcePlatform = (platform: string): string =>
  SOURCE_PLATFORM_LABELS[platform.toLowerCase()] ?? platform.toUpperCase();

const formatSourceQuality = (quality: string): string =>
  SOURCE_QUALITY_LABELS[quality] ?? quality;

const getLatencyTone = (lastTest?: MusicSourceTestResult): 'fast' | 'mid' | 'slow' | 'error' => {
  if (!lastTest) return 'mid';
  if (lastTest.status === 'failed') return 'error';
  if (lastTest.latencyMs <= 600) return 'fast';
  if (lastTest.latencyMs <= 1500) return 'mid';
  return 'slow';
};

export const SettingsPage: React.FC = () => {
  const client = useDesktopClient();
  const settings = useDesktopSettings();
  const pluginsSnap = usePluginsSnapshot();
  const sourcesSnap = useSourcesSnapshot();
  const winState = useWindowState();
  const nav = useNavigation();
  const player = usePlayerSnapshot();
  const [backgroundBusy, setBackgroundBusy] = useState(false);
  const [previewRevision, setPreviewRevision] = useState(0);
  const ui = useUI();

  const [testingAllSources, setTestingAllSources] = useState(false);
  const [testingSourceId, setTestingSourceId] = useState<string | null>(null);
  const [changingSources, setChangingSources] = useState(false);
  const [syncingOfficialStore, setSyncingOfficialStore] = useState(false);
  const [pluginActionId, setPluginActionId] = useState<string>();
  const { pluginCategory, pluginQuery, setPluginCategory, setPluginQuery } = nav;
  const [moreExpanded, setMoreExpanded] = useState(false);

  const updateCount = pluginsSnap.plugins.filter((p) => p.installed && p.hasUpdate).length;

  type SettingsTabItem = {
    id: SettingsTab;
    label: string;
    badge?: string;
    icon: React.ReactNode;
  };

  type SettingsGroup = {
    id: string;
    title: string;
    collapsible?: boolean;
    items: SettingsTabItem[];
  };

  const tabIcon = (d: React.ReactNode) => (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {d}
    </svg>
  );

  const settingGroups: SettingsGroup[] = [
    {
      id: 'experience',
      title: '外观与播放',
      items: [
        {
          id: 'appearance',
          label: '外观',
          icon: tabIcon(
            <>
              <circle cx="12" cy="12" r="4" />
              <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" />
            </>
          ),
        },
        {
          id: 'audio',
          label: '音频与播放',
          icon: tabIcon(
            <>
              <path d="M11 5L6 9H3a1 1 0 0 0-1 1v4a1 1 0 0 0 1 1h3l5 4V5z" />
              <path d="M15.5 8.5a5 5 0 0 1 0 7" />
              <path d="M18.8 5.5a9.2 9.2 0 0 1 0 13" />
            </>
          ),
        },
        {
          id: 'lyrics',
          label: '歌词',
          icon: <LyricLinesIcon size={15} />,
        },
      ],
    },
    {
      id: 'library_ext',
      title: '曲库与扩展',
      items: [
        {
          id: 'sources',
          label: '音乐源',
          icon: <SignalIcon size={15} />,
        },
        {
          id: 'plugins',
          label: '插件中心',
          badge: updateCount ? String(updateCount) : undefined,
          icon: tabIcon(
            <>
              <rect x="3" y="3" width="7" height="7" rx="1.5" />
              <rect x="14" y="3" width="7" height="7" rx="1.5" />
              <rect x="3" y="14" width="7" height="7" rx="1.5" />
              <rect x="14" y="14" width="7" height="7" rx="1.5" />
            </>
          ),
        },
      ],
    },
    {
      id: 'system_ops',
      title: '效率与系统',
      items: [
        {
          id: 'keys',
          label: '快捷键',
          icon: tabIcon(
            <>
              <rect x="2" y="5" width="20" height="14" rx="2.5" />
              <path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10" />
            </>
          ),
        },
        {
          id: 'system',
          label: '系统与性能',
          icon: <GearIcon size={15} />,
        },
      ],
    },
    {
      id: 'more',
      title: '更多扩展',
      collapsible: true,
      items: [
        {
          id: 'storage',
          label: '下载与存储',
          icon: tabIcon(
            <>
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
              <polyline points="7 10 12 15 17 10" />
              <line x1="12" y1="15" x2="12" y2="3" />
            </>
          ),
        },
        {
          id: 'network',
          label: '网络与代理',
          icon: tabIcon(
            <>
              <circle cx="12" cy="12" r="9" />
              <path d="M3.6 9h16.8M3.6 15h16.8M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" />
            </>
          ),
        },
        {
          id: 'ai',
          label: 'AI 助手',
          icon: tabIcon(
            <path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3z" />
          ),
        },
        {
          id: 'cloud',
          label: '云同步',
          icon: tabIcon(
            <path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z" />
          ),
        },
      ],
    },
  ];

  const activeGroup = settingGroups.find((g) => g.items.some((i) => i.id === nav.settingsTab));
  const activeItem = activeGroup?.items.find((i) => i.id === nav.settingsTab);
  const isMoreOpen = moreExpanded || activeGroup?.id === 'more';

  const patchSettings = (patch: Partial<DesktopSettings>) => {
    void client.settings.patch(patch).then((result) => { if (!result.ok) ui.showToast(result.error.message); });
  };

  const renderAppearancePanel = () => {
    const isDark =
      settings.themeMode === 'dark' ||
      (settings.themeMode === 'auto' &&
        typeof window !== 'undefined' &&
        window.matchMedia?.('(prefers-color-scheme: dark)').matches);

    const updateBackground = async (change: () => ReturnType<typeof client.settings.importBackground>) => {
      setBackgroundBusy(true);
      try {
        const result = await change();
        if (!result.ok && result.error.code !== 'CANCELLED') ui.showToast(result.error.message);
      } finally { setBackgroundBusy(false); }
    };

    return (
      <>
        <section>
          <div className="set-sec-head">
            <span className="set-group-title">标题栏风格</span>
          </div>
          <div className="tb-style-grid">
            <button
              type="button"
              className={`tb-style-card ${settings.osStyle === 'macos' ? 'active' : ''}`}
              onClick={() => patchSettings({ osStyle: 'macos' })}
            >
              <div className="tb-mini-win">
                <div className="tb-mini-head">
                  <span className="tb-mini-dots">
                    <span style={{ background: '#ff5f57' }} />
                    <span style={{ background: '#febc2e' }} />
                    <span style={{ background: '#28c840' }} />
                  </span>
                  <span>Nora</span>
                </div>
                <div className="tb-mini-lines">
                  <span style={{ width: '72%' }} />
                  <span style={{ width: '46%' }} />
                </div>
              </div>
              <div>
                <div className="set-row-title">红绿灯风格</div>
                <div className="set-row-sub">macOS 经典三色圆点控制栏</div>
              </div>
            </button>

            <button
              type="button"
              className={`tb-style-card ${settings.osStyle === 'windows' ? 'active' : ''}`}
              onClick={() => patchSettings({ osStyle: 'windows' })}
            >
              <div className="tb-mini-win">
                <div className="tb-mini-head">
                  <span>Nora</span>
                  <span style={{ letterSpacing: 3 }}>— □ ×</span>
                </div>
                <div className="tb-mini-lines">
                  <span style={{ width: '72%' }} />
                  <span style={{ width: '46%' }} />
                </div>
              </div>
              <div>
                <div className="set-row-title">Windows 风格</div>
                <div className="set-row-sub">右上角标准最小化 / 关闭按钮</div>
              </div>
            </button>
          </div>
        </section>

        <section>
          <div className="set-sec-head">
            <span className="set-group-title">应用主题与色彩</span>
          </div>
          <div className="set-card">
            <div className="dir-box" style={{ gap: 10 }}>
              <div>
                <div className="set-row-title">应用主题色</div>
                <div className="set-row-sub">选择全局强调色与选中高亮</div>
              </div>
              <div className="accent-grid">
                {ACCENTS.map((a, idx) => (
                  <button
                    key={a.name}
                    type="button"
                    className={`accent-swatch-card ${settings.accentIdx === idx ? 'active' : ''}`}
                    onClick={() => patchSettings({ accentIdx: idx })}
                  >
                    <span className="accent-swatch-dot" style={{ background: a.vivid }} />
                    <span>{a.name}</span>
                  </button>
                ))}
              </div>
            </div>

            <div className="set-row">
              <div>
                <div className="set-row-title">外观模式</div>
                <div className="set-row-sub">
                  {settings.themeMode === 'auto'
                    ? `跟随系统（当前：${isDark ? '深色' : '浅色'}）`
                    : settings.themeMode === 'dark'
                      ? '纯黑灰低眩光界面，适合夜间聆听'
                      : '明亮通透画廊界面'}
                </div>
              </div>
              <div className="seg-control">
                {(['light', 'dark', 'auto'] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    className={`seg-tab ${settings.themeMode === m ? 'active' : ''}`}
                    onClick={() => patchSettings({ themeMode: m })}
                  >
                    {m === 'light' ? '浅色' : m === 'dark' ? '深色' : '跟随系统'}
                  </button>
                ))}
              </div>
            </div>

            <div className="set-row">
              <div>
                <div className="set-row-title">磨砂玻璃通透度</div>
                <div className="set-row-sub">调整侧边栏、顶栏与底部播放栏的磨砂玻璃质感</div>
              </div>
              <div className="seg-control">
                {(['soft', 'standard', 'clear'] as const).map((lvl) => (
                  <button
                    key={lvl}
                    type="button"
                    className={`seg-tab ${settings.glassLevel === lvl ? 'active' : ''}`}
                    onClick={() => patchSettings({ glassLevel: lvl })}
                  >
                    {lvl === 'soft' ? '柔和' : lvl === 'standard' ? '标准' : '通透'}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </section>

        <section>
          <div className="set-sec-head">
            <span className="set-group-title">全局背景</span>
          </div>
          <div className="set-card">
            <div className="set-row">
              <div>
                <div className="set-row-title">启用全局背景</div>
                <div className="set-row-sub">开启后可自定义软件全局背景（支持图片、视频、GIF）</div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={settings.bgEnabled}
                className={`switch ${settings.bgEnabled ? 'on' : ''}`}
                onClick={() => patchSettings({ bgEnabled: !settings.bgEnabled })}
              />
            </div>

            <div style={settings.bgEnabled ? undefined : { opacity: 0.48 }}>
              <div className="dir-box" style={{ gap: 10 }}>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 12,
                    flexWrap: 'wrap',
                  }}
                >
                  <div>
                    <div className="set-row-title">背景文件</div>
                    <div className="set-row-sub ellipsis" style={{ maxWidth: 360 }}>
                      当前：{settings.bgFileName}（支持本地图片 / 视频 / GIF）
                    </div>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <button type="button" className="btn primary" disabled={backgroundBusy}
                      onClick={() => void updateBackground(client.settings.importBackground)}>
                      {backgroundBusy ? '处理中…' : '选择文件'}
                    </button>
                    <button type="button" className="btn" disabled={backgroundBusy} onClick={() => void updateBackground(client.settings.clearBackground)}>移除背景</button>
                  </div>
                </div>
                <div className="bg-presets-row">
                  <span style={{ fontSize: 11.5, color: 'var(--text-3)' }}>快速预览壁纸：</span>
                  {BACKGROUND_PRESETS.map((p) => (
                    <button
                      key={p.src}
                      type="button"
                      className={`bg-preset-thumb ${settings.bgSrc === p.src && settings.bgEnabled ? 'active' : ''}`}
                      disabled={backgroundBusy}
                      onClick={() => void updateBackground(() => client.settings.useBackgroundPreset({ src: p.src }))}
                      title={p.name}
                    >
                      <img className="img-fill" src={p.src} alt={p.name} />
                    </button>
                  ))}
                </div>
              </div>

              <div className="bg-slider-row">
                <div>
                  <div className="set-row-title">不透明度</div>
                  <div className="set-row-sub">
                    调整背景图片 / 视频的不透明度（<span className="mono">{settings.bgOpacity}%</span>）
                  </div>
                </div>
                <input
                  type="range"
                  className="fx-range"
                  min={0}
                  max={100}
                  value={settings.bgOpacity}
                  aria-label="背景不透明度"
                  onChange={(e) =>
                    patchSettings({ bgEnabled: true, bgOpacity: Number(e.target.value) })
                  }
                />
              </div>

              <div className="bg-slider-row">
                <div>
                  <div className="set-row-title">背景模糊度</div>
                  <div className="set-row-sub">
                    调整背景的模糊程度（<span className="mono">{settings.bgBlur}px</span>）
                  </div>
                </div>
                <input
                  type="range"
                  className="fx-range"
                  min={0}
                  max={40}
                  value={settings.bgBlur}
                  aria-label="背景模糊度"
                  onChange={(e) =>
                    patchSettings({ bgEnabled: true, bgBlur: Number(e.target.value) })
                  }
                />
              </div>

              <div className="bg-slider-row">
                <div>
                  <div className="set-row-title">亮度</div>
                  <div className="set-row-sub">
                    调整背景的亮度（<span className="mono">{settings.bgBrightness}%</span>）
                  </div>
                </div>
                <input
                  type="range"
                  className="fx-range"
                  min={20}
                  max={140}
                  value={settings.bgBrightness}
                  aria-label="背景亮度"
                  onChange={(e) =>
                    patchSettings({ bgEnabled: true, bgBrightness: Number(e.target.value) })
                  }
                />
              </div>

              <div className="bg-slider-row">
                <div>
                  <div className="set-row-title">导航栏模糊度</div>
                  <div className="set-row-sub">
                    单独调整左侧导航栏的模糊程度（<span className="mono">{settings.bgSbBlur}px</span>）
                  </div>
                </div>
                <input
                  type="range"
                  className="fx-range"
                  min={0}
                  max={40}
                  value={settings.bgSbBlur}
                  aria-label="导航栏模糊度"
                  onChange={(e) =>
                    patchSettings({ bgEnabled: true, bgSbBlur: Number(e.target.value) })
                  }
                />
              </div>

              <div className="bg-slider-row">
                <div>
                  <div className="set-row-title">导航栏不透明度</div>
                  <div className="set-row-sub">
                    调整左侧导航栏底色的不透明度（<span className="mono">{settings.bgSbOpacity}%</span>）
                  </div>
                </div>
                <input
                  type="range"
                  className="fx-range"
                  min={0}
                  max={100}
                  value={settings.bgSbOpacity}
                  aria-label="导航栏不透明度"
                  onChange={(e) =>
                    patchSettings({ bgEnabled: true, bgSbOpacity: Number(e.target.value) })
                  }
                />
              </div>

              <div className="set-row">
                <div>
                  <div className="set-row-title">导航栏背景颜色</div>
                  <div className="set-row-sub">自定义左侧导航栏底色，清除颜色后跟随当前主题</div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <div className="color-input-pill">
                    <input
                      type="color"
                      aria-label="导航栏背景颜色"
                      value={settings.bgSbColor || (isDark ? '#1c1c20' : '#f7f7f9')}
                      onChange={(e) =>
                        patchSettings({ bgEnabled: true, bgSbColor: e.target.value })
                      }
                    />
                    <span className="mono" style={{ fontSize: 12, color: 'var(--text-2)', minWidth: 64 }}>
                      {settings.bgSbColor || '跟随主题'}
                    </span>
                  </div>
                  {settings.bgSbColor && (
                    <button
                      type="button"
                      className="set-text-btn"
                      onClick={() => patchSettings({ bgSbColor: '' })}
                    >
                      清除
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        </section>
      </>
    );
  };

  const renderAudioPanel = () => <AudioSettingsPanel />;

  const renderLyricsPanel = () => {
    const fontStack =
      settings.lrcFonts
        .map((id) => LRC_FONT_OPTIONS.find((o) => o.id === id)?.family)
        .filter(Boolean)
        .join(', ') || 'inherit';

    const shadowVal = settings.lrcShadow || 'rgba(0,0,0,0.45)';
    const maskColorVal = settings.lrcMaskColor || 'rgba(0,0,0,0.32)';
    const curWeightLabel =
      LRC_WEIGHTS.find((w) => w.value === settings.lrcWeight)?.label ?? `${settings.lrcWeight}`;

    const toggleFont = (id: string) => {
      const exists = settings.lrcFonts.includes(id);
      if (exists && settings.lrcFonts.length <= 1) {
        ui.showToast('至少保留 1 种歌词字体');
        return;
      }
      const next = exists
        ? settings.lrcFonts.filter((x) => x !== id)
        : [...settings.lrcFonts, id];
      patchSettings({ lrcFonts: next });
    };

    const previewSubText = settings.lrcShowTrans
      ? 'Rain falls all night, my love overflows like rainwater'
      : settings.lrcDoubleLine
      ? '院子落叶跟我的思念厚厚一叠'
      : '';

    return (
      <>
        <section>
          <div className="set-sec-head">
            <span className="set-group-title">桌面歌词实时预览</span>
            <div style={{ display: 'flex', gap: 12 }}>
              <button
                type="button"
                className="set-text-btn"
                onClick={async () => {
                  const result = await client.catalog.refreshLyrics({ playId: player.playId });
                  if (!result.ok) ui.showToast(result.error.message);
                  else setPreviewRevision((revision) => revision + 1);
                }}
              >
                刷新
              </button>
              <button
                type="button"
                className="set-text-btn"
                onClick={async () => {
                  const result = await client.settings.resetLyrics();
                  if (!result.ok) ui.showToast(result.error.message);
                  else setPreviewRevision((revision) => revision + 1);
                }}
              >
                恢复默认
              </button>
            </div>
          </div>

          <div className="set-card" style={{ padding: 14 }}>
            <div className="lrc-preview-stage" style={{ textAlign: settings.lrcAlign }}>
              <div
                key={previewRevision}
                className={`lrc-preview-box ${settings.lrcAnim ? 'lyric-enter' : ''}`}
                style={{
                  background: settings.lrcMaskOn ? maskColorVal : 'transparent',
                  padding: settings.lrcMaskOn ? '10px 18px' : '4px 8px',
                  borderRadius: 12,
                  display: 'inline-block',
                  maxWidth: '100%',
                  textAlign: settings.lrcAlign,
                }}
              >
                {settings.lrcAlwaysSongInfo && (
                  <div className="lrc-preview-song">七里香 — 周杰伦</div>
                )}
                <div
                  className="lrc-preview-main"
                  style={{
                    fontFamily: fontStack,
                    fontSize: `${settings.lrcSize}px`,
                    fontWeight: settings.lrcWeight,
                    color: settings.lrcColor,
                    textShadow: `0 2px 14px ${shadowVal}`,
                  }}
                >
                  雨下整夜我的爱溢出就像雨水
                </div>
                {previewSubText && (
                  <div
                    className="lrc-preview-sub"
                    style={{
                      fontFamily: fontStack,
                      textShadow: `0 1px 8px ${shadowVal}`,
                    }}
                  >
                    {previewSubText}
                  </div>
                )}
              </div>
            </div>

            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
                marginTop: 12,
                paddingTop: 12,
                borderTop: '1px solid var(--border-1)',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <button
                  type="button"
                  role="switch"
                  aria-label="开启桌面歌词"
                  aria-checked={winState.desktopLyricVisible}
                  className={`switch ${winState.desktopLyricVisible ? 'on' : ''}`}
                  onClick={() => void client.app.toggleDesktopLyric()}
                />
                <span style={{ fontSize: 13, fontWeight: 500 }}>开启桌面歌词</span>
                {winState.desktopLyricLocked && (
                  <button
                    type="button"
                    className="btn"
                    style={{ height: 26, fontSize: 11.5 }}
                    onClick={() => void client.app.setDesktopLyricLocked(false)}
                  >
                    解锁桌面歌词
                  </button>
                )}
              </div>
              <button
                type="button"
                className="btn primary"
                onClick={async () => {
                  const result = await client.settings.patch({
                    dlFontSize: settings.lrcSize,
                    dlAlign: settings.lrcAlign,
                    dlSubMode: settings.lrcShowTrans ? 'trans' : settings.lrcDoubleLine ? 'next' : 'none',
                    dlUseCustomStyle: true,
                    lrcShadow: shadowVal,
                    lrcMaskColor: maskColorVal,
                  });
                  if (!result.ok) {
                    ui.showToast(result.error.message);
                    return;
                  }
                  const opened = await client.app.toggleDesktopLyric(true);
                  ui.showToast(opened.ok ? '已将自定义样式同步至桌面歌词窗口' : opened.error.message);
                }}
              >
                应用到桌面歌词
              </button>
            </div>
          </div>
        </section>

        <section>
          <div className="set-sec-head">
            <span className="set-group-title">歌词字体设置（支持多选回退顺序）</span>
            <span className="set-sec-hint">已选 {settings.lrcFonts.length} 项</span>
          </div>
          <div className="set-card" style={{ padding: 14 }}>
            <div className="font-tag-box" style={{ marginBottom: 12 }}>
              {settings.lrcFonts.map((id, idx) => {
                const opt = LRC_FONT_OPTIONS.find((o) => o.id === id);
                return (
                  <span key={id} className="font-tag">
                    <span className="mono" style={{ opacity: 0.6, marginRight: 4 }}>
                      {idx + 1}.
                    </span>
                    {opt?.label ?? id}
                    {settings.lrcFonts.length > 1 && (
                      <button
                        type="button"
                        aria-label={`移除字体 ${opt?.label ?? id}`}
                        onClick={() => toggleFont(id)}
                      >
                        ×
                      </button>
                    )}
                  </span>
                );
              })}
            </div>

            <div className="font-chip-grid">
              {LRC_FONT_OPTIONS.map((opt) => {
                const selected = settings.lrcFonts.includes(opt.id);
                return (
                  <button
                    key={opt.id}
                    type="button"
                    className={`font-opt-chip ${selected ? 'selected' : ''}`}
                    style={{ fontFamily: opt.family }}
                    onClick={() => toggleFont(opt.id)}
                  >
                    <span>{opt.label}</span>
                    {selected && <CheckIcon size={12} />}
                  </button>
                );
              })}
            </div>
          </div>
        </section>

        <section>
          <div className="set-sec-head">
            <span className="set-group-title">排版、颜色与遮罩</span>
          </div>
          <div className="set-card">
            <div className="set-row">
              <div>
                <div className="set-row-title">桌面歌词样式</div>
                <div className="set-row-sub">玻璃质感底板、悬浮无底或紧凑单行的浮窗外观</div>
              </div>
              <div className="seg-control">
                {(['glass', 'float', 'compact'] as const).map((st) => (
                  <button
                    key={st}
                    type="button"
                    className={`seg-tab ${settings.dlStyle === st ? 'active' : ''}`}
                    onClick={() => patchSettings({ dlStyle: st })}
                  >
                    {st === 'glass' ? '玻璃' : st === 'float' ? '悬浮' : '紧凑'}
                  </button>
                ))}
              </div>
            </div>

            <div className="set-row">
              <div>
                <div className="set-row-title">歌词字号</div>
                <div className="set-row-sub">范围 16px – 44px，实时作用于预览与桌面歌词</div>
              </div>
              <div className="stepper">
                <button
                  type="button"
                  aria-label="减小字号"
                  onClick={() => {
                    const next = Math.max(16, settings.lrcSize - 2);
                    patchSettings({ lrcSize: next, dlFontSize: next });
                  }}
                >
                  −
                </button>
                <span className="mono">{settings.lrcSize}px</span>
                <button
                  type="button"
                  aria-label="增大字号"
                  onClick={() => {
                    const next = Math.min(44, settings.lrcSize + 2);
                    patchSettings({ lrcSize: next, dlFontSize: next });
                  }}
                >
                  +
                </button>
              </div>
            </div>

            <div className="set-row">
              <div>
                <div className="set-row-title">字体粗细</div>
                <div className="set-row-sub">配合所选字体族调整字重层次</div>
              </div>
              <button
                type="button"
                className="glass-select-btn"
                onClick={(e) => {
                  ui.openSelectMenu(
                    e.currentTarget,
                    LRC_WEIGHTS.map((w) => ({ value: w.value, label: w.label })),
                    settings.lrcWeight,
                    (val) => patchSettings({ lrcWeight: val })
                  );
                }}
              >
                <span>{curWeightLabel}</span>
                <ChevDownIcon size={12} />
              </button>
            </div>

            <div className="set-row">
              <div>
                <div className="set-row-title">对齐方式</div>
                <div className="set-row-sub">控制桌面歌词浮窗内主副歌词的水平对齐</div>
              </div>
              <div className="seg-control">
                {(['left', 'center', 'right'] as const).map((al) => (
                  <button
                    key={al}
                    type="button"
                    className={`seg-tab ${settings.lrcAlign === al ? 'active' : ''}`}
                    onClick={() => patchSettings({ lrcAlign: al, dlAlign: al })}
                  >
                    {al === 'left' ? '居左' : al === 'center' ? '居中' : '居右'}
                  </button>
                ))}
              </div>
            </div>

            <div className="set-row">
              <div>
                <div className="set-row-title">歌词颜色</div>
                <div className="set-row-sub">主歌词高亮填充色，支持十六进制色值</div>
              </div>
              <div className="color-input-pill">
                <input
                  type="color"
                  aria-label="歌词文字颜色"
                  value={settings.lrcColor.startsWith('#') ? settings.lrcColor : '#ffffff'}
                  onChange={(e) => patchSettings({ lrcColor: e.target.value })}
                />
                <input
                  id="lrc-color-hex"
                  className="mono"
                  value={settings.lrcColor}
                  onChange={(e) => patchSettings({ lrcColor: e.target.value })}
                  style={{ width: 82 }}
                />
              </div>
            </div>

            <div className="set-row">
              <div>
                <div className="set-row-title">阴影颜色</div>
                <div className="set-row-sub">增强浅色壁纸上的歌词边缘可读性（支持 RGBA / HEX）</div>
              </div>
              <div className="color-input-pill">
                <input
                  type="color"
                  aria-label="阴影色板"
                  value={shadowVal.startsWith('#') ? shadowVal : '#000000'}
                  onChange={(e) => {

                    patchSettings({ lrcShadow: e.target.value });
                  }}
                />
                <input
                  className="mono"
                  value={shadowVal}
                  onChange={(e) => {

                    patchSettings({ lrcShadow: e.target.value });
                  }}
                  style={{ width: 136 }}
                />
              </div>
            </div>

            <div className="set-row">
              <div>
                <div className="set-row-title">文字背景遮罩</div>
                <div className="set-row-sub">在歌词后方叠加半透明底框，提升复杂背景辨识度</div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                {settings.lrcMaskOn && (
                  <div className="color-input-pill">
                    <input
                      type="color"
                      aria-label="遮罩色板"
                      value={maskColorVal.startsWith('#') ? maskColorVal : '#000000'}
                      onChange={(e) => {

                        patchSettings({ lrcMaskColor: e.target.value });
                      }}
                    />
                    <input
                      className="mono"
                      value={maskColorVal}
                      onChange={(e) => {

                        patchSettings({ lrcMaskColor: e.target.value });
                      }}
                      style={{ width: 132 }}
                    />
                  </div>
                )}
                <button
                  type="button"
                  role="switch"
                  aria-checked={settings.lrcMaskOn}
                  className={`switch ${settings.lrcMaskOn ? 'on' : ''}`}
                  onClick={() => patchSettings({ lrcMaskOn: !settings.lrcMaskOn })}
                />
              </div>
            </div>
          </div>
        </section>

        <section>
          <div className="set-sec-head">
            <span className="set-group-title">显示与状态栏歌词</span>
          </div>
          <div className="set-card">
            <div className="set-row">
              <div>
                <div className="set-row-title">过渡动画</div>
                <div className="set-row-sub">切句时启用平滑上滑与渐隐过渡</div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={settings.lrcAnim}
                className={`switch ${settings.lrcAnim ? 'on' : ''}`}
                onClick={() => patchSettings({ lrcAnim: !settings.lrcAnim })}
              />
            </div>

            <div className="set-row">
              <div>
                <div className="set-row-title">逐字歌词</div>
                <div className="set-row-sub">有逐字时间轴时启用卡拉 OK 扫光高亮</div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={settings.lrcWordByWord}
                className={`switch ${settings.lrcWordByWord ? 'on' : ''}`}
                onClick={() => patchSettings({ lrcWordByWord: !settings.lrcWordByWord })}
              />
            </div>

            <div className="set-row">
              <div>
                <div className="set-row-title">显示翻译</div>
                <div className="set-row-sub">存在中文译文或音译时自动显示在第二行</div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={settings.lrcShowTrans}
                className={`switch ${settings.lrcShowTrans ? 'on' : ''}`}
                onClick={() => {
                  const next = !settings.lrcShowTrans;
                  patchSettings({
                    lrcShowTrans: next,
                    dlSubMode: next ? 'trans' : settings.lrcDoubleLine ? 'next' : 'none',
                  });
                }}
              />
            </div>

            <div className="set-row">
              <div>
                <div className="set-row-title">双行显示</div>
                <div className="set-row-sub">无译文时在副行预览下一句歌词</div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={settings.lrcDoubleLine}
                className={`switch ${settings.lrcDoubleLine ? 'on' : ''}`}
                onClick={() => {
                  const next = !settings.lrcDoubleLine;
                  patchSettings({
                    lrcDoubleLine: next,
                    dlSubMode: settings.lrcShowTrans ? 'trans' : next ? 'next' : 'none',
                  });
                }}
              />
            </div>

            <div className="set-row">
              <div>
                <div className="set-row-title">总是显示歌曲信息</div>
                <div className="set-row-sub">在桌面歌词顶部常驻当前曲名与歌手</div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={settings.lrcAlwaysSongInfo}
                className={`switch ${settings.lrcAlwaysSongInfo ? 'on' : ''}`}
                onClick={() => patchSettings({ lrcAlwaysSongInfo: !settings.lrcAlwaysSongInfo })}
              />
            </div>

            <div className="set-row">
              <div>
                <div className="set-row-title">状态栏歌词</div>
                <div className="set-row-sub">{winState.platform === 'macos' ? '当前歌词显示在 macOS 菜单栏，暂停时清空。'
                  : winState.platform === 'windows' ? '将鼠标停在 Windows 托盘图标上查看当前歌词。'
                  : '当前歌词通过桌面系统的托盘提示显示。'}</div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={settings.lrcStatusBar}
                className={`switch ${settings.lrcStatusBar ? 'on' : ''}`}
                onClick={() => {
                  const next = !settings.lrcStatusBar;
                  patchSettings({ lrcStatusBar: next });
                }}
              />
            </div>
          </div>
        </section>
      </>
    );
  };

  const renderSourcesPanel = () => {
    const { lxImporter, sources, activeSourceIds } = sourcesSnap;
    const sourceInlinePlugins = pluginsSnap.plugins.filter(
      (p) => p.kind === 'source' && p.installed && p.state === 'ready' && Boolean(p.customUi)
    );
    const active = enabledSources(sourcesSnap);
    const activeSrc = active.length === 1 ? active[0] : undefined;
    const highestQuality = QUALITY_OPTIONS.find(({ value }) => active.some((s) => s.qualities.includes(value)))?.value;
    const platforms = [...new Set(active.flatMap((s) => s.platforms))];
    const canImport = lxImporter?.state === 'ready';
    const onlyLxScripts = lxImporter?.importOnly && sources.every((s) => s.originType !== 'plugin');

    const importerNotice = lxImporter?.importOnly && !canImport ? (
        <section aria-label="洛雪音源">
          <div className="set-sec-head">
            <span className="set-group-title">洛雪音源</span>
          </div>
          <div className="plug-empty src-empty">
            <div className="src-empty-icon" aria-hidden="true">
              <SignalIcon size={22} />
            </div>
            <strong className="set-row-title">
              {lxImporter.state === 'installedDisabled' ? '洛雪音源插件未启用' : '洛雪音源插件暂不可用'}
            </strong>
            <div className="src-empty-desc">启用插件后，可以导入并管理自己的洛雪自定义音源。</div>
            {lxImporter.state === 'installedDisabled' ? (
              <button
                type="button"
                className="btn primary"
                onClick={async () => {
                  const result = await client.plugins.setEnabled({ pluginId: lxImporter.pluginId, enabled: true });
                  if (!result.ok) ui.showToast(result.error.message);
                }}
              >
                启用洛雪音源插件
              </button>
            ) : (
              <button type="button" className="btn" onClick={() => nav.openSettingsTab('plugins')}>
                前往插件中心
              </button>
            )}
          </div>
        </section>
    ) : null;

    if (!canImport && sources.length === 0) {
      return importerNotice ?? (
        <section>
          <div className="set-sec-head">
            <span className="set-group-title">音乐源管理</span>
            <span className="src-sec-hint">
              安装插件后启用在线音源管理；本地资料库随时可用
            </span>
          </div>
          <div className="plug-empty src-empty">
            <div className="src-empty-icon" aria-hidden="true">
              <SignalIcon size={22} />
            </div>
            <div className="src-empty-title">尚未安装音乐源插件</div>
            <div className="src-empty-desc">
              前往插件中心安装音乐源插件，即可在此处管理在线播放音源。
            </div>
            <button
              type="button"
              className="btn primary"
              onClick={() => nav.openSettingsTab('plugins')}
            >
              前往插件中心
            </button>
          </div>
        </section>
      );
    }

    const changeSources = async (
      apply: () => Promise<Result<SourcesSnapshot>>, message?: string, enabling?: MusicSourceDTO,
    ) => {
      if (changingSources) return;
      setChangingSources(true);
      try {
        const result = await apply();
        if (result.ok) {
          if (message) ui.showToast(message);
        } else if (enabling && result.error.action === 'grantPermission') {
          ui.openModal(sourcePermissionModal(enabling, true));
        } else {
          if (result.error.action === 'openPlugins') nav.openSettingsTab('plugins', 'installed');
          if (result.error.code !== 'CANCELLED') ui.showToast(result.error.message);
        }
      } finally {
        setChangingSources(false);
      }
    };

    const toggleSource = (source: MusicSourceDTO) => source.active
      ? changeSources(() => client.sources.deactivate({ sourceId: source.id }), `已停用「${source.name}」`)
      : changeSources(() => client.sources.activate({ sourceId: source.id }), `已启用「${source.name}」`, source);

    const moveSource = (index: number, direction: -1 | 1) => {
      const sourceIds = [...activeSourceIds];
      const target = index + direction;
      if (!sourceIds[index] || target < 0 || target >= sourceIds.length) return;
      [sourceIds[index], sourceIds[target]] = [sourceIds[target], sourceIds[index]];
      return changeSources(() => client.sources.reorderActive({ sourceIds }));
    };

    const handleTestSource = async (source: (typeof sources)[number]) => {
      if (testingSourceId === source.id || testingAllSources) return;
      setTestingSourceId(source.id);
      try {
        const res = await client.sources.testSource({ sourceId: source.id });
        if (res.ok && res.data.lastTest) {
          ui.showToast(`${source.short || source.name}：${res.data.lastTest.message}`);
        } else if (!res.ok) {
          ui.showToast(res.error.message);
        }
      } finally {
        setTestingSourceId((prev) => (prev === source.id ? null : prev));
      }
    };

    const importButton = (
      <button
        type="button"
        className="btn primary"
        onClick={() => ui.openModal({ kind: 'importSource', initialMode: 'file' })}
      >
        <PlusIcon size={13} />
        {lxImporter?.importOnly ? '导入洛雪音源' : '导入 LX 脚本'}
      </button>
    );

    const activeVersion = activeSrc ? formatSourceVersion(activeSrc.version) : '';
    const activeTone = activeSrc?.lastTest ? getLatencyTone(activeSrc.lastTest) : undefined;
    const isTestingActive = Boolean(activeSrc && (testingSourceId === activeSrc.id || testingAllSources));

    return (
      <>
        <section>
          <div className="set-sec-head src-sec-head">
            <span className="set-group-title">已启用音源</span>
            <div className="src-sec-acts">
              {sources.length > 1 && (
                <button
                  type="button"
                  className="btn"
                  disabled={testingAllSources || testingSourceId !== null}
                  onClick={async () => {
                    setTestingAllSources(true);
                    try {
                      const result = await client.sources.testAllSources();
                      ui.showToast(result.ok ? '音源测试已完成' : result.error.message);
                    } finally {
                      setTestingAllSources(false);
                    }
                  }}
                >
                  <PingIcon size={13} />
                  <span>{testingAllSources ? '测试中…' : '全部测试'}</span>
                </button>
              )}
              {canImport && importButton}
            </div>
          </div>

          {activeSrc ? (
            <div className="src-hero">
              <div className="src-hero-top">
                <div className="src-hero-l">
                  <div className="src-hero-icon" aria-hidden="true">
                    <SignalIcon size={20} />
                  </div>
                  <div className="src-hero-meta">
                    <div className="src-hero-title-row">
                      <span className="src-hero-name">{activeSrc.name}</span>
                      <span className="src-hero-status">
                        <span className="src-live-dot" />
                        运行中
                      </span>
                      <span className="mini-tag">
                        {activeSrc.protocol.toUpperCase()}
                        {activeVersion ? ` · ${activeVersion}` : ''}
                      </span>
                      {activeSrc.lastTest && activeTone && (
                        <span className={`src-live-pill ${activeTone}`}>
                          <span className="src-live-dot" />
                          <span className="mono">
                            {activeSrc.lastTest.status === 'failed'
                              ? '探测异常'
                              : `${activeSrc.lastTest.latencyMs}ms`}
                          </span>
                        </span>
                      )}
                    </div>
                    {activeSrc.description && (
                      <div className="src-hero-desc">{activeSrc.description}</div>
                    )}
                  </div>
                </div>
                <div className="src-hero-acts">
                  {activeSrc.supportedInV1 && (
                    <button
                      type="button"
                      className="btn"
                      disabled={isTestingActive}
                      onClick={() => void handleTestSource(activeSrc)}
                    >
                      <PingIcon size={13} />
                      <span>{isTestingActive ? '测试中…' : '测试'}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn"
                    onClick={() => ui.openModal({ kind: 'sourceDetail', sourceId: activeSrc.id })}
                  >
                    <GearIcon size={13} />
                    <span>详情</span>
                  </button>
                  <button
                    type="button"
                    className="btn src-stop-btn"
                    disabled={changingSources}
                    onClick={() => void changeSources(() => client.sources.deactivate(), '已停用全部音源')}
                  >
                    全部停用
                  </button>
                </div>
              </div>

              <div className="src-hero-grid">
                <div className="src-hero-cell">
                  <span className="src-hero-label">支持音质</span>
                  <div className="src-chip-row">
                    {activeSrc.qualities.map((q) => (
                      <span key={q} className={`src-q-tag ${q === 'flac24bit' ? 'hi' : ''}`}>
                        {formatSourceQuality(q)}
                      </span>
                    ))}
                  </div>
                </div>
                <div className="src-hero-cell">
                  <span className="src-hero-label">支持平台</span>
                  <div className="src-chip-row">
                    {activeSrc.platforms.map((pl) => (
                      <span
                        key={pl}
                        className="src-platform-pill"
                        title={`${formatSourcePlatform(pl)} (${pl})`}
                      >
                        {formatSourcePlatform(pl)}
                      </span>
                    ))}
                  </div>
                </div>
                {activeSrc.lastTest && (
                  <div className="src-hero-cell src-hero-cell-status">
                    <span className="src-hero-label">最近探测</span>
                    <span
                      className={`src-hero-probe ${activeTone === 'error' ? 'error' : ''}`}
                      title={activeSrc.lastTest.message}
                    >
                      {activeSrc.lastTest.message}
                    </span>
                  </div>
                )}
              </div>
            </div>
          ) : active.length > 1 ? (
            <div className="src-hero">
              <div className="src-hero-top">
                <div className="src-hero-l">
                  <div className="src-hero-icon" aria-hidden="true"><SignalIcon size={20} /></div>
                  <div className="src-hero-meta">
                    <span className="src-hero-name">已启用 {active.length} 个音源</span>
                    <span className="src-sec-hint">按优先级尝试，失败时自动使用下一音源</span>
                  </div>
                </div>
                <button type="button" className="btn src-stop-btn" disabled={changingSources}
                  onClick={() => void changeSources(() => client.sources.deactivate(), '已停用全部音源')}>
                  全部停用
                </button>
              </div>
              <ol className="src-chip-row src-priority-list" aria-label="已启用音源优先级">
                {active.map((source, index) => (
                  <li key={source.id} className="src-priority-chip" title={source.name}>
                    <span className="mono" aria-hidden="true">{index + 1}</span>
                    <span className="ellipsis">{source.name}</span>
                  </li>
                ))}
              </ol>
              <div className="src-hero-grid">
                <div className="src-hero-cell">
                  <span className="src-hero-label">最高音质</span>
                  <div className="src-chip-row">
                    <span className={`src-q-tag ${highestQuality === 'flac24bit' ? 'hi' : ''}`}>
                      {highestQuality ? formatSourceQuality(highestQuality) : '未声明'}
                    </span>
                  </div>
                </div>
                <div className="src-hero-cell">
                  <span className="src-hero-label">支持平台</span>
                  <div className="src-chip-row">
                    {platforms.map((platform) => (
                      <span className="src-platform-pill" key={platform}>{formatSourcePlatform(platform)}</span>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <div className="plug-empty src-empty">
              <div className="src-empty-icon" aria-hidden="true">
                <SignalIcon size={22} />
              </div>
              <div className="src-empty-title">
                {onlyLxScripts && !sources.length ? '尚未导入洛雪音源' : '尚未启用在线播放音源'}
              </div>
              <div className="src-empty-desc">
                {onlyLxScripts && !sources.length
                  ? '导入本地 .js 文件或粘贴 HTTPS 脚本链接，即可开始在线播放。'
                  : '打开下方的音源开关即可启用。'}
              </div>
            </div>
          )}
        </section>

        {importerNotice}
        {sourceInlinePlugins.map((plugin) => (
          <PluginCustomView
            key={`source-inline:${plugin.id}:${plugin.artifactSha256}`}
            plugin={plugin}
            mode="inline"
          />
        ))}
        {sources.length > 0 && (
          <section>
            <div className="set-sec-head">
              <div className="src-sec-title-wrap">
                <span className="set-group-title">{onlyLxScripts ? '已导入的洛雪音源' : '可管理的音源'}</span>
                <span className="src-count-pill mono">{sources.length}</span>
              </div>
              <span className="src-sec-hint">可同时启用多个音源</span>
            </div>

            <div className="set-card src-list-card">
              {[...active, ...sources.filter((s) => !s.active)].map((s) => {
                const versionText = formatSourceVersion(s.version);
                const pingTone = s.lastTest ? getLatencyTone(s.lastTest) : undefined;
                const isTestingThis = testingSourceId !== null || testingAllSources;
                const priority = activeSourceIds.indexOf(s.id);

                return (
                  <div key={s.id} className={`src-row ${s.active ? 'active' : ''}`}>
                    <div className="src-row-l">
                      <button type="button" role="switch" className={`switch src-enable-switch ${s.active ? 'on' : ''}`}
                        aria-label={`启用音源：${s.name}`} aria-checked={s.active} disabled={changingSources || !s.supportedInV1}
                        onClick={() => void toggleSource(s)} />
                      <span className={`src-eng-badge ${s.protocol === 'lx' ? 'lx' : 'ceru'}`} aria-hidden="true">
                        {s.protocol === 'lx' ? 'LX' : '澜音'}
                      </span>
                      <span className="src-row-info">
                        <span className="src-row-head">
                          <span className="set-row-title">{s.name}</span>
                          {s.active && <span className="src-active-tag">优先级 {priority + 1}</span>}
                          {!s.supportedInV1 && <span className="roadmap-pill">后续规划</span>}
                          {s.pendingOrigins.length > 0 && (
                            <span className="local-missing-badge">待确认域</span>
                          )}
                          {versionText && (
                            <span className="src-ver-tag mono">{versionText}</span>
                          )}
                        </span>
                        {s.description && <span className="src-row-desc">{s.description}</span>}
                        <span className="src-row-tags">
                          <span className="src-tag-group">
                            {s.qualities.map((q) => (
                              <span key={q} className={`src-q-tag ${q === 'flac24bit' ? 'hi' : ''}`}>
                                {formatSourceQuality(q)}
                              </span>
                            ))}
                          </span>
                          {s.qualities.length > 0 && s.platforms.length > 0 && (
                            <span className="src-tag-divider" aria-hidden="true" />
                          )}
                          <span className="src-tag-group">
                            {s.platforms.map((pl) => (
                              <span
                                key={pl}
                                className="src-platform-pill"
                                title={`${formatSourcePlatform(pl)} (${pl})`}
                              >
                                {formatSourcePlatform(pl)}
                              </span>
                            ))}
                          </span>
                        </span>
                        {s.lastTest && (
                          <span
                            className={`src-row-probe ${pingTone === 'error' ? 'error' : ''}`}
                            title={s.lastTest.message}
                          >
                            {s.lastTest.message}
                          </span>
                        )}
                      </span>
                    </div>

                    <div className="src-row-r">
                      {s.lastTest && pingTone && (
                        <span className={`src-ping ${pingTone} mono`}>
                          {s.lastTest.status === 'failed' ? '异常' : `${s.lastTest.latencyMs}ms`}
                        </span>
                      )}
                      <div className="src-row-acts">
                        {s.active && active.length > 1 && (
                          <div className="src-order-buttons" role="group" aria-label={`${s.name}的优先级`}>
                            <button type="button" className="src-ic-btn src-order-up"
                              title="提高优先级" aria-label={`上移音源：${s.name}`}
                              disabled={changingSources || priority === 0} onClick={() => void moveSource(priority, -1)}>
                              <ChevDownIcon />
                            </button>
                            <button type="button" className="src-ic-btn"
                              title="降低优先级" aria-label={`下移音源：${s.name}`}
                              disabled={changingSources || priority === activeSourceIds.length - 1} onClick={() => void moveSource(priority, 1)}>
                              <ChevDownIcon />
                            </button>
                          </div>
                        )}
                        {s.pendingOrigins.length > 0 && (
                          <button
                            type="button"
                            className="btn"
                            style={{ padding: '4px 9px', fontSize: 11.5 }}
                            onClick={() => ui.openModal(sourcePermissionModal(s))}
                          >
                            {s.originType === 'plugin' ? '确认权限' : '确认域'}
                          </button>
                        )}
                        {s.supportedInV1 && (
                          <button
                            type="button"
                            className={`src-ic-btn ${isTestingThis ? 'busy' : ''}`}
                            disabled={isTestingThis}
                            title={testingSourceId === s.id || testingAllSources ? '正在测试音源…' : '测试此音源握手与解址'}
                            aria-label={`测试音源：${s.name}`}
                            onClick={() => void handleTestSource(s)}
                          >
                            <PingIcon size={13} />
                          </button>
                        )}
                        <button
                          type="button"
                          className="src-ic-btn"
                          title="音源详情与授权域"
                          aria-label={`音源详情：${s.name}`}
                          onClick={() => ui.openModal({ kind: 'sourceDetail', sourceId: s.id })}
                        >
                          <GearIcon size={13} />
                        </button>
                        {s.originType !== 'builtin' && (
                          <button
                            type="button"
                            className="src-ic-btn danger"
                            title="移除此音源"
                            aria-label={`移除音源：${s.name}`}
                            disabled={changingSources}
                            onClick={() => void changeSources(() => client.sources.removeSource({ sourceId: s.id }), `已移除「${s.name}」`)}
                          >
                            <TrashIcon size={13} />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        )}
      </>
    );
  };

  const renderPluginsPanel = () => {
    const installedList = pluginsSnap.plugins.filter((p) => p.installed);
    const enabledCount = installedList.filter((p) => p.desiredEnabled && p.state === 'ready').length;
    const activeCatalogCount = installedList.filter(
      (p) => p.kind === 'catalog' && p.desiredEnabled && p.state === 'ready'
    ).length;
    const officialStore = pluginsSnap.repos.find((repo) => repo.official);
    const inStore = nav.pluginSubTab === 'store';
    const storePlugins = pluginsSnap.store ?? pluginsSnap.plugins;

    const q = pluginQuery.trim().toLowerCase();
    const visiblePlugins = (inStore ? storePlugins : pluginsSnap.plugins).filter((p) => {
      if (nav.pluginSubTab === 'installed' && !p.installed) return false;
      if (nav.pluginSubTab === 'updates' && !(p.installed && p.hasUpdate)) return false;
      if (pluginCategory !== 'all' && p.kind !== pluginCategory) return false;
      if (q) {
        const hay = `${p.name} ${p.short} ${p.description} ${p.tags.join(' ')} ${p.publisherName}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const triggerLocalPreflight = async () => {
      const res = await client.plugins.preflightImport();
      if (res.ok) {
        ui.openModal({ kind: 'pluginImportPreflight', preflight: res.data });
      } else if (res.error.code !== 'CANCELLED') {
        ui.showToast(res.error.message);
      }
    };

    const handleTogglePluginEnable = async (pluginId: string, nextEnabled: boolean) => {
      const res = await client.plugins.setEnabled({ pluginId, enabled: nextEnabled });
      if (res.ok) {
        const p = res.data.plugins.find((x) => x.id === pluginId);
        ui.showToast(`${p?.name || '插件'}已${nextEnabled ? '启用' : '停用'}`);
      } else if (res.error.code === 'PLUGIN_PERMISSION_REQUIRED') {
        ui.openModal({ kind: 'pluginPermission', pluginId, mode: 'enable' });
      } else {
        ui.showToast(res.error.message);
      }
    };

    const handleUpdatePlugin = async (pluginId: string) => {
      setPluginActionId(pluginId);
      try {
        const res = await client.plugins.updatePlugin({ pluginId });
        if (res.ok) {
          const p = res.data.plugins.find((x) => x.id === pluginId);
          ui.showToast(`已更新「${p?.name || '插件'}」至 v${p?.version}`);
        } else if (res.error.code === 'PLUGIN_PERMISSION_REQUIRED') {
          ui.openModal({ kind: 'pluginPermission', pluginId, mode: 'update' });
        } else {
          ui.showToast(res.error.message);
        }
      } finally { setPluginActionId(undefined); }
    };

    const refreshOfficialStore = async (repoId: string) => {
      setSyncingOfficialStore(true);
      try {
        const result = await client.plugins.syncRepo({ repoId });
        const error = result.ok ? result.data.repos.find((repo) => repo.id === repoId)?.lastError : result.error.message;
        ui.showToast(error || '已同步官方插件商店');
      } finally { setSyncingOfficialStore(false); }
    };

    const subTabs: Array<{ id: PluginSubTab; label: string; count?: number; isUpd?: boolean }> = [
      { id: 'installed', label: '已安装', count: installedList.length },
      { id: 'store', label: '插件商店' },
      { id: 'updates', label: '更新', count: updateCount || undefined, isUpd: true },
      { id: 'repos', label: '商店源', count: pluginsSnap.repos.length },
    ];

    return (
      <>
        <div className="plug-toolbar">
          <div className="seg-control" role="tablist" aria-label="插件中心页签">
            {subTabs.map((st) => (
              <button
                key={st.id}
                type="button"
                role="tab"
                aria-selected={nav.pluginSubTab === st.id}
                className={`seg-tab ${nav.pluginSubTab === st.id ? 'active' : ''}`}
                onClick={() => nav.setPluginSubTab(st.id)}
              >
                {st.label}
                {st.count !== undefined && (
                  <>
                    {' '}
                    <span className={`seg-badge ${st.isUpd ? 'upd' : ''}`}>{st.count}</span>
                  </>
                )}
              </button>
            ))}
          </div>

          <div className="plug-toolbar-r">
            {inStore && officialStore && (
              <button type="button" className="btn" disabled={syncingOfficialStore}
                onClick={() => void refreshOfficialStore(officialStore.id)}>
                {syncingOfficialStore ? '同步中…' : '同步官方商店'}
              </button>
            )}
            {updateCount > 0 && nav.pluginSubTab !== 'repos' && (
              <button
                type="button"
                className="btn primary"
                onClick={async () => {
                  const res = await client.plugins.updateAllPlugins();
                  if (res.ok) {
                    const { updated, failed } = res.data;
                    if (failed.length > 0) {
                      ui.showToast(`已更新 ${updated.length} 项，${failed.length} 项失败：${failed[0].error}`);
                    } else {
                      ui.showToast(`全部 ${updated.length} 个插件已更新完成`);
                    }
                  } else ui.showToast(res.error.message);
                }}
              >
                全部更新 ({updateCount})
              </button>
            )}
            <button
              type="button"
              className="btn"
              onClick={() => void triggerLocalPreflight()}
            >
              导入 .nmp / .js
            </button>
            {nav.pluginSubTab === 'repos' && (
              <button
                type="button"
                className="btn primary"
                onClick={() => ui.openModal({ kind: 'addRepo' })}
              >
                <PlusIcon size={13} />
                <span>添加商店源</span>
              </button>
            )}
          </div>
        </div>

        {nav.pluginSubTab === 'repos' ? (
          <>
            <section>
              <div className="set-sec-head">
                <span className="set-group-title">
                  已订阅的插件仓库（{pluginsSnap.repos.length}）
                </span>
                <button
                  type="button"
                  className="set-text-btn"
                  disabled={!pluginsSnap.repos.some((repo) => repo.enabled)}
                  onClick={async () => {
                    const result = await client.plugins.syncRepo({});
                    if (!result.ok) {
                      ui.showToast(result.error.message);
                      return;
                    }
                    const failures = result.data.repos.filter((repo) => repo.enabled && repo.lastError).length;
                    ui.showToast(failures ? `${failures} 个商店源同步失败，请查看列表中的原因` : '全部可用商店源已同步');
                  }}
                >
                  全部同步
                </button>
              </div>
              {pluginsSnap.repos.length === 0 ? (
                <div className="plug-empty">
                  <div>尚未添加插件商店源</div>
                  <div style={{ fontSize: 12.5, color: 'var(--text-3)' }}>
                    输入自定义插件仓库地址（支持 GitHub 仓库或 registry.json 链接）即可同步并安装插件
                  </div>
                  <button
                    type="button"
                    className="btn primary"
                    onClick={() => ui.openModal({ kind: 'addRepo' })}
                  >
                    <PlusIcon size={13} />
                    <span>添加商店源</span>
                  </button>
                </div>
              ) : (
                <div className="set-card">
                  {pluginsSnap.repos.map((r) => (
                    <div key={r.id} className="set-row">
                      <div className="repo-row-l">
                        <span className="repo-ic">
                          <svg
                            width="15"
                            height="15"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="1.8"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          >
                            <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" />
                            <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" />
                          </svg>
                        </span>
                        <div style={{ minWidth: 0 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
                            <span className="set-row-title">{r.name}</span>
                            <span className="mini-tag">{r.official ? '官方源' : '自定义源'}</span>
                            <span style={{ fontSize: 11.5, color: 'var(--text-3)' }}>
                              {r.pluginCount} 个插件 · 上次同步：{r.lastSync}
                            </span>
                          </div>
                          <div className="set-row-sub mono ellipsis" style={{ marginTop: 3 }}>
                            {r.url}
                          </div>
                          {r.lastError && (
                            <div style={{ fontSize: 11.5, color: 'var(--accent-text)', marginTop: 4 }}>
                              {r.lastError}
                            </div>
                          )}
                        </div>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                        <button
                          type="button"
                          className="btn"
                          disabled={!r.enabled}
                          onClick={async () => {
                            const result = await client.plugins.syncRepo({ repoId: r.id });
                            if (!result.ok) {
                              ui.showToast(result.error.message);
                              return;
                            }
                            const repo = result.data.repos.find(({ id }) => id === r.id);
                            ui.showToast(repo?.lastError ?? `已同步「${r.name}」`);
                          }}
                        >
                          同步
                        </button>
                        {!r.official && <button
                          type="button"
                          className="src-ic-btn danger"
                          title="移除商店源"
                          aria-label={`移除商店源：${r.name}`}
                          onClick={async () => {
                            const result = await client.plugins.removeRepo({ repoId: r.id });
                            ui.showToast(result.ok ? `已移除商店源「${r.name}」` : result.error.message);
                          }}
                        >
                          <TrashIcon size={13} />
                        </button>}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>

            <div className="drop-hint-bar">
              <div>
                <div className="set-row-title" style={{ fontSize: 13 }}>
                  支持本地插件包拖放分流校验
                </div>
                <div className="set-row-sub">
                  拖入 <span className="mono">.nmp</span> 安装插件，拖入洛雪{' '}
                  <span className="mono">.js</span> 自动分流至音乐源
                </div>
              </div>
              <div style={{ display: 'flex', gap: 6 }}>
                <button
                  type="button"
                  className="btn"
                  onClick={() => void triggerLocalPreflight()}
                >
                  选择本地 .nmp / .js 文件
                </button>
              </div>
            </div>
          </>
        ) : (
          <>
            {nav.pluginSubTab === 'installed' && (
              <div className="plug-summary-strip">
                <div className="plug-summary-stats">
                  <span className="plug-stat-item">
                    <span className="sb-src-dot live" />
                    已启用 <span className="plug-stat-num">{enabledCount}</span> /{' '}
                    {installedList.length}
                  </span>
                  <span className="plug-stat-item">
                    活跃曲库 <span className="plug-stat-num">{activeCatalogCount}</span>
                  </span>
                  {updateCount > 0 ? (
                    <button
                      type="button"
                      className="set-text-btn"
                      onClick={() => nav.setPluginSubTab('updates')}
                    >
                      {updateCount} 个插件有新版本
                    </button>
                  ) : (
                    <span className="plug-stat-item">全部插件均为最新</span>
                  )}
                </div>
                <button
                  type="button"
                  className="set-text-btn"
                  onClick={() => nav.setPluginSubTab('store')}
                >
                  前往插件商店探索 →
                </button>
              </div>
            )}

            <div className="plug-filter-row">
              <div className="src-pills">
                {PLUGIN_CATS.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    className={`src-pill ${pluginCategory === c.id ? 'active' : ''}`}
                    onClick={() => setPluginCategory(c.id)}
                  >
                    {c.label}
                  </button>
                ))}
              </div>
              <div className="plug-search-wrap">
                <span className="plug-search-ic" aria-hidden="true">
                  <svg
                    width="13"
                    height="13"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                  >
                    <circle cx="11" cy="11" r="7" />
                    <line x1="20" y1="20" x2="16.2" y2="16.2" />
                  </svg>
                </span>
                <input
                  className="plug-search-input"
                  type="text"
                  placeholder="搜索插件名称或标签…"
                  aria-label="搜索插件"
                  value={pluginQuery}
                  onChange={(e) => setPluginQuery(e.target.value)}
                />
                {pluginQuery && (
                  <button
                    type="button"
                    className="plug-search-clear"
                    onClick={() => setPluginQuery('')}
                    aria-label="清除插件搜索"
                  >
                    <CloseIcon size={11} />
                  </button>
                )}
              </div>
            </div>

            {inStore && officialStore?.lastError && <p className="set-row-sub" role="status">{officialStore.lastError}</p>}
            {visiblePlugins.length === 0 ? (
              <div className="plug-empty">
                <div>
                  {nav.pluginSubTab === 'updates'
                    ? '所有已安装插件均为最新版本'
                    : inStore && officialStore?.lastSync === '尚未同步' && !officialStore.lastError
                      ? '正在读取官方插件商店…'
                      : inStore && pluginsSnap.repos.length === 0
                      ? '尚未配置自定义插件商店源'
                      : '未找到匹配的插件'}
                </div>
                {nav.pluginSubTab === 'store' && pluginsSnap.repos.length === 0 && (
                  <>
                    <div style={{ fontSize: 12.5, color: 'var(--text-3)' }}>
                      请先添加自定义商店地址，或直接拖入本地 .nmp 插件包安装
                    </div>
                    <button
                      type="button"
                      className="btn primary"
                      onClick={() => ui.openModal({ kind: 'addRepo' })}
                    >
                      <PlusIcon size={13} />
                      <span>添加商店源</span>
                    </button>
                  </>
                )}
                {(pluginQuery || pluginCategory !== 'all') && (
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      setPluginQuery('');
                      setPluginCategory('all');
                    }}
                  >
                    清除筛选条件
                  </button>
                )}
              </div>
            ) : (
              <div className="plugin-grid">
                {visiblePlugins.map((p) => {
                  const isInstalledTab = nav.pluginSubTab === 'installed';
                  return (
                    <div
                      key={p.id}
                      className={`p-card ${p.installed && !p.desiredEnabled ? 'disabled' : ''}`}
                      onClick={() => ui.openModal({ kind: 'pluginDetail', pluginId: p.id })}
                    >
                      <div className="p-card-top">
                        <div className="p-card-id">
                          <PluginIcon plugin={p} size={18} />
                          <div style={{ minWidth: 0 }}>
                            <div className="p-title-line">
                              <span className="p-name ellipsis">{p.name}</span>
                              {p.official && <span className="p-verified">官方</span>}
                            </div>
                            <div className="p-meta-line mono">
                              <span>v{inStore ? p.storeVersion ?? p.version : p.version}</span>
                              {inStore && p.installed && p.storeVersion !== undefined && p.storeVersion !== p.version && (
                                <span>· 已装 v{p.version}</span>
                              )}
                              {!inStore && p.hasUpdate && p.candidateVersion && (
                                <span style={{ color: 'var(--accent-text)', fontWeight: 600 }}>
                                  → v{p.candidateVersion}
                                </span>
                              )}
                              <span>·</span>
                              <span className="ellipsis">{p.publisherName}</span>
                            </div>
                          </div>
                        </div>

                        <div className="p-card-ctrl" onClick={(e) => e.stopPropagation()}>
                          {isInstalledTab ? (
                            <>
                              {p.hasUpdate && (
                                <button
                                  type="button"
                                  className="get-pill update"
                                  disabled={pluginActionId !== undefined}
                                  onClick={() => void handleUpdatePlugin(p.id)}
                                >
                                  {pluginActionId === p.id ? '更新中…' : '更新'}
                                </button>
                              )}
                              <button
                                type="button"
                                role="switch"
                                aria-checked={p.desiredEnabled && p.state === 'ready'}
                                aria-label={`${p.desiredEnabled ? '停用' : '启用'} ${p.name}`}
                                className={`switch ${p.desiredEnabled && p.state === 'ready' ? 'on' : ''}`}
                                onClick={() =>
                                  void handleTogglePluginEnable(p.id, !p.desiredEnabled)
                                }
                              />
                            </>
                          ) : p.installed ? (
                            p.hasUpdate ? (
                              <button
                                type="button"
                                className="get-pill update"
                                disabled={pluginActionId !== undefined}
                                onClick={() => void handleUpdatePlugin(p.id)}
                              >
                                {pluginActionId === p.id ? '更新中…' : `更新 v${p.candidateVersion}`}
                              </button>
                            ) : (
                              <button
                                type="button"
                                className="get-pill done"
                                onClick={() => nav.setPluginSubTab('installed')}
                              >
                                已安装
                              </button>
                            )
                          ) : (
                            <button
                              type="button"
                              className="get-pill install"
                              disabled={pluginActionId !== undefined}
                              onClick={async () => {
                                setPluginActionId(p.id);
                                try {
                                  const result = await client.plugins.installFromStore({ pluginId: p.id });
                                  if (!result.ok) {
                                    ui.showToast(result.error.message);
                                    return;
                                  }
                                  const enableRes = await client.plugins.setEnabled({
                                    pluginId: p.id,
                                    enabled: true,
                                  });
                                  if (enableRes.ok) {
                                    ui.showToast(`已安装并启用「${p.name}」`);
                                  } else if (enableRes.error.code === 'PLUGIN_PERMISSION_REQUIRED') {
                                    ui.openModal({ kind: 'pluginPermission', pluginId: p.id, mode: 'enable' });
                                  } else {
                                    ui.showToast(`已安装「${p.name}」，但启用失败：${enableRes.error.message}`);
                                  }
                                } finally { setPluginActionId(undefined); }
                              }}
                            >
                              {pluginActionId === p.id ? '安装中…' : '安装'}
                            </button>
                          )}
                        </div>
                      </div>

                      <div className="p-desc">{p.description}</div>
                      {inStore && (
                        <div className="p-meta-line">
                          <span>{PLUGIN_CATS.find(({ id }) => id === p.kind)?.label}</span>
                          <span>·</span>
                          <span>{p.minAppVersion === '0.0.0' ? '最低版本未声明' : `最低版本 v${p.minAppVersion}`}</span>
                        </div>
                      )}

                      <div className="p-card-foot">
                        <div className="chips" style={{ gap: 5 }}>
                          {p.tags.slice(0, 3).map((t) => (
                            <span key={t} className="mini-tag">
                              {t}
                            </span>
                          ))}
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                          {p.state === 'faulted' || p.state === 'invalid' ? (
                            <span className="local-missing-badge" style={{ marginLeft: 0 }}>
                              {p.state === 'invalid' ? '包无效' : '运行故障'}
                            </span>
                          ) : (
                            <span style={{ fontSize: 11, color: 'var(--text-3)' }}>
                              {p.installed
                                ? p.state === 'starting'
                                  ? '启动中…'
                                  : p.desiredEnabled
                                    ? '运行中'
                                    : '已停用'
                                : p.official
                                  ? '官方源'
                                  : '社区源'}
                            </span>
                          )}
                          <button
                            type="button"
                            className="src-ic-btn"
                            style={{ width: 24, height: 24 }}
                            title="插件详情、权限与回退"
                            aria-label={`插件详情：${p.name}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              ui.openModal({ kind: 'pluginDetail', pluginId: p.id });
                            }}
                          >
                            <GearIcon size={12} />
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}
      </>
    );
  };

  const renderKeyCaps = (keys: string) => {
    const parts = keys
      .split('+')
      .map((s) => s.trim())
      .filter(Boolean);
    return (
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
        {parts.map((part, i) => (
          <React.Fragment key={`${part}_${i}`}>
            {i > 0 && <span style={{ opacity: 0.45 }}>+</span>}
            <kbd
              style={{
                padding: '1px 6px',
                borderRadius: 5,
                background: 'var(--fill-2)',
                border: '1px solid var(--border-1)',
                fontSize: 11.5,
                fontFamily: 'var(--font-mono)',
              }}
            >
              {part}
            </kbd>
          </React.Fragment>
        ))}
      </span>
    );
  };

  const renderKeysPanel = () => (
    <>
      <section>
        <div className="set-sec-head">
          <span className="set-group-title">全局快捷键</span>
          <button
            type="button"
            className="set-text-btn"
            onClick={async () => {
              const result = await client.settings.resetShortcuts();
              if (!result.ok) ui.showToast(result.error.message);
              else ui.showToast(result.data.globalShortcuts.some((binding) => binding.conflict)
                ? '已恢复默认值，部分快捷键无法注册，请查看列表'
                : '已恢复默认全局快捷键');
            }}
          >
            一键恢复默认
          </button>
        </div>
        <div className="set-card" style={{ marginBottom: 12 }}>
          <div className="set-row">
            <div>
              <div className="set-row-title">启用全局快捷键</div>
              <div className="set-row-sub">
                在 Electron 桌面端通过系统 GlobalShortcut 注册；点击右侧键帽即可录制新组合键
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={settings.globalKeysEnabled}
              className={`switch ${settings.globalKeysEnabled ? 'on' : ''}`}
              onClick={() => {
                const next = !settings.globalKeysEnabled;
                if (!next && ui.recordingShortcutId) {
                  ui.setRecordingShortcutId(null);
                }
                patchSettings({ globalKeysEnabled: next });
              }}
            />
          </div>
        </div>

        <div className={`set-card kbd-card ${settings.globalKeysEnabled ? '' : 'disabled'}`}>
          {settings.globalShortcuts.map((sc) => {
            const isRec = ui.recordingShortcutId === sc.id;
            return (
              <div key={sc.id} className="kbd-row">
                <div style={{ minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <span className="set-row-title">{sc.name}</span>
                    {sc.conflict && (
                      <span className="local-missing-badge" style={{ marginLeft: 0 }}>
                        系统冲突
                      </span>
                    )}
                  </div>
                  <div className="set-row-sub">
                    {sc.conflict ? '该组合键已被系统或其他应用占用，请点击右侧重新录制' : sc.desc}
                  </div>
                </div>
                <div className="kbd-right">
                  <button
                    type="button"
                    disabled={!settings.globalKeysEnabled}
                    className={`kbd-recorder ${isRec ? 'recording' : ''} ${!sc.keys && !isRec ? 'empty' : ''}`}
                    onClick={() => ui.setRecordingShortcutId(isRec ? null : sc.id)}
                  >
                    {isRec
                      ? '请按下组合键… (Esc 取消)'
                      : sc.keys
                      ? renderKeyCaps(sc.keys)
                      : '点击录制'}
                  </button>
                  {sc.keys ? (
                    <button
                      type="button"
                      className="kbd-clear-ic"
                      aria-label={`清除 ${sc.name} 快捷键`}
                      onClick={() => {
                        const next = settings.globalShortcuts.map((x) =>
                          x.id === sc.id ? { ...x, keys: '' } : x
                        );
                        patchSettings({ globalShortcuts: next });
                      }}
                    >
                      <CloseIcon size={12} />
                    </button>
                  ) : (
                    <span style={{ width: 26, display: 'inline-block' }} />
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      <section>
        <div className="set-sec-head">
          <span className="set-group-title">应用内键盘导航与局内快捷键</span>
          <span className="set-sec-hint">仅在主窗口聚焦且不在输入框时生效</span>
        </div>
        <div className="set-card">
          {LOCAL_SHORTCUTS.map((sc) => (
            <div key={sc.name} className="kbd-row">
              <div>
                <div className="set-row-title">{sc.name}</div>
                <div className="set-row-sub">{sc.desc}</div>
              </div>
              <span className="kbd-static mono">{sc.key}</span>
            </div>
          ))}
        </div>
      </section>
    </>
  );

  const renderSystemPanel = () => (
    <>
      <AppUpdateSettings />
      <section>
        <div className="set-sec-head">
          <span className="set-group-title">窗口行为</span>
        </div>
        <div className="set-card">
          <div className="set-row">
            <div>
              <div className="set-row-title">关闭主窗口时最小化到托盘</div>
              <div className="set-row-sub">
                {settings.minimizeToTray
                  ? '当前：点击关闭按钮将隐藏到系统托盘继续后台播放'
                  : '当前：点击关闭按钮将保存播放进度并直接退出应用'}
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={settings.minimizeToTray}
              className={`switch ${settings.minimizeToTray ? 'on' : ''}`}
              onClick={() => patchSettings({ minimizeToTray: !settings.minimizeToTray })}
            />
          </div>
        </div>
      </section>

      <section>
        <div className="set-sec-head">
          <span className="set-group-title">性能与系统集成</span>
        </div>
        <div className="set-card">
          <div className="set-row">
            <div>
              <div className="set-row-title">页面与列表预加载</div>
              <div className="set-row-sub">减少发现页与歌单切换时的白屏闪烁</div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={settings.pagePreload}
              className={`switch ${settings.pagePreload ? 'on' : ''}`}
              onClick={() => patchSettings({ pagePreload: !settings.pagePreload })}
            />
          </div>
          <div className="set-row">
            <div>
              <div className="set-row-title">系统媒体控件高清封面</div>
              <div className="set-row-sub">向 Windows SMTC / macOS Now Playing 传递高分辨率封面</div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={settings.hdMediaCover}
              className={`switch ${settings.hdMediaCover ? 'on' : ''}`}
              onClick={() => patchSettings({ hdMediaCover: !settings.hdMediaCover })}
            />
          </div>
          <div className="set-row">
            <div>
              <div className="set-row-title">导出脱敏诊断报告</div>
              <div className="set-row-sub">收集插件版本、当前音源代次与播放状态（不含本地敏感路径或密钥）</div>
            </div>
            <button
              type="button"
              className="btn"
              onClick={async () => {
                const res = await client.diagnostics.saveSummary();
                if (res.ok) ui.showToast(`已导出脱敏诊断报告：${res.data.fileName}`);
                else if (res.error.code !== 'CANCELLED') ui.showToast(res.error.message);
              }}
            >
              导出诊断
            </button>
          </div>
        </div>
      </section>
    </>
  );

  const renderActivePanel = () => {
    switch (nav.settingsTab) {
      case 'appearance':
        return renderAppearancePanel();
      case 'audio':
        return renderAudioPanel();
      case 'lyrics':
        return renderLyricsPanel();
      case 'sources':
        return renderSourcesPanel();
      case 'plugins':
        return renderPluginsPanel();
      case 'keys':
        return renderKeysPanel();
      case 'system':
        return renderSystemPanel();
      case 'storage':
        return <StorageSettingsPanel />;
      case 'network':
        return <NetworkSettingsPanel />;
      case 'ai':
        return <AiSettingsPanel />;
      case 'cloud':
        return <CloudSettingsPanel />;
    }
  };

  return (
    <div className="settings-shell">
      <div className="page-header">
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 12 }}>
          <h1 className="h1">设置</h1>
          {activeGroup && activeItem && (
            <span className="set-breadcrumb" aria-label="当前设置分类">
              {activeGroup.title} / {activeItem.label}
            </span>
          )}
        </div>
      </div>
      <div className="settings-grid">
        <nav className="set-nav" aria-label="设置分类导航">
          {settingGroups.map((group) => {
            if (group.collapsible) {
              return (
                <div key={group.id} className="set-nav-group set-nav-group-more">
                  <button
                    type="button"
                    className={`set-nav-collapse-btn ${isMoreOpen ? 'open' : ''}`}
                    aria-expanded={isMoreOpen}
                    onClick={() => setMoreExpanded((v) => !v)}
                  >
                    <span>
                      {group.title}
                      <span className="set-nav-count">{group.items.length}</span>
                    </span>
                    <span className="set-nav-chev">
                      <ChevDownIcon size={12} />
                    </span>
                  </button>
                  {isMoreOpen && (
                    <div className="set-nav-items">
                      {group.items.map((t) => (
                        <button
                          key={t.id}
                          type="button"
                          className={`sb-item ${nav.settingsTab === t.id ? 'active' : ''}`}
                          onClick={() => nav.openSettingsTab(t.id)}
                        >
                          <span className="sb-left">
                            {t.icon}
                            <span className="sb-text">{t.label}</span>
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              );
            }

            return (
              <div key={group.id} className="set-nav-group">
                <div className="set-nav-group-label">{group.title}</div>
                <div className="set-nav-items">
                  {group.items.map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      className={`sb-item ${nav.settingsTab === t.id ? 'active' : ''}`}
                      onClick={() => nav.openSettingsTab(t.id)}
                    >
                      <span className="sb-left">
                        {t.icon}
                        <span className="sb-text">{t.label}</span>
                      </span>
                      {t.badge && <span className="sb-pill upd">{t.badge}</span>}
                    </button>
                  ))}
                </div>
              </div>
            );
          })}
        </nav>
        <div className="set-body">
          <div key={nav.settingsTab} className="set-panel-stage">
            {renderActivePanel()}
          </div>
        </div>
      </div>
    </div>
  );
};
