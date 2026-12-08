import React, { useState } from 'react';
import {
  AI_PROVIDERS,
  CACHE_CAPS,
  LYRIC_FORMATS,
  usePreferences,
} from '../../state/PreferencesContext';
import { useUI } from '../../state/UIContext';
import { ChevDownIcon } from '../../components/Icons';

const NAME_VARS = [
  { token: '%t', label: '歌名 %t' },
  { token: '%s', label: '歌手 %s' },
  { token: '%a', label: '专辑 %a' },
  { token: '%u', label: '曲目ID %u' },
  { token: '%q', label: '音质 %q' },
  { token: '%d', label: '序号 %d' },
];

function previewFileName(tpl: string): string {
  return (
    (tpl || '%t - %s')
      .replace(/%t/g, '七里香')
      .replace(/%s/g, '周杰伦')
      .replace(/%a/g, '七里香')
      .replace(/%u/g, '186016')
      .replace(/%q/g, 'Hi-Res')
      .replace(/%d/g, '01') + '.flac'
  );
}

export const StorageSettingsPanel: React.FC = () => {
  const { prefs, patchPrefs } = usePreferences();
  const ui = useUI();

  const capLabel = (CACHE_CAPS.find((x) => x.value === prefs.cacheQualityCap) || CACHE_CAPS[1]).label;
  const fmtLabel =
    (LYRIC_FORMATS.find((x) => x.value === prefs.lyricExportFormat) || LYRIC_FORMATS[0]).label;
  const pct = Math.min(100, (prefs.cacheUsedGb / Math.max(1, prefs.cacheMaxGb)) * 100);
  const resolvedExt =
    prefs.lyricExtMode === 'custom'
      ? prefs.lyricCustomExt || '.lrc'
      : `.${prefs.lyricExportFormat}`;

  return (
    <>
      <div className="audio-toc" aria-label="存储设置目录">
        <button
          type="button"
          className="audio-toc-pill"
          onClick={() => document.getElementById('st-dirs')?.scrollIntoView({ behavior: 'smooth' })}
        >
          存储目录
        </button>
        <button
          type="button"
          className="audio-toc-pill"
          onClick={() => document.getElementById('st-cache')?.scrollIntoView({ behavior: 'smooth' })}
        >
          缓存管理
        </button>
        <button
          type="button"
          className="audio-toc-pill"
          onClick={() => document.getElementById('st-naming')?.scrollIntoView({ behavior: 'smooth' })}
        >
          文件命名
        </button>
        <button
          type="button"
          className="audio-toc-pill"
          onClick={() => document.getElementById('st-tags')?.scrollIntoView({ behavior: 'smooth' })}
        >
          标签与歌词
        </button>
      </div>

      <section id="st-dirs">
        <div className="set-sec-head">
          <span className="set-group-title">缓存与下载目录</span>
          <button
            type="button"
            className="set-text-btn"
            onClick={() => {
              patchPrefs({
                cacheDir: '~/Library/Caches/NoraMusic/music-cache',
                downloadDir: '~/Music/NoraMusic/songs',
              });
              ui.showToast('已恢复默认存储目录');
            }}
          >
            恢复默认
          </button>
        </div>
        <div className="set-card">
          <div className="dir-box" style={{ gap: 10 }}>
            <div>
              <div className="set-row-title">音乐缓存目录</div>
              <div className="set-row-sub">在线试听与离线回放的临时音频缓存位置</div>
            </div>
            <div className="dir-input-row">
              <input
                className="input mono"
                value={prefs.cacheDir}
                onChange={(e) => patchPrefs({ cacheDir: e.target.value })}
              />
              <button
                type="button"
                className="btn"
                onClick={() => ui.showToast('已保存缓存目录配置')}
              >
                保存
              </button>
            </div>
          </div>
          <div className="dir-box" style={{ gap: 10 }}>
            <div>
              <div className="set-row-title">下载保存目录</div>
              <div className="set-row-sub">离线无损音频与外置歌词文件保存路径</div>
            </div>
            <div className="dir-input-row">
              <input
                className="input mono"
                value={prefs.downloadDir}
                onChange={(e) => patchPrefs({ downloadDir: e.target.value })}
              />
              <button
                type="button"
                className="btn"
                onClick={() => ui.showToast('已保存下载目录配置')}
              >
                保存
              </button>
            </div>
          </div>
        </div>
      </section>

      <section id="st-cache">
        <div className="set-sec-head">
          <span className="set-group-title">缓存策略与容量上限</span>
        </div>
        <div className="set-card">
          <div className="dir-box" style={{ gap: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <div>
                <div className="set-row-title">当前本地缓存占用</div>
                <div className="set-row-sub mono">
                  {prefs.cacheUsedGb.toFixed(2)} GB / {prefs.cacheMaxGb} GB
                </div>
              </div>
              <button
                type="button"
                className="danger-btn"
                disabled={prefs.cacheUsedGb <= 0}
                onClick={() => {
                  patchPrefs({ cacheUsedGb: 0 });
                  ui.showToast('已清空本地音频缓存');
                }}
              >
                清除缓存
              </button>
            </div>
            <div className="dl-bar" style={{ width: '100%', height: 6 }}>
              <div className="dl-fill" style={{ width: `${pct.toFixed(1)}%` }} />
            </div>
          </div>

          <div className="set-row">
            <div>
              <div className="set-row-title">播放时自动缓存</div>
              <div className="set-row-sub">完整播放后自动缓存到本地，二次聆听免流秒开</div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={prefs.autoCache}
              className={`switch ${prefs.autoCache ? 'on' : ''}`}
              onClick={() => patchPrefs({ autoCache: !prefs.autoCache })}
            />
          </div>

          <div className="set-row">
            <div>
              <div className="set-row-title">缓存容量上限</div>
              <div className="set-row-sub">超出上限时按 LRU 自动淘汰最久未播曲目</div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <input
                type="range"
                className="fx-range"
                style={{ width: 120 }}
                min={2}
                max={60}
                value={prefs.cacheMaxGb}
                aria-label="缓存容量上限"
                onChange={(e) => patchPrefs({ cacheMaxGb: Number(e.target.value) })}
              />
              <span className="mono" style={{ minWidth: 46, fontSize: 12 }}>
                {prefs.cacheMaxGb} GB
              </span>
            </div>
          </div>

          <div className="set-row">
            <div>
              <div className="set-row-title">缓存音质上限</div>
              <div className="set-row-sub">限制自动缓存所使用的最高音质规格</div>
            </div>
            <button
              type="button"
              className="glass-select-btn"
              onClick={(e) => {
                e.stopPropagation();
                ui.openSelectMenu(e.currentTarget, CACHE_CAPS, prefs.cacheQualityCap, (v) =>
                  patchPrefs({ cacheQualityCap: v })
                );
              }}
            >
              <span>{capLabel}</span>
              <ChevDownIcon size={12} />
            </button>
          </div>
        </div>
      </section>

      <section id="st-naming">
        <div className="set-sec-head">
          <span className="set-group-title">下载文件命名模板</span>
        </div>
        <div className="set-card">
          <div className="dir-box" style={{ gap: 10 }}>
            <input
              className="input mono"
              value={prefs.fileNameTpl}
              onChange={(e) => patchPrefs({ fileNameTpl: e.target.value })}
            />
            <div className="chips">
              {NAME_VARS.map((v) => (
                <button
                  key={v.token}
                  type="button"
                  className="var-chip"
                  onClick={() =>
                    patchPrefs({ fileNameTpl: `${prefs.fileNameTpl} ${v.token}`.trim() })
                  }
                >
                  {v.label}
                </button>
              ))}
            </div>
            <div style={{ fontSize: 12, color: 'var(--text-3)' }}>
              实时预览：<span className="mono" style={{ color: 'var(--text-1)' }}>{previewFileName(prefs.fileNameTpl)}</span>
            </div>
          </div>
        </div>
      </section>

      <section id="st-tags">
        <div className="set-sec-head">
          <span className="set-group-title">音频标签与外置歌词导出</span>
        </div>
        <div className="set-card">
          <div className="set-row">
            <span className="set-row-title">写入基础 ID3 / Vorbis 标签（曲名、歌手、专辑）</span>
            <button
              type="button"
              role="switch"
              aria-checked={prefs.tagBasic}
              className={`switch ${prefs.tagBasic ? 'on' : ''}`}
              onClick={() => patchPrefs({ tagBasic: !prefs.tagBasic })}
            />
          </div>
          <div className="set-row">
            <span className="set-row-title">内嵌高清专辑封面</span>
            <button
              type="button"
              role="switch"
              aria-checked={prefs.tagCover}
              className={`switch ${prefs.tagCover ? 'on' : ''}`}
              onClick={() => patchPrefs({ tagCover: !prefs.tagCover })}
            />
          </div>
          <div className="set-row">
            <span className="set-row-title">内嵌同步歌词标签</span>
            <button
              type="button"
              role="switch"
              aria-checked={prefs.tagLyrics}
              className={`switch ${prefs.tagLyrics ? 'on' : ''}`}
              onClick={() => patchPrefs({ tagLyrics: !prefs.tagLyrics })}
            />
          </div>
          <div className="set-row">
            <div>
              <div className="set-row-title">同时导出同目录外置歌词文件</div>
              <div className="set-row-sub">当前导出后缀：{resolvedExt}</div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={prefs.downloadLyricFile}
              className={`switch ${prefs.downloadLyricFile ? 'on' : ''}`}
              onClick={() => patchPrefs({ downloadLyricFile: !prefs.downloadLyricFile })}
            />
          </div>
          {prefs.downloadLyricFile && (
            <div className="set-row">
              <span className="set-row-title">外置歌词格式</span>
              <button
                type="button"
                className="glass-select-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  ui.openSelectMenu(e.currentTarget, LYRIC_FORMATS, prefs.lyricExportFormat, (v) =>
                    patchPrefs({ lyricExportFormat: v })
                  );
                }}
              >
                <span>{fmtLabel}</span>
                <ChevDownIcon size={12} />
              </button>
            </div>
          )}
        </div>
      </section>
    </>
  );
};

