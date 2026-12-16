import React, { useEffect, useState } from 'react';
import type { DesktopSettings, Quality, Result } from '../../../shared';
import { GIB, LYRIC_FORMATS, QUALITY_CHOICES, type LyricExportFormat } from '../../../shared/storageSettings';
import { AI_PROVIDERS, type AiDraft, type AiState, type NetworkSettings, type ProxyDraft, type ProxyState } from '../../../shared/remoteSettings';
import type { CloudSubscription } from '../../../shared/cloud';
import { useCloud } from '../../client/useCloud';
import { useNavigation } from '../../state/NavigationContext';
import { useCapabilities, useDesktopClient, useDesktopSettings, useSourcesSnapshot } from '../../client';
import { useStorage } from '../../client/useStorage';
import { useUI } from '../../state/UIContext';
import { ChevDownIcon } from '../../components/Icons';

function cacheSize(bytes: number) {
  if (bytes >= GIB) return `${(bytes / GIB).toFixed(2)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${Math.ceil(bytes / 1024)} KB`;
}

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
  const client = useDesktopClient();
  const prefs = useDesktopSettings();
  const storage = useStorage();
  const ui = useUI();
  const [cacheDraft, setCacheDraft] = useState(storage.cacheDir);
  const [downloadDraft, setDownloadDraft] = useState(storage.downloadDir);
  const [template, setTemplate] = useState(prefs.fileNameTpl);
  const [extension, setExtension] = useState(prefs.lyricCustomExt);
  const [busy, setBusy] = useState(false);
  useEffect(() => setCacheDraft(storage.cacheDir), [storage.cacheDir]);
  useEffect(() => setDownloadDraft(storage.downloadDir), [storage.downloadDir]);
  useEffect(() => setTemplate(prefs.fileNameTpl), [prefs.fileNameTpl]);
  useEffect(() => setExtension(prefs.lyricCustomExt), [prefs.lyricCustomExt]);
  const capLabel = QUALITY_CHOICES.find((item) => item.value === prefs.cacheQualityCap)?.label;
  const fmtLabel = LYRIC_FORMATS.find((item) => item.value === prefs.lyricExportFormat)?.label;
  const cacheUsedGb = storage.cacheBytes / GIB;
  const inactive = storage.inactiveCacheBytes ?? 0;
  const artwork = storage.artworkCacheBytes ?? 0;
  const pct = Math.min(100, cacheUsedGb / prefs.cacheMaxGb * 100);
  const resolvedExt = prefs.lyricExtMode === 'custom' ? prefs.lyricCustomExt : `.${prefs.lyricExportFormat === 'spl' ? 'lrc' : prefs.lyricExportFormat}`;
  const showError = (result: Result<unknown>) => { if (!result.ok && result.error.code !== 'CANCELLED') ui.showToast(result.error.message); };
  const patchPrefs = (patch: Partial<DesktopSettings>) => void client.settings.patch(patch).then(showError);
  const run = async (work: () => Promise<Result<unknown>>) => {
    setBusy(true);
    try { showError(await work()); } finally { setBusy(false); }
  };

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
            disabled={busy} onClick={() => void run(async () => {
              const result = await client.storage.setDirectory('cache', '');
              return result.ok ? client.storage.setDirectory('download', '') : result;
            })}
          >
            恢复默认
          </button>
        </div>
        <div className="set-card">
          <div className="dir-box" style={{ gap: 10 }}>
            <div>
              <div className="set-row-title">音乐缓存目录</div>
              <div className="set-row-sub">更换目录会保留原有缓存。切回原目录即可使用，也可在下方单独清理。</div>
            </div>
            <div className="dir-input-row">
              <input
                className="input mono"
                aria-label="缓存目录"
                value={cacheDraft}
                onChange={(e) => setCacheDraft(e.target.value)}
              />
              <button type="button" className="btn" disabled={busy} onClick={() => void run(() => client.storage.setDirectory('cache'))}>选择</button>
              <button type="button" className="btn" disabled={busy || !cacheDraft.trim()}
                onClick={() => void run(() => client.storage.setDirectory('cache', cacheDraft))}>保存</button>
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
                aria-label="下载目录"
                value={downloadDraft}
                onChange={(e) => setDownloadDraft(e.target.value)}
              />
              <button type="button" className="btn" disabled={busy} onClick={() => void run(() => client.storage.setDirectory('download'))}>选择</button>
              <button type="button" className="btn" disabled={busy || !downloadDraft.trim()}
                onClick={() => void run(() => client.storage.setDirectory('download', downloadDraft))}>保存</button>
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
                <div className="set-row-title">当前目录的音频缓存</div>
                <div className="set-row-sub mono">
                  {cacheSize(storage.cacheBytes)} / {prefs.cacheMaxGb} GB
                </div>
              </div>
              <button
                type="button"
                className="danger-btn"
                disabled={busy || storage.cached.length === 0}
                onClick={() => void run(() => client.storage.clearCache())}
              >
                清除音频缓存
              </button>
            </div>
            <div className="dl-bar" style={{ width: '100%', height: 6 }}>
              <div className="dl-fill" style={{ width: `${pct.toFixed(1)}%` }} />
            </div>
            {!!storage.pendingCacheBytes && <div className="set-row-sub" role="status">
              {cacheSize(storage.pendingCacheBytes)} 正在使用，切歌或退出后释放。
            </div>}
            {storage.cacheError && <div className="set-row-sub" role="alert">{storage.cacheError}</div>}
          </div>
          {inactive > 0 && <div className="set-row">
            <div>
              <div className="set-row-title">旧目录的音频缓存</div>
              <div className="set-row-sub">已记录 {cacheSize(inactive)}，不计入当前目录的上限</div>
            </div>
            <button type="button" className="danger-btn" disabled={busy}
              onClick={() => void run(() => client.storage.clearOtherCache('inactive'))}>清除旧目录缓存</button>
          </div>}
          <div className="set-row">
            <div>
              <div className="set-row-title">在线封面缓存</div>
              <div className="set-row-sub">{cacheSize(artwork)} / 128 MB · 缓存合计 {cacheSize(storage.cacheBytes + inactive + artwork)}</div>
            </div>
            <button type="button" className="danger-btn" disabled={busy || !artwork}
              onClick={() => void run(() => client.storage.clearOtherCache('artwork'))}>清除封面缓存</button>
          </div>

          <div className="set-row">
            <div>
              <div className="set-row-title">播放时自动缓存</div>
              <div className="set-row-sub">边播放边保存，收齐整首音频后可离线收听</div>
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
              <div className="set-row-sub">当前目录超出上限时，优先清理最久未播放的歌曲</div>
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
              <div className="set-row-sub">播放音质高于上限时跳过缓存，不影响播放音质</div>
            </div>
            <button
              type="button"
              className="glass-select-btn"
              onClick={(e) => {
                e.stopPropagation();
                ui.openSelectMenu(e.currentTarget, QUALITY_CHOICES, prefs.cacheQualityCap, (v) =>
                  patchPrefs({ cacheQualityCap: v as Quality })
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
              aria-label="文件命名模板" value={template} maxLength={256}
              onChange={(e) => setTemplate(e.target.value)} onBlur={() => patchPrefs({ fileNameTpl: template })}
            />
            <div className="chips">
              {NAME_VARS.map((v) => (
                <button
                  key={v.token}
                  type="button"
                  className="var-chip"
                  onClick={() =>
                    { const next = `${template} ${v.token}`.trim(); setTemplate(next); patchPrefs({ fileNameTpl: next }); }
                  }
                >
                  {v.label}
                </button>
              ))}
            </div>
            <div style={{ fontSize: 12, color: 'var(--text-3)' }}>
              实时预览：<span className="mono" style={{ color: 'var(--text-1)' }}>{previewFileName(template)}</span>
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
            <div>
              <div className="set-row-title">写入基础 ID3 / Vorbis 标签（曲名、歌手、专辑）</div>
              <div className="set-row-sub">
                仅 MP3 / FLAC 支持写入标签；M4A、OGG、WAV、AAC 会保留原标签并在下载任务中提示
              </div>
            </div>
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
            <>
            <div className="set-row">
              <span className="set-row-title">外置歌词格式</span>
              <button
                type="button"
                className="glass-select-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  ui.openSelectMenu(e.currentTarget, LYRIC_FORMATS, prefs.lyricExportFormat, (v) =>
                    patchPrefs({ lyricExportFormat: v as LyricExportFormat })
                  );
                }}
              >
                <span>{fmtLabel}</span>
                <ChevDownIcon size={12} />
              </button>
            </div>
            <div className="set-row">
              <label className="set-row-title" htmlFor="lyric-ext-mode">歌词文件后缀</label>
              <select id="lyric-ext-mode" className="input" value={prefs.lyricExtMode} onChange={(event) => patchPrefs({ lyricExtMode: event.target.value === 'custom' ? 'custom' : 'follow' })}>
                <option value="follow">跟随格式</option><option value="custom">自定义</option>
              </select>
              {prefs.lyricExtMode === 'custom' && <input className="input mono" aria-label="自定义歌词后缀" value={extension} maxLength={13}
                onChange={(event) => setExtension(event.target.value)} onBlur={() => /^\.[a-z0-9]{1,12}$/i.test(extension) ? patchPrefs({ lyricCustomExt: extension }) : ui.showToast('请输入以点开头的文件扩展名。')} />}
            </div>
            </>
          )}
        </div>
      </section>
    </>
  );
};

