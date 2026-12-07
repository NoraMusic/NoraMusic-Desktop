import React, { useState } from 'react';
import type { DesktopSettings, PluginKind, Quality } from '../../shared';
import {
  useCapabilities,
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
import { useUI } from '../state/UIContext';
import {
  ChevDownIcon,
  CloseIcon,
  GearIcon,
  LyricLinesIcon,
  PingIcon,
  PluginTypeIcon,
  PlusIcon,
  SignalIcon,
  TrashIcon,
} from '../components/Icons';

const PLUGIN_CATS: Array<{ id: 'all' | PluginKind; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'catalog', label: '曲库' },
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

export const SettingsPage: React.FC = () => {
  const client = useDesktopClient();
  const capabilities = useCapabilities();
  const settings = useDesktopSettings();
  const pluginsSnap = usePluginsSnapshot();
  const sourcesSnap = useSourcesSnapshot();
  const winState = useWindowState();
  const nav = useNavigation();
  const ui = useUI();

  const [sourceFilter, setSourceFilter] = useState<'all' | 'lx' | 'ceru'>('all');
  const [testingAllSources, setTestingAllSources] = useState(false);
  const [pluginCategory, setPluginCategory] = useState<'all' | PluginKind>('all');
  const [pluginQuery, setPluginQuery] = useState('');
  const [moreExpanded, setMoreExpanded] = useState(false);

  const updateCount = pluginsSnap.plugins.filter((p) => p.installed && p.hasUpdate).length;

  type SettingsTabItem = {
    id: SettingsTab;
    label: string;
    badge?: string;
    roadmap?: boolean;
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
      id: 'more_roadmap',
      title: '更多扩展',
      collapsible: true,
      items: [
        {
          id: 'storage',
          label: '下载与存储',
          roadmap: !capabilities.downloads,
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
          roadmap: !capabilities.networkProxy,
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
          roadmap: !capabilities.aiAssistant,
          icon: tabIcon(
            <path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3z" />
          ),
        },
        {
          id: 'cloud',
          label: '云同步',
          roadmap: !capabilities.cloudSync,
          icon: tabIcon(
            <path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z" />
          ),
        },
      ],
    },
  ];

  const activeGroup = settingGroups.find((g) => g.items.some((i) => i.id === nav.settingsTab));
  const activeItem = activeGroup?.items.find((i) => i.id === nav.settingsTab);
  const isMoreOpen = moreExpanded || activeGroup?.id === 'more_roadmap';

  const patchSettings = (patch: Partial<DesktopSettings>) => {
    void client.settings.patch(patch);
  };

  const renderAppearancePanel = () => (
    <>
      <section>
        <div className="set-sec-head">
          <span className="set-group-title">窗口标题栏风格</span>
          <span style={{ fontSize: 11.5, color: 'var(--text-3)' }}>
            保留对应平台的原生窗口控制排布
          </span>
        </div>
        <div className="set-card" style={{ padding: 14 }}>
          <div className="os-grid" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <button
              type="button"
              className={`btn ${settings.osStyle === 'macos' ? 'primary' : ''}`}
              style={{ justifyContent: 'space-between', padding: '12px 14px' }}
              onClick={() => patchSettings({ osStyle: 'macos' })}
            >
              <span>macOS 红绿灯</span>
              <span className="mono" style={{ fontSize: 11 }}>22px 圆角</span>
            </button>
            <button
              type="button"
              className={`btn ${settings.osStyle === 'windows' ? 'primary' : ''}`}
              style={{ justifyContent: 'space-between', padding: '12px 14px' }}
              onClick={() => patchSettings({ osStyle: 'windows' })}
            >
              <span>Windows 11 三键</span>
              <span className="mono" style={{ fontSize: 11 }}>12px 圆角</span>
            </button>
          </div>
        </div>
      </section>

      <section>
        <div className="set-sec-head">
          <span className="set-group-title">主题色与明暗模式</span>
        </div>
        <div className="set-card">
          <div className="set-row">
            <div>
              <div className="set-row-title">外观模式</div>
              <div className="set-row-sub">深浅主题与全部品牌色组合均通过 WCAG AA 对比度校验</div>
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

          <div className="set-row" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 10 }}>
            <div className="set-row-title">品牌强调色</div>
            <div className="accent-grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 10 }}>
              {ACCENTS.map((a, idx) => (
                <button
                  key={a.name}
                  type="button"
                  className={`btn ${settings.accentIdx === idx ? 'primary' : ''}`}
                  style={{ justifyContent: 'center', gap: 8 }}
                  onClick={() => patchSettings({ accentIdx: idx })}
                >
                  <span
                    style={{
                      width: 12,
                      height: 12,
                      borderRadius: 999,
                      background: a.vivid,
                      border: '1px solid rgba(255,255,255,0.45)',
                    }}
                  />
                  <span>{a.name}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="set-row">
            <div>
              <div className="set-row-title">液态玻璃通透度</div>
              <div className="set-row-sub">仅作用于侧边栏、顶栏、播放岛与浮层；开启系统减弱透明度时自动退化为纯色</div>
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
    </>
  );

  const renderAudioPanel = () => (
    <>
      <section>
        <div className="set-sec-head">
          <span className="set-group-title">在线流媒体优先音质</span>
          <span style={{ fontSize: 11.5, color: 'var(--text-3)' }}>
            按偏好音质为上限，与当前 LX 音源能力取交集向下协商
          </span>
        </div>
        <div className="set-card">
          <div className="set-row">
            <div>
              <div className="set-row-title">偏好音质上限</div>
              <div className="set-row-sub">本地音频文件始终按原始编码无损直出</div>
            </div>
            <div className="seg-control">
              {QUALITY_OPTIONS.map((q) => (
                <button
                  key={q.value}
                  type="button"
                  className={`seg-tab ${settings.prefQuality === q.value ? 'active' : ''}`}
                  onClick={() => {
                    patchSettings({ prefQuality: q.value });
                    ui.showToast(`在线偏好音质已切换为 ${q.label}`);
                  }}
                >
                  {q.label}
                </button>
              ))}
            </div>
          </div>
          <div className="set-row">
            <div>
              <div className="set-row-title">切歌平滑淡入淡出</div>
              <div className="set-row-sub">在音频页内部执行短时音量平滑过渡</div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={settings.crossfade}
              className={`switch ${settings.crossfade ? 'on' : ''}`}
              onClick={() => patchSettings({ crossfade: !settings.crossfade })}
            />
          </div>
        </div>
      </section>

      <section>
        <div className="set-sec-head">
          <span className="set-group-title">高级音频能力（规划中）</span>
          <span className="roadmap-pill">第三轮迭代</span>
        </div>
        <div className="set-card">
          <div className="set-row">
            <div>
              <div className="set-row-title">专业 10 段 EQ / 独占输出 / A/B 盲听 / DLNA</div>
              <div className="set-row-sub">
                将在双端核心播放链路稳定后，沿同一 AudioEngine 契约分别验证系统独占与投屏能力。
              </div>
            </div>
          </div>
        </div>
      </section>
    </>
  );

  const renderLyricsPanel = () => {
    const fontStack =
      settings.lrcFonts
        .map((id) => LRC_FONT_OPTIONS.find((o) => o.id === id)?.family)
        .filter(Boolean)
        .join(', ') || 'inherit';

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

    return (
      <>
        <section>
          <div className="set-sec-head">
            <span className="set-group-title">桌面歌词实时预览</span>
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                type="button"
                className="btn"
                onClick={async () => {
                  await client.settings.resetLyrics();
                  ui.showToast('已恢复歌词默认样式');
                }}
              >
                恢复默认
              </button>
              <button
                type="button"
                className="btn primary"
                onClick={async () => {
                  await client.settings.patch({
                    dlFontSize: settings.lrcSize,
                    dlAlign: settings.lrcAlign,
                    dlUseCustomStyle: true,
                  });
                  await client.app.toggleDesktopLyric(true);
                  ui.showToast('已将自定义样式同步至桌面歌词窗口');
                }}
              >
                应用到桌面歌词
              </button>
            </div>
          </div>

          <div
            className="set-card"
            style={{
              padding: 20,
              background: 'linear-gradient(135deg, #1b1d27 0%, #2a2433 100%)',
              textAlign: settings.lrcAlign,
            }}
          >
            {settings.lrcAlwaysSongInfo && (
              <div style={{ fontSize: 12, color: 'rgba(255,255,255,0.68)', marginBottom: 6 }}>
                七里香 — 周杰伦
              </div>
            )}
            <div
              style={{
                display: 'inline-block',
                padding: settings.lrcMaskOn ? '6px 14px' : 0,
                borderRadius: 10,
                background: settings.lrcMaskOn ? settings.lrcMaskColor : 'transparent',
                fontFamily: fontStack,
                fontSize: `${settings.lrcSize}px`,
                fontWeight: settings.lrcWeight,
                color: settings.lrcColor,
                textShadow: `0 2px 14px ${settings.lrcShadow}`,
              }}
            >
              雨下整夜我的爱溢出就像雨水
            </div>
            {settings.lrcShowTrans && (
              <div style={{ fontSize: 13.5, color: 'rgba(245,245,247,0.72)', marginTop: 6 }}>
                Rain falls all night, my love overflows like rainwater
              </div>
            )}
          </div>
        </section>

        <section>
          <div className="set-sec-head">
            <span className="set-group-title">桌面歌词窗口与样式</span>
          </div>
          <div className="set-card">
            <div className="set-row">
              <div>
                <div className="set-row-title">显示独立桌面歌词</div>
                <div className="set-row-sub">
                  锁定后启用鼠标穿透，可随时从此处、托盘或快捷键解锁
                </div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                {winState.desktopLyricLocked && (
                  <button
                    type="button"
                    className="btn primary"
                    onClick={() => void client.app.setDesktopLyricLocked(false)}
                  >
                    解锁桌面歌词
                  </button>
                )}
                <button
                  type="button"
                  role="switch"
                  aria-checked={winState.desktopLyricVisible}
                  className={`switch ${winState.desktopLyricVisible ? 'on' : ''}`}
                  onClick={() => void client.app.toggleDesktopLyric()}
                />
              </div>
            </div>

            <div className="set-row">
              <div className="set-row-title">字体栈（多选回退）</div>
              <div className="chips">
                {LRC_FONT_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    className={`chip ${settings.lrcFonts.includes(opt.id) ? 'active' : ''}`}
                    onClick={() => toggleFont(opt.id)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="set-row">
              <div className="set-row-title">字号与字重</div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <button
                  type="button"
                  className="btn"
                  onClick={() =>
                    patchSettings({ lrcSize: Math.max(16, settings.lrcSize - 2) })
                  }
                >
                  A-
                </button>
                <span className="mono" style={{ minWidth: 42, textAlign: 'center' }}>
                  {settings.lrcSize}px
                </span>
                <button
                  type="button"
                  className="btn"
                  onClick={() =>
                    patchSettings({ lrcSize: Math.min(44, settings.lrcSize + 2) })
                  }
                >
                  A+
                </button>
                <select
                  className="input"
                  style={{ width: 130 }}
                  aria-label="歌词字重"
                  value={settings.lrcWeight}
                  onChange={(e) => patchSettings({ lrcWeight: e.target.value })}
                >
                  {LRC_WEIGHTS.map((w) => (
                    <option key={w.value} value={w.value}>
                      {w.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="set-row">
              <div className="set-row-title">对齐方式与颜色</div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <div className="seg-control">
                  {(['left', 'center', 'right'] as const).map((al) => (
                    <button
                      key={al}
                      type="button"
                      className={`seg-tab ${settings.lrcAlign === al ? 'active' : ''}`}
                      onClick={() => patchSettings({ lrcAlign: al })}
                    >
                      {al === 'left' ? '居左' : al === 'center' ? '居中' : '居右'}
                    </button>
                  ))}
                </div>
                <input
                  type="color"
                  aria-label="歌词文字颜色"
                  value={settings.lrcColor}
                  onChange={(e) => patchSettings({ lrcColor: e.target.value })}
                  style={{ width: 32, height: 28, border: 0, background: 'transparent', cursor: 'pointer' }}
                />
              </div>
            </div>

            <div className="set-row">
              <div className="set-row-title">显示译文 / 双行歌词 / 常驻歌名</div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 12 }}>
                  <input
                    type="checkbox"
                    checked={settings.lrcShowTrans}
                    onChange={(e) => patchSettings({ lrcShowTrans: e.target.checked })}
                  />
                  翻译
                </label>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 12 }}>
                  <input
                    type="checkbox"
                    checked={settings.lrcDoubleLine}
                    onChange={(e) => patchSettings({ lrcDoubleLine: e.target.checked })}
                  />
                  双行
                </label>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 12 }}>
                  <input
                    type="checkbox"
                    checked={settings.lrcAlwaysSongInfo}
                    onChange={(e) => patchSettings({ lrcAlwaysSongInfo: e.target.checked })}
                  />
                  常驻歌名
                </label>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 12 }}>
                  <input
                    type="checkbox"
                    checked={settings.lrcMaskOn}
                    onChange={(e) => patchSettings({ lrcMaskOn: e.target.checked })}
                  />
                  底框遮罩
                </label>
              </div>
            </div>
          </div>
        </section>
      </>
    );
  };

  const renderSourcesPanel = () => {
    const activeSrc = sourcesSnap.sources.find((s) => s.active);
    const lxCount = sourcesSnap.sources.filter((s) => s.protocol === 'lx').length;
    const ceruCount = sourcesSnap.sources.filter((s) => s.protocol === 'ceru').length;
    const filtered = sourcesSnap.sources.filter(
      (s) => sourceFilter === 'all' || s.protocol === sourceFilter
    );

    const handleActivateSource = async (sourceId: string) => {
      const res = await client.sources.activate({ sourceId });
      if (res.ok) {
        const s = res.data.sources.find((x) => x.id === sourceId);
        ui.showToast(`已切换当前 LX 音源：${s?.name || ''}`);
      } else if (res.error.code === 'PLUGIN_PERMISSION_REQUIRED') {
        ui.openModal({ kind: 'sourcePermission', sourceId, activateAfter: true });
      } else {
        ui.showToast(res.error.message);
      }
    };

    return (
      <>
        <section>
          <div className="set-sec-head">
            <span className="set-group-title">当前主播放音源（单激活）</span>
            <span style={{ fontSize: 11.5, color: 'var(--text-3)' }}>
              任意时刻最多激活 1 个 LX 2.0.0 音源；本地音乐不依赖在线音源
            </span>
          </div>

          {activeSrc ? (
            <div className="src-hero">
              <div className="src-hero-l">
                <div className="src-hero-icon">
                  <SignalIcon size={20} />
                </div>
                <div className="src-hero-meta">
                  <div className="src-hero-title-row">
                    <span className="src-hero-name">{activeSrc.name}</span>
                    {activeSrc.lastTest && (
                      <span
                        className={`src-live-pill ${activeSrc.lastTest.latencyMs > 70 ? 'slow' : ''}`}
                      >
                        <span className="src-live-dot" />
                        <span className="mono">{activeSrc.lastTest.latencyMs}ms</span>
                      </span>
                    )}
                    <span className="mini-tag">
                      {activeSrc.protocol.toUpperCase()} · v{activeSrc.version}
                    </span>
                  </div>
                  <div className="src-hero-sub">
                    <span>音质：{activeSrc.qualities.join(' / ')}</span>
                    <span>·</span>
                    <span>平台：{activeSrc.platforms.join(' / ')}</span>
                    {activeSrc.lastTest && (
                      <>
                        <span>·</span>
                        <span>{activeSrc.lastTest.message}</span>
                      </>
                    )}
                  </div>
                </div>
              </div>
              <div className="src-hero-acts">
                <button
                  type="button"
                  className="btn"
                  disabled={testingAllSources}
                  onClick={async () => {
                    setTestingAllSources(true);
                    await client.sources.testAllSources();
                    setTestingAllSources(false);
                    ui.showToast('全部支持音源握手与样本测试已完成');
                  }}
                >
                  <PingIcon size={13} />
                  <span>{testingAllSources ? '测试中…' : '全部测试'}</span>
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={async () => {
                    await client.sources.deactivate();
                    ui.showToast('已停用当前在线音源（本地播放仍可用）');
                  }}
                >
                  停用
                </button>
                <button
                  type="button"
                  className="btn primary"
                  onClick={() => ui.openModal({ kind: 'importSource', initialMode: 'url' })}
                >
                  <PlusIcon size={13} />
                  <span>导入音源</span>
                </button>
              </div>
            </div>
          ) : (
            <div className="plug-empty">
              <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-1)' }}>
                尚未激活在线播放音源
              </div>
              <div>
                导入并激活一个 LX 2.0.0 `.js` 音源后即可播放搜索与发现页的线上曲目；本地资料库随时可用。
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  type="button"
                  className="btn primary"
                  onClick={() => ui.openModal({ kind: 'importSource', initialMode: 'url' })}
                >
                  导入音源
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={() => ui.openModal({ kind: 'importSource', initialMode: 'file' })}
                >
                  导入本地 .js
                </button>
              </div>
            </div>
          )}
        </section>

        <section>
          <div className="src-filter-bar">
            <div className="src-pills">
              <button
                type="button"
                className={`src-pill ${sourceFilter === 'all' ? 'active' : ''}`}
                onClick={() => setSourceFilter('all')}
              >
                全部音源 <span className="cnt">{sourcesSnap.sources.length}</span>
              </button>
              <button
                type="button"
                className={`src-pill ${sourceFilter === 'lx' ? 'active' : ''}`}
                onClick={() => setSourceFilter('lx')}
              >
                LX 2.0.0（首版支持） <span className="cnt">{lxCount}</span>
              </button>
              <button
                type="button"
                className={`src-pill ${sourceFilter === 'ceru' ? 'active' : ''}`}
                onClick={() => setSourceFilter('ceru')}
              >
                澜音协议（规划） <span className="cnt">{ceruCount}</span>
              </button>
            </div>
            <button
              type="button"
              className="set-text-btn"
              onClick={() => ui.openModal({ kind: 'importSource', initialMode: 'file' })}
            >
              导入本地 .js 脚本
            </button>
          </div>

          <div className="set-card">
            {filtered.map((s) => (
              <div
                key={s.id}
                className={`src-row ${s.active ? 'active' : ''}`}
                onClick={() => void handleActivateSource(s.id)}
              >
                <div className="src-row-l">
                  <span className={`radio-dot ${s.active ? 'on' : ''}`} />
                  <span className={`src-eng-badge ${s.protocol === 'lx' ? 'lx' : 'ceru'}`}>
                    {s.protocol === 'lx' ? 'LX' : '澜音'}
                  </span>
                  <div className="src-row-info">
                    <div className="src-row-head">
                      <span className="set-row-title">{s.name}</span>
                      {s.active && <span className="src-active-tag">使用中</span>}
                      {!s.supportedInV1 && <span className="roadmap-pill">后续规划</span>}
                      {s.pendingOrigins.length > 0 && (
                        <span className="local-missing-badge">待确认域</span>
                      )}
                      <span className="mono" style={{ fontSize: 11, color: 'var(--text-3)' }}>
                        v{s.version}
                      </span>
                    </div>
                    <div className="src-row-desc">{s.description}</div>
                    <div className="src-row-tags">
                      {s.qualities.map((q) => (
                        <span key={q} className={`src-q-tag ${q === 'flac24bit' ? 'hi' : ''}`}>
                          {q}
                        </span>
                      ))}
                      {s.platforms.map((pl) => (
                        <span key={pl} className="mini-tag" style={{ fontSize: 10.5, padding: '1px 6px' }}>
                          {pl}
                        </span>
                      ))}
                      {s.lastTest && (
                        <span style={{ fontSize: 11, color: 'var(--text-3)' }}>
                          · {s.lastTest.message}
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                <div className="src-row-r" onClick={(e) => e.stopPropagation()}>
                  {s.lastTest && (
                    <span
                      className={`src-ping ${s.lastTest.latencyMs <= 50 ? 'fast' : 'mid'} mono`}
                    >
                      {s.lastTest.latencyMs}ms
                    </span>
                  )}
                  <div className="src-row-acts">
                    {s.pendingOrigins.length > 0 && (
                      <button
                        type="button"
                        className="btn"
                        style={{ padding: '4px 9px', fontSize: 11.5 }}
                        onClick={() =>
                          ui.openModal({
                            kind: 'sourcePermission',
                            sourceId: s.id,
                            activateAfter: false,
                          })
                        }
                      >
                        确认域
                      </button>
                    )}
                    {s.supportedInV1 && (
                      <button
                        type="button"
                        className="src-ic-btn"
                        title="测试此音源握手与解址"
                        aria-label={`测试音源：${s.name}`}
                        onClick={async () => {
                          const res = await client.sources.testSource({ sourceId: s.id });
                          if (res.ok && res.data.lastTest) {
                            ui.showToast(`${s.short}：${res.data.lastTest.message}`);
                          }
                        }}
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
                        onClick={async () => {
                          await client.sources.removeSource({ sourceId: s.id });
                          ui.showToast(`已移除音源「${s.name}」`);
                        }}
                      >
                        <TrashIcon size={13} />
                      </button>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </section>
      </>
    );
  };

  const renderPluginsPanel = () => {
    const installedList = pluginsSnap.plugins.filter((p) => p.installed);
    const enabledCount = installedList.filter((p) => p.desiredEnabled && p.state === 'ready').length;
    const activeCatalogCount = installedList.filter(
      (p) => p.kind === 'catalog' && p.desiredEnabled && p.state === 'ready'
    ).length;

    const q = pluginQuery.trim().toLowerCase();
    const visiblePlugins = pluginsSnap.plugins.filter((p) => {
      if (nav.pluginSubTab === 'installed' && !p.installed) return false;
      if (nav.pluginSubTab === 'updates' && !(p.installed && p.hasUpdate)) return false;
      if (pluginCategory !== 'all' && p.kind !== pluginCategory) return false;
      if (q) {
        const hay = `${p.name} ${p.short} ${p.description} ${p.tags.join(' ')} ${p.publisherName}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const triggerLocalPreflight = async (fileName: string) => {
      const res = await client.plugins.preflightImport({ fileName });
      if (res.ok) {
        ui.openModal({ kind: 'pluginImportPreflight', preflight: res.data });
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
      const res = await client.plugins.updatePlugin({ pluginId });
      if (res.ok) {
        const p = res.data.plugins.find((x) => x.id === pluginId);
        ui.showToast(`已更新「${p?.name || '插件'}」至 v${p?.version}`);
      } else if (res.error.code === 'PLUGIN_PERMISSION_REQUIRED') {
        ui.openModal({ kind: 'pluginPermission', pluginId, mode: 'update' });
      } else {
        ui.showToast(res.error.message);
      }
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
            {updateCount > 0 && nav.pluginSubTab !== 'repos' && (
              <button
                type="button"
                className="btn primary"
                onClick={async () => {
                  const res = await client.plugins.updateAllPlugins();
                  if (res.ok) {
                    const { updated, failed } = res.data;
                    if (failed.length > 0) {
                      ui.showToast(
                        `已更新 ${updated.length} 项；${failed.length} 项需要确认新增权限`
                      );
                      ui.openModal({
                        kind: 'pluginPermission',
                        pluginId: failed[0].pluginId,
                        mode: 'update',
                      });
                    } else {
                      ui.showToast(`全部 ${updated.length} 个插件已更新完成`);
                    }
                  }
                }}
              >
                全部更新 ({updateCount})
              </button>
            )}
            <button
              type="button"
              className="btn"
              onClick={() => void triggerLocalPreflight('demo-catalog-v1.nmp')}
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
                  onClick={async () => {
                    await client.plugins.syncRepo({});
                    ui.showToast('全部商店源索引已刷新');
                  }}
                >
                  全部同步
                </button>
              </div>
              <div className="set-card">
                {pluginsSnap.repos.map((r) => (
                  <div key={r.id} className="set-row">
                    <div className="repo-row-l">
                      <span className={`repo-ic ${r.official ? 'official' : ''}`}>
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
                          <span className={r.official ? 'src-active-tag' : 'mini-tag'}>
                            {r.official ? '官方内置' : '第三方源'}
                          </span>
                          <span style={{ fontSize: 11.5, color: 'var(--text-3)' }}>
                            {r.pluginCount} 个插件 · 上次同步：{r.lastSync}
                          </span>
                        </div>
                        <div className="set-row-sub mono ellipsis" style={{ marginTop: 3 }}>
                          {r.url}
                        </div>
                      </div>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                      <button
                        type="button"
                        className="btn"
                        onClick={async () => {
                          await client.plugins.syncRepo({ repoId: r.id });
                          ui.showToast(`已同步「${r.name}」`);
                        }}
                      >
                        同步
                      </button>
                      {!r.official && (
                        <button
                          type="button"
                          className="src-ic-btn danger"
                          title="移除商店源"
                          aria-label={`移除商店源：${r.name}`}
                          onClick={async () => {
                            await client.plugins.removeRepo({ repoId: r.id });
                            ui.showToast(`已移除商店源「${r.name}」`);
                          }}
                        >
                          <TrashIcon size={13} />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </section>

            <div className="drop-hint-bar">
              <div>
                <div className="set-row-title" style={{ fontSize: 13 }}>
                  支持本地插件包拖放分流校验
                </div>
                <div className="set-row-sub">
                  拖入 <span className="mono">.nmp</span> 进入曲库插件安装（默认停用），拖入 LX{' '}
                  <span className="mono">.js</span> 自动分流至音乐源
                </div>
              </div>
              <div style={{ display: 'flex', gap: 6 }}>
                <button
                  type="button"
                  className="btn"
                  onClick={() => void triggerLocalPreflight('local-demo-catalog.nmp')}
                >
                  模拟 .nmp 安装
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={() => void triggerLocalPreflight('bad-signature.nmp')}
                >
                  模拟坏包拦截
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

            {visiblePlugins.length === 0 ? (
              <div className="plug-empty">
                <div>
                  {nav.pluginSubTab === 'updates'
                    ? '所有已安装插件均为最新版本'
                    : '未找到匹配的插件'}
                </div>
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
                          <div className={`p-icon ${p.kind}`}>
                            <PluginTypeIcon kind={p.kind} size={18} />
                          </div>
                          <div style={{ minWidth: 0 }}>
                            <div className="p-title-line">
                              <span className="p-name ellipsis">{p.name}</span>
                              {p.official && <span className="p-verified">官方</span>}
                            </div>
                            <div className="p-meta-line mono">
                              <span>v{p.version}</span>
                              {p.hasUpdate && p.candidateVersion && (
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
                                  onClick={() => void handleUpdatePlugin(p.id)}
                                >
                                  更新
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
                                onClick={() => void handleUpdatePlugin(p.id)}
                              >
                                更新 v{p.candidateVersion}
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
                              onClick={async () => {
                                await client.plugins.installFromStore({ pluginId: p.id });
                                ui.showToast(
                                  `已安装「${p.name}」（默认停用，请前往「已安装」手动启用）`
                                );
                              }}
                            >
                              安装
                            </button>
                          )}
                        </div>
                      </div>

                      <div className="p-desc">{p.description}</div>

                      <div className="p-card-foot">
                        <div className="chips" style={{ gap: 5 }}>
                          {p.tags.slice(0, 3).map((t) => (
                            <span key={t} className="mini-tag">
                              {t}
                            </span>
                          ))}
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                          <span style={{ fontSize: 11, color: 'var(--text-3)' }}>
                            {p.installed
                              ? p.desiredEnabled
                                ? '运行中'
                                : '已停用'
                              : p.official
                                ? '官方源'
                                : '社区源'}
                          </span>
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

  const renderKeysPanel = () => (
    <>
      <section>
        <div className="set-sec-head">
          <span className="set-group-title">全局快捷键</span>
          <button
            type="button"
            className="set-text-btn"
            onClick={async () => {
              await client.settings.resetShortcuts();
              ui.showToast('已恢复默认全局快捷键');
            }}
          >
            一键恢复默认
          </button>
        </div>
        <div className="set-card">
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
              onClick={() => patchSettings({ globalKeysEnabled: !settings.globalKeysEnabled })}
            />
          </div>

          {settings.globalShortcuts.map((sc) => {
            const isRec = ui.recordingShortcutId === sc.id;
            return (
              <div key={sc.id} className="set-row">
                <div>
                  <div className="set-row-title">{sc.name}</div>
                  <div className="set-row-sub">{sc.desc}</div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <button
                    type="button"
                    className={`btn mono ${isRec ? 'primary' : ''}`}
                    style={{ minWidth: 120, justifyContent: 'center', fontSize: 12 }}
                    onClick={() => ui.setRecordingShortcutId(isRec ? null : sc.id)}
                  >
                    {isRec ? '请按下组合键… (Esc 取消)' : sc.keys || '未设置'}
                  </button>
                  {sc.keys && (
                    <button
                      type="button"
                      className="ic-btn"
                      style={{ width: 24, height: 24 }}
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
        </div>
        <div className="set-card">
          {LOCAL_SHORTCUTS.map((sc) => (
            <div key={sc.name} className="set-row">
              <div>
                <div className="set-row-title">{sc.name}</div>
                <div className="set-row-sub">{sc.desc}</div>
              </div>
              <span className="mini-tag mono">{sc.key}</span>
            </div>
          ))}
        </div>
      </section>
    </>
  );

  const renderSystemPanel = () => (
    <>
      <section>
        <div className="set-sec-head">
          <span className="set-group-title">窗口关闭行为与系统集成</span>
        </div>
        <div className="set-card">
          <div className="set-row">
            <div>
              <div className="set-row-title">关闭主窗口时最小化到托盘</div>
              <div className="set-row-sub">开启后点击关闭按钮将隐藏至托盘继续播放；关闭则保存状态并退出</div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={settings.minimizeToTray}
              className={`switch ${settings.minimizeToTray ? 'on' : ''}`}
              onClick={() => patchSettings({ minimizeToTray: !settings.minimizeToTray })}
            />
          </div>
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
                const res = await client.diagnostics.exportSummary();
                if (res.ok) {
                  ui.showToast(`已生成脱敏诊断文件：${res.data.fileName}`);
                }
              }}
            >
              导出诊断
            </button>
          </div>
        </div>
      </section>
    </>
  );

  const renderRoadmapPanel = (title: string, phase: string, desc: string) => (
    <section>
      <div className="set-sec-head">
        <span className="set-group-title">{title}</span>
        <span className="roadmap-pill">{phase}</span>
      </div>
      <div className="plug-empty">
        <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-1)' }}>
          {title}已按桌面端开发计划纳入{phase}
        </div>
        <div>{desc}</div>
      </div>
    </section>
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
        return renderRoadmapPanel(
          '下载与存储管理',
          '第二轮 · 本地功能',
          '下载队列、缓存容量控制、命名模板与音频标签写入将在第二轮复用媒体代理统一实现。'
        );
      case 'network':
        return renderRoadmapPanel(
          '网络与代理配置',
          '第三轮 · 联网与桌面扩展',
          '自定义 HTTP / SOCKS5 代理与系统证书信任将由主进程 NetworkBroker 统一管控。'
        );
      case 'ai':
        return renderRoadmapPanel(
          'AI 音乐助手',
          '第三轮 · 联网与桌面扩展',
          '流式 LLM 服务商配置、密钥安全存储与悬浮球交互规划于第三轮接入。'
        );
      case 'cloud':
        return renderRoadmapPanel(
          '云同步与账号',
          '第三轮 · 联网与桌面扩展',
          '将复用现有 NoraMusic Go 后端与移动端同步协议，优先同步收藏、自建歌单与最近播放。'
        );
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
                          {t.roadmap && (
                            <span className="roadmap-pill" style={{ fontSize: 10 }}>
                              后续
                            </span>
                          )}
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
        <div className="set-body">{renderActivePanel()}</div>
      </div>
    </div>
  );
};