export const NetworkSettingsPanel: React.FC = () => {
  const { prefs, patchPrefs } = usePreferences();
  const ui = useUI();
  const [showPass, setShowPass] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testMsg, setTestMsg] = useState<string>('');

  const modes: Array<{ id: typeof prefs.proxyMode; label: string }> = [
    { id: 'none', label: '直连' },
    { id: 'system', label: '跟随系统' },
    { id: 'http', label: 'HTTP 代理' },
    { id: 'socks5', label: 'SOCKS5' },
  ];

  const handleTest = () => {
    setTesting(true);
    setTestMsg('');
    setTimeout(() => {
      setTesting(false);
      setTestMsg('连接测试通过 · 延迟 36ms');
      ui.showToast('代理连通性测试通过（36ms）');
    }, 400);
  };

  return (
    <>
      <section>
        <div className="set-sec-head">
          <span className="set-group-title">代理模式与连接设置</span>
          {testMsg && <span style={{ fontSize: 12, color: '#34c759' }}>{testMsg}</span>}
        </div>
        <div className="set-card">
          <div className="set-row">
            <div>
              <div className="set-row-title">网络代理模式</div>
              <div className="set-row-sub">作用于插件曲库检索、远程封面与音源请求</div>
            </div>
            <div className="seg-control">
              {modes.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  className={`seg-tab ${prefs.proxyMode === m.id ? 'active' : ''}`}
                  onClick={() => patchPrefs({ proxyMode: m.id })}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>

          {(prefs.proxyMode === 'http' || prefs.proxyMode === 'socks5') && (
            <div className="dir-box" style={{ gap: 10 }}>
              <div className="proxy-grid">
                <input
                  className="input mono"
                  placeholder="代理服务器地址（如 127.0.0.1）"
                  value={prefs.proxyHost}
                  onChange={(e) => patchPrefs({ proxyHost: e.target.value })}
                />
                <input
                  className="input mono"
                  placeholder="端口（如 7890）"
                  value={prefs.proxyPort}
                  onChange={(e) => patchPrefs({ proxyPort: e.target.value })}
                />
                <input
                  className="input"
                  placeholder="认证用户名（可选）"
                  value={prefs.proxyUser}
                  onChange={(e) => patchPrefs({ proxyUser: e.target.value })}
                />
                <div style={{ display: 'flex', gap: 6 }}>
                  <input
                    className="input"
                    type={showPass ? 'text' : 'password'}
                    placeholder="密码（可选）"
                    value={prefs.proxyPass}
                    onChange={(e) => patchPrefs({ proxyPass: e.target.value })}
                  />
                  <button
                    type="button"
                    className="btn"
                    onClick={() => setShowPass((v) => !v)}
                  >
                    {showPass ? '隐藏' : '显示'}
                  </button>
                </div>
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button type="button" className="btn" disabled={testing} onClick={handleTest}>
                  {testing ? '测试中…' : '测试连接'}
                </button>
                <button
                  type="button"
                  className="btn primary"
                  onClick={() => ui.showToast('网络代理配置已保存')}
                >
                  保存代理
                </button>
              </div>
            </div>
          )}

          <div className="set-row">
            <div>
              <div className="set-row-title">信任操作系统根证书</div>
              <div className="set-row-sub">兼容企业代理或本地 HTTPS 调试证书</div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={prefs.trustSystemCert}
              className={`switch ${prefs.trustSystemCert ? 'on' : ''}`}
              onClick={() => patchPrefs({ trustSystemCert: !prefs.trustSystemCert })}
            />
          </div>
        </div>
      </section>
    </>
  );
};