const PROXY_MODES: Array<[NetworkSettings['proxyMode'], string]> = [
  ['none', '直连'], ['system', '跟随系统'], ['http', 'HTTP(S)'], ['socks5', 'SOCKS5'],
];

export const NetworkSettingsPanel: React.FC = () => {
  const client = useDesktopClient();
  const supported = useCapabilities().networkProxy;
  const { proxyMode, proxyHost, proxyPort, proxyUser, trustSystemCert } = useDesktopSettings();
  const [draft, setDraft] = useState<ProxyDraft>({ proxyMode, proxyHost, proxyPort, proxyUser, trustSystemCert });
  const [configured, setConfigured] = useState<ProxyState>();
  const [busy, setBusy] = useState<'test' | 'save'>();
  const [notice, setNotice] = useState<{ text: string; error?: boolean }>();
  useEffect(() => {
    setDraft({ proxyMode, proxyHost, proxyPort, proxyUser, trustSystemCert });
  }, [proxyMode, proxyHost, proxyPort, proxyUser, trustSystemCert]);
  useEffect(() => {
    if (supported) void client.network.read().then((result) => { if (result.ok) setConfigured(result.data); });
  }, [client, supported]);
  const update = (patch: Partial<ProxyDraft>) => { setDraft((state) => ({ ...state, ...patch })); setNotice(undefined); };
  const manual = draft.proxyMode === 'http' || draft.proxyMode === 'socks5';
  const sameDestination = draft.proxyMode === proxyMode && draft.proxyHost === proxyHost && draft.proxyPort === proxyPort && draft.proxyUser === proxyUser;
  const hasSaved = sameDestination && configured?.hasProxyPass;
  const test = async () => {
    setBusy('test'); setNotice(undefined);
    try {
      const result = await client.network.test(draft);
      setNotice(result.ok ? { text: `连接通过 · ${result.data.latencyMs} ms` } : { text: result.error.message, error: true });
    } finally { setBusy(undefined); }
  };
  const save = async () => {
    setBusy('save'); setNotice(undefined);
    try {
      const result = await client.network.save(draft);
      if (result.ok) {
        setConfigured(result.data);
        setDraft((state) => ({ ...state, password: undefined }));
        setNotice({ text: result.data.hasProxyPass && !result.data.persistent ? '代理已保存。密码仅保留到应用退出。' : '代理已保存。' });
      } else setNotice({ text: result.error.message, error: true });
    } finally { setBusy(undefined); }
  };
  if (!supported) return <p>代理配置需在桌面应用中操作。</p>;
  return (
    <section>
      <div className="set-sec-head"><span className="set-group-title">代理模式与连接设置</span></div>
      <div className="set-card">
        <div className="set-row">
          <div><div className="set-row-title">网络代理模式</div><div className="set-row-sub">用于插件、音源、AI 和云服务的 HTTPS 请求</div></div>
          <div className="seg-control" aria-label="网络代理模式">
            {PROXY_MODES.map(([id, label]) => <button key={id} type="button" className={`seg-tab ${draft.proxyMode === id ? 'active' : ''}`}
              aria-pressed={draft.proxyMode === id} disabled={!!busy} onClick={() => update({ proxyMode: id, password: undefined })}>{label}</button>)}
          </div>
        </div>
        {manual && <div className="dir-box">
          <div className="proxy-grid">
            <input className="input mono" aria-label="代理服务器地址" placeholder={draft.proxyMode === 'http' ? '127.0.0.1 或 https://proxy.example.com' : '127.0.0.1'}
              value={draft.proxyHost} disabled={!!busy} onChange={(e) => update({ proxyHost: e.target.value, password: undefined })} />
            <input className="input mono" aria-label="代理端口" placeholder="端口（如 7890）" inputMode="numeric"
              value={draft.proxyPort} disabled={!!busy} onChange={(e) => update({ proxyPort: e.target.value, password: undefined })} />
            <input className="input" aria-label="代理用户名" placeholder="认证用户名（可选）" autoComplete="off"
              value={draft.proxyUser} disabled={!!busy} onChange={(e) => update({ proxyUser: e.target.value, password: undefined })} />
            <div className="dir-input-row">
              <input className="input" type="password" aria-label="代理密码" placeholder={hasSaved && draft.password !== null ? '密码已配置' : '认证密码（可选）'}
                autoComplete="new-password" value={draft.password ?? ''} disabled={!!busy} onChange={(e) => update({ password: e.target.value || undefined })} />
              {hasSaved && draft.password !== null && <button className="btn" type="button" disabled={!!busy} onClick={() => update({ password: null })}>清除</button>}
            </div>
          </div>
          {draft.password === null && <div className="set-row-sub">保存后清除代理密码。</div>}
          {hasSaved && !configured?.persistent && <div className="set-row-sub">密码仅保留到应用退出。</div>}
        </div>}
        <div className="set-row">
          <div><div className="set-row-title">信任操作系统根证书</div><div className="set-row-sub">使用操作系统信任的根证书验证 HTTPS</div></div>
          <button type="button" role="switch" aria-label="信任操作系统根证书" aria-checked={draft.trustSystemCert}
            className={`switch ${draft.trustSystemCert ? 'on' : ''}`} disabled={!!busy} onClick={() => update({ trustSystemCert: !draft.trustSystemCert })} />
        </div>
        <div className="set-row">
          <div className="set-row-sub" role={notice?.error ? 'alert' : 'status'}>{notice?.text || '测试使用当前填写的配置连接 HTTPS 探测服务。'}</div>
          <div className="dir-input-row">
            <button type="button" className="btn" disabled={!!busy} onClick={() => void test()}>{busy === 'test' ? '测试中…' : '测试连接'}</button>
            <button type="button" className="btn primary" disabled={!!busy} onClick={() => void save()}>{busy === 'save' ? '保存中…' : '保存代理'}</button>
          </div>
        </div>
      </div>
    </section>
  );
};

export const AiSettingsPanel: React.FC = () => {
  const client = useDesktopClient();
  const ui = useUI();
  const supported = useCapabilities().aiAssistant;
  const { aiProvider, aiBaseUrl, aiModel, aiShowOrb } = useDesktopSettings();
  const [draft, setDraft] = useState<AiDraft>({ aiProvider, aiBaseUrl, aiModel });
  const [configured, setConfigured] = useState<AiState>();
  const [busy, setBusy] = useState<'test' | 'save'>();
  const [notice, setNotice] = useState<{ text: string; error?: boolean }>();
  useEffect(() => setDraft({ aiProvider, aiBaseUrl, aiModel }), [aiProvider, aiBaseUrl, aiModel]);
  useEffect(() => {
    if (supported) void client.ai.read().then((result) => { if (result.ok) setConfigured(result.data); });
  }, [client, supported]);
  const update = (patch: Partial<AiDraft>) => { setDraft((state) => ({ ...state, ...patch })); setNotice(undefined); };
  const provider = AI_PROVIDERS.find(({ id }) => id === draft.aiProvider)!;
  const hasSaved = aiProvider === draft.aiProvider && aiBaseUrl === draft.aiBaseUrl && configured?.hasApiKey;
  const test = async () => {
    setBusy('test'); setNotice(undefined);
    try {
      const result = await client.ai.test(draft);
      setNotice(result.ok ? { text: `模型已回复 · ${result.data.latencyMs} ms` } : { text: result.error.message, error: true });
    } finally { setBusy(undefined); }
  };
  const save = async () => {
    setBusy('save'); setNotice(undefined);
    try {
      const result = await client.ai.save(draft);
      if (result.ok) {
        setConfigured(result.data);
        setDraft((state) => ({ ...state, apiKey: undefined }));
        setNotice({ text: result.data.hasApiKey && !result.data.persistent ? '配置已保存。API Key 仅保留到应用退出。' : '配置已保存。' });
      } else setNotice({ text: result.error.message, error: true });
    } finally { setBusy(undefined); }
  };
  if (!supported) return <p>AI 助手需在桌面应用中操作。</p>;
  return (
    <section>
      <div className="set-sec-head">
        <span className="set-group-title">AI 音乐助手配置</span>
        <button type="button" className="set-text-btn" onClick={() => ui.openModal({ kind: 'aiAssistant' })}>打开 AI 助手对话</button>
      </div>
      <div className="set-card">
        <div className="set-row">
          <div><div className="set-row-title">模型服务商</div><div className="set-row-sub">自定义服务须兼容 OpenAI Chat Completions</div></div>
          <div className="seg-control" aria-label="模型服务商">
            {AI_PROVIDERS.map(({ id, name }) => <button key={id} type="button" className={`seg-tab ${draft.aiProvider === id ? 'active' : ''}`}
              disabled={!!busy} aria-pressed={draft.aiProvider === id} onClick={() => { if (id !== draft.aiProvider) update({ aiProvider: id, aiModel: '', aiBaseUrl: '', apiKey: undefined }); }}>{name}</button>)}
          </div>
        </div>
        <div className="dir-box">
          {draft.aiProvider === 'custom' && <input className="input mono" aria-label="AI Base URL" placeholder="https://api.example.com/v1"
            value={draft.aiBaseUrl} disabled={!!busy} onChange={(e) => update({ aiBaseUrl: e.target.value, apiKey: undefined })} />}
          <div className="dir-input-row">
            <input className="input mono" type="password" aria-label="AI API Key" autoComplete="new-password"
              placeholder={hasSaved && draft.apiKey !== null ? 'API Key 已配置' : '输入 API Key'} value={draft.apiKey ?? ''}
              disabled={!!busy} onChange={(e) => update({ apiKey: e.target.value || undefined })} />
            {hasSaved && draft.apiKey !== null && <button type="button" className="btn" disabled={!!busy} onClick={() => update({ apiKey: null })}>清除</button>}
          </div>
          <input className="input mono" aria-label="模型名称" placeholder={provider.defaultModel || '输入模型名称'}
            value={draft.aiModel} disabled={!!busy} onChange={(e) => update({ aiModel: e.target.value })} />
          {(draft.apiKey === null || hasSaved && !configured?.persistent) && <div className="set-row-sub">
            {draft.apiKey === null ? '保存后清除 API Key。' : 'API Key 仅保留到应用退出。'}
          </div>}
        </div>
        <div className="set-row">
          <div className="set-row-sub" role={notice?.error ? 'alert' : 'status'}>{notice?.text || '测试会向所选模型发送一条短消息。'}</div>
          <div className="dir-input-row">
            <button type="button" className="btn" disabled={!!busy} onClick={() => void test()}>{busy === 'test' ? '测试中…' : '测试连接'}</button>
            <button type="button" className="btn primary" disabled={!!busy} onClick={() => void save()}>{busy === 'save' ? '保存中…' : '保存配置'}</button>
          </div>
        </div>
        <div className="set-row">
          <div className="set-row-title">在顶栏显示 AI 助手入口</div>
          <button type="button" role="switch" aria-label="在顶栏显示 AI 助手入口" aria-checked={aiShowOrb} className={`switch ${aiShowOrb ? 'on' : ''}`}
            onClick={() => void client.settings.patch({ aiShowOrb: !aiShowOrb }).then((result) => { if (!result.ok) ui.showToast(result.error.message); })} />
        </div>
      </div>
    </section>
  );
};