export const AiSettingsPanel: React.FC = () => {
  const { prefs, patchPrefs } = usePreferences();
  const ui = useUI();
  const [showKey, setShowKey] = useState(false);

  return (
    <>
      <section>
        <div className="set-sec-head">
          <span className="set-group-title">AI 音乐助手配置</span>
          <button
            type="button"
            className="set-text-btn"
            onClick={() => ui.openModal({ kind: 'aiAssistant' })}
          >
            打开 AI 助手对话
          </button>
        </div>
        <div className="set-card">
          <div className="set-row">
            <div>
              <div className="set-row-title">模型服务商</div>
              <div className="set-row-sub">支持 DeepSeek、OpenAI、硅基流动及任意 OpenAI 兼容接口</div>
            </div>
            <div className="seg-control">
              {AI_PROVIDERS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className={`seg-tab ${prefs.aiProvider === p.id ? 'active' : ''}`}
                  onClick={() =>
                    patchPrefs({
                      aiProvider: p.id,
                      aiModel: p.defaultModel,
                      aiBaseUrl: p.baseUrl,
                    })
                  }
                >
                  {p.name}
                </button>
              ))}
            </div>
          </div>

          <div className="dir-box" style={{ gap: 10 }}>
            {prefs.aiProvider === 'custom' && (
              <input
                className="input mono"
                placeholder="Base URL（如 https://api.example.com/v1）"
                value={prefs.aiBaseUrl}
                onChange={(e) => patchPrefs({ aiBaseUrl: e.target.value })}
              />
            )}
            <div className="dir-input-row">
              <input
                className="input mono"
                type={showKey ? 'text' : 'password'}
                placeholder="输入 API Key（仅保存于本地）"
                value={prefs.aiApiKey}
                onChange={(e) => patchPrefs({ aiApiKey: e.target.value })}
              />
              <button type="button" className="btn" onClick={() => setShowKey((v) => !v)}>
                {showKey ? '隐藏' : '显示'}
              </button>
            </div>
            <div className="dir-input-row">
              <input
                className="input mono"
                placeholder="模型名称"
                value={prefs.aiModel}
                onChange={(e) => patchPrefs({ aiModel: e.target.value })}
              />
              <button
                type="button"
                className="btn primary"
                onClick={() => {
                  patchPrefs({ aiSaved: true });
                  ui.showToast('AI 助手配置已保存');
                }}
              >
                保存配置
              </button>
            </div>
          </div>

          <div className="set-row">
            <div>
              <div className="set-row-title">显示右下角 AI 悬浮球</div>
              <div className="set-row-sub">在主窗口右下角常驻悬浮入口，随时按当前曲目获取推荐与解析</div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={prefs.aiOrbEnabled}
              className={`switch ${prefs.aiOrbEnabled ? 'on' : ''}`}
              onClick={() => patchPrefs({ aiOrbEnabled: !prefs.aiOrbEnabled })}
            />
          </div>
        </div>
      </section>
    </>
  );
};