export const CloudSettingsPanel: React.FC = () => {
  const client = useDesktopClient();
  const settings = useDesktopSettings();
  const supported = useCapabilities().cloudSync;
  const cloud = useCloud();
  const { lxImporter } = useSourcesSnapshot();
  const nav = useNavigation();
  const ui = useUI();
  const [url, setUrl] = useState(settings.cloudServerUrl);
  const [notice, setNotice] = useState<{ text: string; error?: boolean }>();
  const [busy, setBusy] = useState<'test' | 'save' | 'sync' | 'subscription'>();
  useEffect(() => setUrl(settings.cloudServerUrl), [settings.cloudServerUrl]);
  const server = async (save: boolean) => {
    setBusy(save ? 'save' : 'test'); setNotice(undefined);
    try {
      if (save) {
        const result = await client.cloud.saveServer(url);
        setNotice(result.ok ? { text: '服务器已保存。' } : { text: result.error.message, error: true });
      } else {
        const result = await client.cloud.testServer(url);
        setNotice(result.ok ? { text: `连接通过 · ${result.data.latencyMs} ms` } : { text: result.error.message, error: true });
      }
    } finally { setBusy(undefined); }
  };
  const toggle = async (key: 'cloudSyncPlaylists' | 'cloudSyncPlugins') => {
    const result = await client.settings.patch({ [key]: !settings[key] });
    if (!result.ok) setNotice({ text: result.error.message, error: true });
  };
  const sync = async () => {
    setBusy('sync'); setNotice(undefined);
    try {
      const result = await client.cloud.sync();
      if (!result.ok) setNotice({ text: result.error.message, error: true });
    } finally { setBusy(undefined); }
  };
  const importSubscription = async ({ kind, name, url }: CloudSubscription) => {
    if (kind === 'source' && lxImporter?.state !== 'ready') {
      nav.openSettingsTab('sources');
      return;
    }
    setBusy('subscription'); setNotice(undefined);
    try {
      const result = kind === 'source' ? await client.sources.importFromUrl({ name, url }) : await client.plugins.addRepo({ name, url });
      setNotice(result.ok ? { text: `已添加「${name}」。` } : { text: result.error.message, error: true });
    } finally { setBusy(undefined); }
  };
  if (!supported) return <p>云同步需在桌面应用中操作。</p>;
  const enabled = settings.cloudSyncPlaylists || settings.cloudSyncPlugins;
  const loggedIn = cloud.account;
  const stateText = !settings.cloudServerUrl ? '未配置服务器' : cloud.connection ? `已连接 · ${cloud.connection.latencyMs} ms`
    : cloud.connectionError ? '连接失败' : '已保存服务器地址';
  const syncText = !enabled ? '已暂停同步' : cloud.phase === 'syncing' ? '同步中…' : cloud.phase === 'failed' ? '同步失败'
    : cloud.lastSyncedAt ? `上次同步 · ${new Date(cloud.lastSyncedAt).toLocaleString()}` : '等待首次同步';
  return <>
    <section>
      <div className="set-sec-head"><span className="set-group-title">云服务器</span><span className="set-row-sub">{stateText}</span></div>
      <div className="set-card">
        <div className="dir-box">
          <label htmlFor="cloud-server-url">服务器地址</label>
          <div className="dir-input-row">
            <input id="cloud-server-url" className="input mono" placeholder="https://cloud.example.com" value={url}
              disabled={!!busy} onChange={(event) => { setUrl(event.target.value); setNotice(undefined); }} />
            <button type="button" className="btn" disabled={!!busy || !url.trim()} onClick={() => void server(false)}>{busy === 'test' ? '测试中…' : '测试连接'}</button>
            <button type="button" className="btn primary" disabled={!!busy || !url.trim()} onClick={() => void server(true)}>{busy === 'save' ? '保存中…' : '测试并保存'}</button>
          </div>
          {(notice || cloud.connectionError) && <div className="set-row-sub" role={notice?.error || !notice ? 'alert' : 'status'}>{notice?.text ?? cloud.connectionError}</div>}
        </div>
        <div className="set-row">
          <div>
            <div className="set-row-title">{loggedIn ? loggedIn.nickname || loggedIn.email : '未登录云账号'}</div>
            <div className="set-row-sub" role="status">{loggedIn ? syncText : '保存服务器后可登录或注册。'}</div>
            {loggedIn && cloud.pendingCount > 0 && <div className="set-row-sub">待同步 · {cloud.pendingCount} 项</div>}
            {cloud.error && cloud.error !== notice?.text && <div className="set-row-sub" role="alert">{cloud.error}</div>}
          </div>
          <div className="dir-input-row">
            <button type="button" className="btn" disabled={!settings.cloudServerUrl} onClick={() => ui.openModal({ kind: 'login' })}>{loggedIn ? '管理账号' : '登录或注册'}</button>
            {loggedIn && <button type="button" className="btn primary" disabled={!enabled || !!busy || cloud.phase === 'syncing'}
              onClick={() => void sync()}>立即同步</button>}
          </div>
        </div>
        <div className="set-row">
          <div><div className="set-row-title">同步歌单、喜爱与最近播放</div><div className="set-row-sub">同步收藏和歌单，并显示当前账号在其他设备上的最近播放。切换账号后，本机已有内容不会自动上传到新账号。</div></div>
          <button type="button" role="switch" aria-label="同步歌单、喜爱与最近播放" aria-checked={settings.cloudSyncPlaylists}
            className={`switch ${settings.cloudSyncPlaylists ? 'on' : ''}`} onClick={() => void toggle('cloudSyncPlaylists')} />
        </div>
        <div className="set-row">
          <div><div className="set-row-title">同步音源与插件源</div><div className="set-row-sub">同步公开订阅地址。脚本、插件文件和授权保留在本机。</div></div>
          <button type="button" role="switch" aria-label="同步音源与插件源" aria-checked={settings.cloudSyncPlugins}
            className={`switch ${settings.cloudSyncPlugins ? 'on' : ''}`} onClick={() => void toggle('cloudSyncPlugins')} />
        </div>
      </div>
    </section>
    {settings.cloudSyncPlugins && cloud.subscriptions.length > 0 && <section>
      <div className="set-sec-head"><span className="set-group-title">云端订阅</span></div>
      <div className="set-card">{cloud.subscriptions.map((subscription) => <div className="set-row" key={`${subscription.kind}:${subscription.url}`}>
        <div style={{ minWidth: 0 }}>
          <div className="set-row-title">{subscription.name}</div>
          <div className="set-row-sub mono" style={{ overflowWrap: 'anywhere' }}>{subscription.url}</div>
        </div>
        {subscription.installed ? <span className="set-row-sub">本机已添加</span>
          : <button type="button" className="btn" disabled={!!busy} onClick={() => void importSubscription(subscription)}>
            {subscription.kind === 'source' && lxImporter?.state !== 'ready' ? '配置音乐源' : '添加到本机'}
          </button>}
      </div>)}</div>
    </section>}
  </>;
};