export const CloudSettingsPanel: React.FC = () => {
  const { prefs, patchPrefs } = usePreferences();
  const ui = useUI();
  const [urlDraft, setUrlDraft] = useState(prefs.cloudServerUrl);

  const handleConnect = (url: string) => {
    const clean = url.trim();
    if (!clean) {
      ui.showToast('请先输入云服务器地址');
      return;
    }
    patchPrefs({
      cloudServerUrl: clean,
      cloudServerConnected: true,
      cloudServerPing: '22ms',
    });
    ui.showToast(`已连接云服务器：${clean}`);
  };

  return (
    <section>
      <div className="set-sec-head">
        <span className="set-group-title">云服务器配置</span>
        <span className={`proxy-status ${prefs.cloudServerConnected ? 'ok' : 'err'}`}>
          <span
            className={`sb-src-dot ${prefs.cloudServerConnected ? 'live' : ''}`}
            style={prefs.cloudServerConnected ? undefined : { background: 'var(--accent-vivid)' }}
          />
          <span>
            {prefs.cloudServerConnected
              ? `已连接 · ${prefs.cloudServerPing}`
              : '未配置云服务器'}
          </span>
        </span>
      </div>

      <div className="set-card">
        <div className="dir-box" style={{ gap: 10 }}>
          <div>
            <div className="set-row-title">服务器地址</div>
            <div className="set-row-sub">用于账号登录、歌单云同步与「一起听」实时联机信令</div>
          </div>
          <div className="dir-input-row">
            <input
              className="input mono"
              placeholder="https://cloud.mynora.app 或 http://192.168.1.100:8080"
              value={urlDraft}
              onChange={(e) => setUrlDraft(e.target.value)}
            />
            <button
              type="button"
              className="btn primary"
              onClick={() => handleConnect(urlDraft)}
            >
              测试并保存
            </button>
          </div>
          <div className="chips">
            <button
              type="button"
              className="var-chip"
              onClick={() => setUrlDraft('https://cloud.mynora.app')}
            >
              官方演示服
            </button>
            <button
              type="button"
              className="var-chip"
              onClick={() => setUrlDraft('http://192.168.1.100:8080')}
            >
              局域网自建服
            </button>
          </div>
        </div>

        <div className="set-row">
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <span className="avatar-dot" style={{ width: 34, height: 34, fontSize: 13 }}>
              {prefs.loggedIn ? prefs.userName.slice(0, 1).toUpperCase() : '?'}
            </span>
            <div>
              <div className="set-row-title">{prefs.loggedIn ? prefs.userName : '未登录云账号'}</div>
              <div className="set-row-sub">
                {prefs.loggedIn
                  ? '云同步已开启 · 上次同步：刚刚'
                  : '配置云服务器后即可登录并同步歌单与喜爱'}
              </div>
            </div>
          </div>
          {prefs.loggedIn ? (
            <button
              type="button"
              className="btn primary"
              onClick={() => ui.showToast('云端资料库已同步')}
            >
              立即同步
            </button>
          ) : (
            <button
              type="button"
              className="btn primary"
              onClick={() => ui.openModal({ kind: 'login', initialTab: 'account' })}
            >
              去登录
            </button>
          )}
        </div>

        <div className="set-row">
          <span className="set-row-title">同步歌单与喜爱</span>
          <button
            type="button"
            role="switch"
            aria-checked={prefs.cloudSyncPlaylists}
            className={`switch ${prefs.cloudSyncPlaylists ? 'on' : ''}`}
            onClick={() => patchPrefs({ cloudSyncPlaylists: !prefs.cloudSyncPlaylists })}
          />
        </div>
        <div className="set-row">
          <span className="set-row-title">同步音源与插件源</span>
          <button
            type="button"
            role="switch"
            aria-checked={prefs.cloudSyncPlugins}
            className={`switch ${prefs.cloudSyncPlugins ? 'on' : ''}`}
            onClick={() => patchPrefs({ cloudSyncPlugins: !prefs.cloudSyncPlugins })}
          />
        </div>
      </div>
    </section>
  );
};
