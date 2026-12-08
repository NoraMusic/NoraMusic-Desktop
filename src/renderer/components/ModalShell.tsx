import React, { useEffect, useState } from 'react';
import {
  useDesktopClient,
  useLibrarySnapshot,
  usePlayerSnapshot,
  usePluginsSnapshot,
  useSourcesSnapshot,
} from '../client';
import { useNavigation } from '../state/NavigationContext';
import { AI_PROVIDERS, usePreferences } from '../state/PreferencesContext';
import { useUI } from '../state/UIContext';
import { ChevDownIcon, CloseIcon } from './Icons';

export const ModalShell: React.FC = () => {
  const client = useDesktopClient();
  const library = useLibrarySnapshot();
  const pluginsSnap = usePluginsSnapshot();
  const sourcesSnap = useSourcesSnapshot();
  const player = usePlayerSnapshot();
  const nav = useNavigation();
  const { prefs, patchPrefs } = usePreferences();
  const ui = useUI();

  const [playlistName, setPlaylistName] = useState('');
  const [playlistTab, setPlaylistTab] = useState<'create' | 'import'>('create');
  const [importPlatform, setImportPlatform] = useState('网易云音乐');
  const [importUrl, setImportUrl] = useState('');
  const [repoName, setRepoName] = useState('');
  const [repoUrl, setRepoUrl] = useState('');
  const [srcMode, setSrcMode] = useState<'url' | 'file'>('url');
  const [srcUrl, setSrcUrl] = useState('');
  const [srcName, setSrcName] = useState('');
  const [srcFileName, setSrcFileName] = useState('lx-custom-source-v2.js');
  const [srcBusy, setSrcBusy] = useState(false);
  const [srcError, setSrcError] = useState('');
  const [folderName, setFolderName] = useState('本地 Hi-Res 专辑');
  const [relocatePath, setRelocatePath] = useState('');
  const [clearPluginData, setClearPluginData] = useState(false);
  const [eqPresetName, setEqPresetName] = useState('');
  const [aiPrompt, setAiPrompt] = useState('');
  const [aiReply, setAiReply] = useState('');
  const [recListening, setRecListening] = useState(false);
  const [recResult, setRecResult] = useState<string | null>(null);
  const [loginTab, setLoginTab] = useState<'account' | 'server'>('account');
  const [loginMethod, setLoginMethod] = useState<'password' | 'qr'>('password');
  const [loginUser, setLoginUser] = useState(prefs.userName || 'mynora');
  const [loginPass, setLoginPass] = useState('');
  const [serverDraft, setServerDraft] = useState(prefs.cloudServerUrl || 'https://cloud.mynora.app');
  const [roomPickTab, setRoomPickTab] = useState<'library' | 'favorites'>('library');
  const [roomPickQuery, setRoomPickQuery] = useState('');
  const [inviteIncludeCode, setInviteIncludeCode] = useState(true);

  const modal = ui.modal;

  useEffect(() => {
    if (!modal) return;
    if (modal.kind === 'createPlaylist') {
      setPlaylistName('');
      setPlaylistTab(modal.initialTab || 'create');
      setImportUrl('');
    }
    if (modal.kind === 'roomSongPicker') {
      setRoomPickQuery('');
      setRoomPickTab('library');
    }
    if (modal.kind === 'roomInvite') {
      setInviteIncludeCode(true);
    }
    if (modal.kind === 'addRepo') {
      setRepoName('');
      setRepoUrl('');
    }
    if (modal.kind === 'importSource') {
      setSrcMode(modal.initialMode);
      setSrcUrl('');
      setSrcName('');
      setSrcFileName('lx-custom-source-v2.js');
      setSrcError('');
    }
    if (modal.kind === 'relocateLocalFile') {
      setRelocatePath(modal.oldPath ? `新目录/${modal.oldPath}` : '新目录/已恢复音频.flac');
    }
    if (modal.kind === 'pluginDetail') {
      setClearPluginData(false);
    }
    if (modal.kind === 'saveEqPreset') setEqPresetName('');
    if (modal.kind === 'aiAssistant') {
      setAiPrompt('');
      setAiReply('');
    }
    if (modal.kind === 'recognize') {
      setRecListening(false);
      setRecResult(null);
    }
    if (modal.kind === 'login') {
      setLoginTab(modal.initialTab || (prefs.cloudServerConnected ? 'account' : 'server'));
    }
  }, [modal]);

  if (!modal) return null;

  const renderBody = () => {
    switch (modal.kind) {
      case 'createPlaylist': {
        const submitCreate = async () => {
          const res = await client.library.createPlaylist({ name: playlistName });
          if (res.ok) {
            ui.closeModal();
            ui.showToast(`已创建空歌单「${res.data.name}」`);
            nav.openPlaylist(res.data.id);
          } else {
            ui.showToast(res.error.message);
          }
        };
        const submitImport = async () => {
          const raw = importUrl.trim();
          if (!raw) {
            ui.showToast('请输入歌单分享链接或歌单 ID');
            return;
          }
          const derivedName = `${importPlatform}导入歌单`;
          const res = await client.library.createPlaylist({ name: derivedName });
          if (res.ok) {
            ui.closeModal();
            ui.showToast(`已从${importPlatform}导入歌单「${res.data.name}」`);
            nav.openPlaylist(res.data.id);
          } else {
            ui.showToast(res.error.message);
          }
        };
        const PLATFORMS = ['网易云音乐', 'QQ 音乐', 'Apple Music', 'Spotify'];
        return (
          <>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <h3 style={{ margin: 0, fontSize: 16 }}>
                {playlistTab === 'create' ? '新建自建歌单' : '导入外部歌单'}
              </h3>
              <button type="button" className="ic-btn" onClick={ui.closeModal} aria-label="关闭弹窗">
                <CloseIcon size={14} />
              </button>
            </div>
            <div className="seg-control" style={{ margin: '12px 0' }}>
              <button
                type="button"
                className={`seg-tab ${playlistTab === 'create' ? 'active' : ''}`}
                onClick={() => setPlaylistTab('create')}
              >
                新建歌单
              </button>
              <button
                type="button"
                className={`seg-tab ${playlistTab === 'import' ? 'active' : ''}`}
                onClick={() => setPlaylistTab('import')}
              >
                导入歌单
              </button>
            </div>

            {playlistTab === 'create' ? (
              <>
                <p style={{ margin: '0 0 12px', fontSize: 12.5, color: 'var(--text-3)' }}>
                  新建歌单默认 0 首曲目，支持同时收藏本地音频与跨曲库线上歌曲。
                </p>
                <input
                  autoFocus
                  className="input"
                  placeholder="输入歌单名称（如：深夜无损精选）"
                  value={playlistName}
                  onChange={(e) => setPlaylistName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void submitCreate();
                  }}
                />
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 16 }}>
                  <button type="button" className="btn" onClick={ui.closeModal}>
                    取消
                  </button>
                  <button type="button" className="btn primary" onClick={() => void submitCreate()}>
                    创建歌单
                  </button>
                </div>
              </>
            ) : (
              <>
                <p style={{ margin: '0 0 12px', fontSize: 12.5, color: 'var(--text-3)' }}>
                  粘贴主流音乐平台的歌单分享链接或歌单 ID，自动解析曲目并创建为本地歌单。
                </p>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                    <span style={{ fontSize: 13, color: 'var(--text-2)' }}>来源平台</span>
                    <button
                      type="button"
                      className="glass-select-btn"
                      onClick={(e) => {
                        ui.openSelectMenu(
                          e.currentTarget,
                          PLATFORMS.map((p) => ({ value: p, label: p })),
                          importPlatform,
                          (val) => setImportPlatform(val)
                        );
                      }}
                    >
                      <span>{importPlatform}</span>
                      <ChevDownIcon size={12} />
                    </button>
                  </div>
                  <input
                    id="in-pl-url"
                    autoFocus
                    className="input mono"
                    placeholder="https://music.163.com/#/playlist?id=... 或纯数字 ID"
                    value={importUrl}
                    onChange={(e) => setImportUrl(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void submitImport();
                    }}
                  />
                </div>
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 16 }}>
                  <button type="button" className="btn" onClick={ui.closeModal}>
                    取消
                  </button>
                  <button type="button" className="btn primary" onClick={() => void submitImport()}>
                    解析并导入
                  </button>
                </div>
              </>
            )}
          </>
        );
      }

      case 'confirmClearQueue':
        return (
          <>
            <h3 style={{ margin: '0 0 8px', fontSize: 16 }}>清空待播清单</h3>
            <p style={{ margin: '0 0 16px', fontSize: 13, color: 'var(--text-2)' }}>
              将清空接下来所有的待播曲目，当前正在播放的曲目和播放历史不会被删除。
            </p>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="btn" onClick={ui.closeModal}>
                取消
              </button>
              <button
                type="button"
                className="danger-btn"
                onClick={async () => {
                  await client.queue.clearUpcoming();
                  ui.closeModal();
                  ui.showToast('已清空待播清单');
                }}
              >
                确认清空
              </button>
            </div>
          </>
        );

      case 'importLocalFolder': {
        const submit = async () => {
          ui.closeModal();
          const res = await client.library.importLocalFolder({ folderName });
          if (res.ok) {
            ui.showToast(`已授权并导入本地目录「${folderName}」`);
          } else {
            ui.showToast(res.error.message);
          }
        };
        return (
          <>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <h3 style={{ margin: 0, fontSize: 16 }}>授权并导入本地音乐目录</h3>
              <button type="button" className="ic-btn" onClick={ui.closeModal} aria-label="关闭弹窗">
                <CloseIcon size={14} />
              </button>
            </div>
            <p style={{ margin: '8px 0 12px', fontSize: 12.5, color: 'var(--text-3)' }}>
              扫描 MP3 / AAC / M4A / FLAC 文件、提取封面与内嵌标签，按规范化路径自动去重。
            </p>
            <input
              autoFocus
              className="input"
              placeholder="输入目录显示名（在 Electron 中将调用系统目录选择器）"
              value={folderName}
              onChange={(e) => setFolderName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void submit();
              }}
            />
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 16 }}>
              <button type="button" className="btn" onClick={ui.closeModal}>
                取消
              </button>
              <button type="button" className="btn primary" onClick={() => void submit()}>
                开始导入
              </button>
            </div>
          </>
        );
      }

      case 'relocateLocalFile': {
        const submit = async () => {
          const res = await client.library.relocateLocalFile({
            fileId: modal.fileId,
            newDisplayPath: relocatePath,
          });
          if (res.ok) {
            ui.closeModal();
            ui.showToast(`已重新定位「${modal.trackTitle}」，原收藏与歌单引用已保留`);
          } else {
            ui.showToast(res.error.message);
          }
        };
        return (
          <>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <h3 style={{ margin: 0, fontSize: 16 }}>重新定位缺失的本地文件</h3>
              <button type="button" className="ic-btn" onClick={ui.closeModal} aria-label="关闭弹窗">
                <CloseIcon size={14} />
              </button>
            </div>
            <p style={{ margin: '8px 0 10px', fontSize: 12.5, color: 'var(--text-2)' }}>
              曲目「{modal.trackTitle}」原路径不可访问（{modal.oldPath || '未知路径'}）。重新定位后将保留持久 fileId、收藏和歌单记录。
            </p>
            <input
              autoFocus
              className="input mono"
              value={relocatePath}
              onChange={(e) => setRelocatePath(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void submit();
              }}
            />
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 16 }}>
              <button type="button" className="btn" onClick={ui.closeModal}>
                取消
              </button>
              <button type="button" className="btn primary" onClick={() => void submit()}>
                确认重定位
              </button>
            </div>
          </>
        );
      }

      case 'pluginPermission': {
        const p = pluginsSnap.plugins.find((x) => x.id === modal.pluginId);
        if (!p) return null;
        const targetPerms =
          modal.mode === 'update'
            ? p.permissions.filter((g) => g.isNewInCandidate)
            : p.permissions.filter((g) => !g.granted);

        const confirm = async () => {
          if (modal.mode === 'update') {
            const res = await client.plugins.updatePlugin({
              pluginId: p.id,
              approveNewPermissions: true,
            });
            if (res.ok) {
              ui.closeModal();
              ui.showToast(`已授权并更新「${p.name}」至最新版本`);
            } else {
              ui.showToast(res.error.message);
            }
          } else {
            const res = await client.plugins.setEnabled({
              pluginId: p.id,
              enabled: true,
              grantedPermissionKeys: p.permissions.map((g) => g.key),
            });
            if (res.ok) {
              ui.closeModal();
              ui.showToast(`已授权并启用「${p.name}」`);
            } else {
              ui.showToast(res.error.message);
            }
          }
        };

        return (
          <>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <h3 style={{ margin: 0, fontSize: 16 }}>
                {modal.mode === 'update' ? '更新权限确认' : '插件权限授权确认'}
              </h3>
              <button type="button" className="ic-btn" onClick={ui.closeModal} aria-label="关闭弹窗">
                <CloseIcon size={14} />
              </button>
            </div>
            <p style={{ margin: '8px 0 12px', fontSize: 12.5, color: 'var(--text-2)' }}>
              {modal.mode === 'update'
                ? `升级「${p.name}」至 v${p.candidateVersion} 申请以下新增权限。拒绝授权将继续保留当前版本 v${p.version} 运行。`
                : `启用「${p.name}」（${p.publisherName} · v${p.version}）前，请确认其网络访问域权限：`}
            </p>
            <div className="perm-box">
              {targetPerms.map((g) => (
                <div key={g.key} className="perm-item">
                  <div>
                    <div style={{ fontWeight: 600 }}>
                      {g.name} {g.required ? '(必需)' : '(可选)'}
                    </div>
                    <div style={{ color: 'var(--text-3)', marginTop: 2 }}>{g.reason}</div>
                    <div className="perm-origin-list">
                      {g.origins.map((o) => (
                        <span key={o} className="mini-tag mono">
                          {o}
                        </span>
                      ))}
                    </div>
                  </div>
                </div>
              ))}
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 16 }}>
              <button type="button" className="btn" onClick={ui.closeModal}>
                拒绝并保持现状
              </button>
              <button type="button" className="btn primary" onClick={() => void confirm()}>
                {modal.mode === 'update' ? '同意新增权限并更新' : '同意授权并启用'}
              </button>
            </div>
          </>
        );
      }

      case 'pluginImportPreflight': {
        const pre = modal.preflight;
        return (
          <>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <h3 style={{ margin: 0, fontSize: 16 }}>本地包导入预检</h3>
              <button type="button" className="ic-btn" onClick={ui.closeModal} aria-label="关闭弹窗">
                <CloseIcon size={14} />
              </button>
            </div>
            <div style={{ margin: '8px 0', fontSize: 12.5, color: 'var(--text-2)' }}>
              文件：<span className="mono">{pre.fileName}</span>
            </div>

            {pre.error ? (
              <div className="perm-box" style={{ borderColor: 'var(--accent-vivid)' }}>
                <strong style={{ color: 'var(--accent-text)', fontSize: 13 }}>
                  校验失败（{pre.error.code}）
                </strong>
                <div style={{ fontSize: 12.5 }}>{pre.error.message}</div>
                {pre.error.traceId && (
                  <div className="mono" style={{ fontSize: 11, color: 'var(--text-3)' }}>
                    traceId: {pre.error.traceId}
                  </div>
                )}
              </div>
            ) : pre.fileKind === 'nmp' && pre.plugin ? (
              <>
                {pre.warning && (
                  <p style={{ margin: '6px 0 10px', fontSize: 12, color: 'var(--accent-text)' }}>
                    {pre.warning}
                  </p>
                )}
                <div className="perm-box">
                  <div style={{ fontSize: 13, fontWeight: 600 }}>
                    {pre.plugin.name} · v{pre.plugin.version}
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--text-3)' }}>
                    发布者：{pre.plugin.publisherName} · 来源：
                    {pre.plugin.installSource === 'localSigned' ? '本地签名包' : '本地未签名包'}
                  </div>
                  <div className="mono" style={{ fontSize: 11, color: 'var(--text-3)' }}>
                    SHA-256: {pre.plugin.artifactSha256}
                  </div>
                  {pre.plugin.permissions.map((g) => (
                    <div key={g.key} style={{ fontSize: 12 }}>
                      申请权限：{g.name} → <span className="mono">{g.origins.join(', ')}</span>
                    </div>
                  ))}
                </div>
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 16 }}>
                  <button type="button" className="btn" onClick={ui.closeModal}>
                    取消
                  </button>
                  <button
                    type="button"
                    className="btn primary"
                    onClick={async () => {
                      const res = await client.plugins.confirmLocalInstall({
                        operationId: pre.operationId,
                      });
                      if (res.ok) {
                        ui.closeModal();
                        nav.openSettingsTab('plugins', 'installed');
                        ui.showToast(`已安装「${pre.plugin!.name}」，请在插件中心启用`);
                      } else {
                        ui.showToast(res.error.message);
                      }
                    }}
                  >
                    确认安装（默认停用）
                  </button>
                </div>
              </>
            ) : pre.fileKind === 'lx_js' && pre.sourceDraft ? (
              <>
                <div className="perm-box">
                  <div style={{ fontSize: 13, fontWeight: 600 }}>{pre.sourceDraft.name}</div>
                  <div style={{ fontSize: 12, color: 'var(--text-3)' }}>
                    洛雪自定义音源 · 选用后检查支持的平台和音质
                  </div>
                  <div className="mono" style={{ fontSize: 11, color: 'var(--text-3)' }}>
                    摘要：{pre.sourceDraft.scriptDigest}
                  </div>
                </div>
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 16 }}>
                  <button type="button" className="btn" onClick={ui.closeModal}>
                    取消
                  </button>
                  <button
                    type="button"
                    className="btn primary"
                    onClick={async () => {
                      const res = await client.sources.importFromFile({ fileName: pre.fileName });
                      if (res.ok) {
                        ui.closeModal();
                        nav.openSettingsTab('sources');
                        ui.showToast(`已导入「${res.data.name}」，可在列表中选用`);
                      } else {
                        ui.showToast(res.error.message);
                      }
                    }}
                  >
                    导入洛雪音源
                  </button>
                </div>
              </>
            ) : (
              <>
                <div className="perm-box">
                  <div style={{ fontSize: 12.5 }}>{pre.warning}</div>
                </div>
                <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 16 }}>
                  <button type="button" className="btn primary" onClick={ui.closeModal}>
                    知道了
                  </button>
                </div>
              </>
            )}
          </>
        );
      }

      case 'pluginDetail': {
        const p = pluginsSnap.plugins.find((x) => x.id === modal.pluginId);
        if (!p) return null;
        return (
          <>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <div>
                <h3 style={{ margin: 0, fontSize: 16 }}>{p.name}</h3>
                <div className="mono" style={{ fontSize: 11.5, color: 'var(--text-3)', marginTop: 2 }}>
                  {p.id} · v{p.version} · API v{p.apiVersion}
                </div>
              </div>
              <button type="button" className="ic-btn" onClick={ui.closeModal} aria-label="关闭弹窗">
                <CloseIcon size={14} />
              </button>
            </div>
            <p style={{ margin: '10px 0 12px', fontSize: 12.5, color: 'var(--text-2)' }}>
              {p.description}
            </p>
            <div className="perm-box">
              <div style={{ fontSize: 12, color: 'var(--text-3)' }}>
                发布者：{p.publisherName}（<span className="mono">{p.publisherId}</span>）
              </div>
              <div style={{ fontSize: 12, color: 'var(--text-3)' }}>
                状态：<strong style={{ color: 'var(--text-1)' }}>{p.state}</strong> · 摘要：
                <span className="mono">{p.artifactSha256.slice(0, 14)}…</span>
              </div>
              {p.previousVersion && (
                <div style={{ fontSize: 12, color: 'var(--text-3)' }}>
                  上一可用版本：<span className="mono">v{p.previousVersion}</span>
                </div>
              )}
              {p.lastError && (
                <div
                  style={{
                    marginTop: 4,
                    padding: '8px 10px',
                    borderRadius: 8,
                    background: 'var(--accent-soft)',
                    color: 'var(--accent-text)',
                    fontSize: 12,
                  }}
                >
                  <div>
                    <strong>故障诊断（{p.lastError.code}）</strong>：{p.lastError.message}
                  </div>
                  {(p.lastError.traceId || p.traceId) && (
                    <div className="mono" style={{ fontSize: 11, opacity: 0.85, marginTop: 2 }}>
                      traceId: {p.lastError.traceId || p.traceId}
                    </div>
                  )}
                </div>
              )}
            </div>

            <div style={{ marginTop: 12 }}>
              <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>权限与授权账本</div>
              <div className="perm-box">
                {p.permissions.map((g) => (
                  <div key={g.key} className="perm-item">
                    <div>
                      <div style={{ fontWeight: 600 }}>
                        {g.name} {g.required ? '· 必需' : '· 可选'}
                      </div>
                      <div style={{ color: 'var(--text-3)' }}>{g.reason}</div>
                      <div className="perm-origin-list">
                        {g.origins.map((o) => (
                          <span key={o} className="mini-tag mono">
                            {o}
                          </span>
                        ))}
                      </div>
                    </div>
                    {p.installed && g.granted && (
                      <button
                        type="button"
                        className="danger-btn"
                        style={{ padding: '4px 9px', fontSize: 11.5 }}
                        onClick={async () => {
                          await client.plugins.revokePermission({
                            pluginId: p.id,
                            permissionKey: g.key,
                          });
                          ui.showToast(
                            g.required
                              ? `已撤销必需权限并停用「${p.name}」`
                              : `已撤销可选权限`
                          );
                        }}
                      >
                        撤销
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>

            {p.installed && (
              <label
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  marginTop: 12,
                  fontSize: 12,
                  color: 'var(--text-3)',
                }}
              >
                <input
                  type="checkbox"
                  checked={clearPluginData}
                  onChange={(e) => setClearPluginData(e.target.checked)}
                />
                卸载时同时清理该插件的私有 KV 数据（不影响你的收藏与歌单）
              </label>
            )}

            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 8,
                marginTop: 16,
                flexWrap: 'wrap',
              }}
            >
              <div style={{ display: 'flex', gap: 6 }}>
                {p.installed && p.rollbackAvailable && p.previousVersion && (
                  <button
                    type="button"
                    className="btn"
                    onClick={async () => {
                      const res = await client.plugins.rollbackPlugin({ pluginId: p.id });
                      if (res.ok) {
                        ui.showToast(`已将「${p.name}」回退至 v${p.previousVersion}（KV 快照已还原）`);
                      } else {
                        ui.showToast(res.error.message);
                      }
                    }}
                  >
                    回退至 v{p.previousVersion}
                  </button>
                )}
                {p.installed && (
                  <button
                    type="button"
                    className="danger-btn"
                    onClick={async () => {
                      await client.plugins.uninstallPlugin({
                        pluginId: p.id,
                        clearData: clearPluginData,
                      });
                      ui.closeModal();
                      ui.showToast(`已卸载「${p.name}」，收藏与歌单已保留`);
                    }}
                  >
                    卸载插件
                  </button>
                )}
              </div>

              <div style={{ display: 'flex', gap: 6 }}>
                {p.installed && (p.state === 'faulted' || p.state === 'invalid') && (
                  <button
                    type="button"
                    className="btn primary"
                    onClick={async () => {
                      const res = await client.plugins.setEnabled({
                        pluginId: p.id,
                        enabled: true,
                      });
                      if (res.ok) {
                        ui.showToast(`已重新启动「${p.name}」`);
                      } else if (res.error.code === 'PLUGIN_PERMISSION_REQUIRED') {
                        ui.openModal({ kind: 'pluginPermission', pluginId: p.id, mode: 'enable' });
                      } else {
                        ui.showToast(res.error.message);
                      }
                    }}
                  >
                    重试启用
                  </button>
                )}
                {p.installed && p.hasUpdate && (
                  <button
                    type="button"
                    className="btn primary"
                    onClick={async () => {
                      const res = await client.plugins.updatePlugin({ pluginId: p.id });
                      if (res.ok) {
                        ui.showToast(`已更新「${p.name}」至最新版本`);
                      } else if (res.error.code === 'PLUGIN_PERMISSION_REQUIRED') {
                        ui.openModal({ kind: 'pluginPermission', pluginId: p.id, mode: 'update' });
                      } else {
                        ui.showToast(res.error.message);
                      }
                    }}
                  >
                    更新至 v{p.candidateVersion}
                  </button>
                )}
                {!p.installed && (
                  <button
                    type="button"
                    className="btn primary"
                    onClick={async () => {
                      await client.plugins.installFromStore({ pluginId: p.id });
                      ui.showToast(`已安装「${p.name}」（默认停用，可在「已安装」中启用）`);
                    }}
                  >
                    安装插件
                  </button>
                )}
                <button type="button" className="btn" onClick={ui.closeModal}>
                  关闭
                </button>
              </div>
            </div>
          </>
        );
      }

      case 'addRepo': {
        const submit = async () => {
          const res = await client.plugins.addRepo({ name: repoName, url: repoUrl });
          if (res.ok) {
            ui.closeModal();
            ui.showToast('已添加商店源并同步索引');
          } else {
            ui.showToast(res.error.message);
          }
        };
        return (
          <>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <h3 style={{ margin: 0, fontSize: 16 }}>添加商店源</h3>
              <button type="button" className="ic-btn" onClick={ui.closeModal} aria-label="关闭弹窗">
                <CloseIcon size={14} />
              </button>
            </div>
            <p style={{ margin: '8px 0 12px', fontSize: 12.5, color: 'var(--text-3)' }}>
              输入 HTTPS 索引地址（registry.json）或 GitHub 仓库链接。
            </p>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <input
                autoFocus
                className="input"
                placeholder="商店源名称（如：社区扩展源）"
                value={repoName}
                onChange={(e) => setRepoName(e.target.value)}
              />
              <input
                className="input mono"
                placeholder="https://github.com/org/repo 或 https://.../registry.json"
                value={repoUrl}
                onChange={(e) => setRepoUrl(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void submit();
                }}
              />
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 16 }}>
              <button type="button" className="btn" onClick={ui.closeModal}>
                取消
              </button>
              <button type="button" className="btn primary" onClick={() => void submit()}>
                添加并同步
              </button>
            </div>
          </>
        );
      }

      case 'importSource': {
        const submit = async () => {
          setSrcBusy(true);
          setSrcError('');
          try {
            const res = srcMode === 'url'
              ? await client.sources.importFromUrl({ url: srcUrl.trim(), name: srcName.trim() || undefined })
              : await client.sources.importFromFile({ fileName: srcFileName });
            if (res.ok) {
              ui.closeModal();
              ui.showToast(res.data.pendingOrigins.length
                ? `已导入「${res.data.name}」，有待确认的接口域名`
                : `已导入「${res.data.name}」，可在列表中选用`);
            } else if (res.error.code !== 'CANCELLED') {
              setSrcError(res.error.message);
            }
          } finally {
            setSrcBusy(false);
          }
        };
        const selectMode = (mode: 'url' | 'file') => {
          setSrcMode(mode);
          setSrcError('');
        };
        return (
          <form onSubmit={(event) => {
            event.preventDefault();
            if (!srcBusy) void submit();
          }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <h3 style={{ margin: 0, fontSize: 16 }}>导入洛雪音源</h3>
              <button type="button" className="ic-btn" disabled={srcBusy} onClick={ui.closeModal} aria-label="关闭弹窗">
                <CloseIcon size={14} />
              </button>
            </div>
            <div className="seg-control" role="group" aria-label="导入方式" style={{ margin: '12px 0' }}>
              <button
                type="button"
                className={`seg-tab ${srcMode === 'file' ? 'active' : ''}`}
                aria-pressed={srcMode === 'file'}
                disabled={srcBusy}
                onClick={() => selectMode('file')}
              >
                本地 .js 文件
              </button>
              <button
                type="button"
                className={`seg-tab ${srcMode === 'url' ? 'active' : ''}`}
                aria-pressed={srcMode === 'url'}
                disabled={srcBusy}
                onClick={() => selectMode('url')}
              >
                HTTPS 链接
              </button>
            </div>

            {srcMode === 'url' ? (
              <div className="src-import-fields">
                <label>
                  洛雪脚本链接
                  <input
                    autoFocus
                    type="url"
                    required
                    disabled={srcBusy}
                    className="input mono"
                    placeholder="https://"
                    maxLength={2048}
                    value={srcUrl}
                    onChange={(e) => setSrcUrl(e.target.value)}
                  />
                </label>
                <label>
                  音源名称（可选）
                  <input
                    className="input"
                    disabled={srcBusy}
                    maxLength={120}
                    value={srcName}
                    onChange={(e) => setSrcName(e.target.value)}
                  />
                </label>
              </div>
            ) : client.isElectron ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <span style={{ fontSize: 12.5, color: 'var(--text-2)' }}>
                  选择洛雪自定义音源的 .js 文件，也可以把文件拖进主窗口。
                </span>
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <input
                  autoFocus
                  className="input mono"
                  aria-label="脚本文件名"
                  disabled={srcBusy}
                  placeholder="脚本文件名（如 lx-source.js）"
                  value={srcFileName}
                  onChange={(e) => setSrcFileName(e.target.value)}
                />
                <span style={{ fontSize: 12, color: 'var(--text-3)' }}>
                  也可以把 .js 文件拖进主窗口。
                </span>
              </div>
            )}
            {srcError && <p className="src-import-error" role="alert">{srcError}</p>}

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 16 }}>
              <button type="button" className="btn" disabled={srcBusy} onClick={ui.closeModal}>
                取消
              </button>
              <button type="submit" className="btn primary" disabled={srcBusy}>
                {srcBusy ? '导入中…' : srcMode === 'file' && client.isElectron ? '选择本地 .js 文件' : '导入音源'}
              </button>
            </div>
          </form>
        );
      }

      case 'sourcePermission': {
        const src = sourcesSnap.sources.find((s) => s.id === modal.sourceId);
        if (!src) return null;
        return (
          <>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <h3 style={{ margin: 0, fontSize: 16 }}>确认音源接口域名</h3>
              <button type="button" className="ic-btn" onClick={ui.closeModal} aria-label="关闭弹窗">
                <CloseIcon size={14} />
              </button>
            </div>
            <p style={{ margin: '8px 0 12px', fontSize: 12.5, color: 'var(--text-2)' }}>
              洛雪音源「{src.name}」请求访问以下接口域名。授权适用于当前脚本。
            </p>
            <div className="perm-box">
              {src.pendingOrigins.map((origin) => (
                <span key={origin} className="mini-tag mono">
                  {origin}
                </span>
              ))}
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 16 }}>
              <button type="button" className="btn" onClick={ui.closeModal}>
                暂不授权
              </button>
              <button
                type="button"
                className="btn primary"
                onClick={async () => {
                  const approval = await client.sources.approveOrigins({
                    sourceId: src.id,
                    origins: src.pendingOrigins,
                  });
                  if (!approval.ok) {
                    ui.showToast(approval.error.message);
                    return;
                  }
                  if (modal.activateAfter) {
                    const actRes = await client.sources.activate({ sourceId: src.id });
                    if (!actRes.ok) {
                      ui.showToast(actRes.error.message);
                      if (actRes.error.action !== 'grantPermission') ui.closeModal();
                      return;
                    }
                    ui.showToast(`已授权并选用「${src.name}」`);
                  } else {
                    ui.showToast(`已确认「${src.name}」网络域授权`);
                  }
                  ui.closeModal();
                }}
              >
                {modal.activateAfter ? '确认域并激活音源' : '确认域授权'}
              </button>
            </div>
          </>
        );
      }

      case 'sourceDetail': {
        const src = sourcesSnap.sources.find((s) => s.id === modal.sourceId);
        if (!src) return null;
        return (
          <>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <h3 style={{ margin: 0, fontSize: 16 }}>{src.name}</h3>
              <button type="button" className="ic-btn" onClick={ui.closeModal} aria-label="关闭弹窗">
                <CloseIcon size={14} />
              </button>
            </div>
            <p style={{ margin: '8px 0 12px', fontSize: 12.5, color: 'var(--text-2)' }}>
              {src.description}
            </p>
            <div className="perm-box">
              <div style={{ fontSize: 12 }}>
                协议：<strong>{src.protocol.toUpperCase()}</strong> · 版本：
                <span className="mono">v{src.version}</span> · 握手状态：{src.handshakeStatus}
              </div>
              <div className="mono" style={{ fontSize: 11.5, color: 'var(--text-3)' }}>
                摘要：{src.scriptDigest}
              </div>
              <div style={{ fontSize: 12 }}>
                支持平台：{src.platforms.join(' / ')} · 音质：{src.qualities.join(' / ')}
              </div>
              {src.lastTest && (
                <div style={{ fontSize: 12, color: 'var(--text-2)' }}>
                  最近测试：{src.lastTest.message}（{src.lastTest.testedAt}）
                </div>
              )}
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 16 }}>
              {src.pendingOrigins.length > 0 && (
                <button
                  type="button"
                  className="btn primary"
                  onClick={() =>
                    ui.openModal({
                      kind: 'sourcePermission',
                      sourceId: src.id,
                      activateAfter: false,
                    })
                  }
                >
                  确认待授权域
                </button>
              )}
              <button type="button" className="btn" onClick={ui.closeModal}>
                关闭
              </button>
            </div>
          </>
        );
      }

      case 'saveEqPreset': {
        const submit = () => {
          const clean = eqPresetName.trim();
          if (!clean) {
            ui.showToast('请输入预设名称');
            return;
          }
          patchPrefs({
            customEqPresets: { ...prefs.customEqPresets, [clean]: [...prefs.proEqVals] },
            proEqPreset: clean,
          });
          ui.closeModal();
          ui.showToast(`已保存均衡器预设「${clean}」`);
        };
        return (
          <>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <h3 style={{ margin: 0, fontSize: 16 }}>保存自定义 EQ 预设</h3>
              <button type="button" className="ic-btn" onClick={ui.closeModal} aria-label="关闭弹窗">
                <CloseIcon size={14} />
              </button>
            </div>
            <p style={{ margin: '8px 0 12px', fontSize: 12.5, color: 'var(--text-3)' }}>
              将当前 10 段参量曲线保存为个人预设，随时在设置页切换。
            </p>
            <input
              autoFocus
              className="input"
              placeholder="输入预设名（如：深夜人声）"
              value={eqPresetName}
              onChange={(e) => setEqPresetName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') submit();
              }}
            />
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 16 }}>
              <button type="button" className="btn" onClick={ui.closeModal}>
                取消
              </button>
              <button type="button" className="btn primary" onClick={submit}>
                保存预设
              </button>
            </div>
          </>
        );
      }

      case 'aiAssistant': {
        const providerName =
          AI_PROVIDERS.find((p) => p.id === prefs.aiProvider)?.name || prefs.aiProvider;
        const ask = (q: string) => {
          const text = q.trim();
          if (!text) return;
          const trackTitle = player.track?.title || '当前曲目';
          const artist = player.track?.artistText || '';
          setAiReply(
            `已结合「${trackTitle}${artist ? ` · ${artist}` : ''}」为你生成建议：\n• 推荐同风格曲目：晴天、蒲公英的约定、江南\n• 建议 EQ 预设：${prefs.proEqOn ? prefs.proEqPreset : '人声增强'}（可在设置 → 音频与播放中一键切换）`
          );
        };
        return (
          <>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <h3 style={{ margin: 0, fontSize: 16 }}>Nora AI 音乐助手</h3>
                <span className="mini-tag mono">
                  {prefs.aiApiKey ? `${providerName} · 就绪` : '演示模式'}
                </span>
              </div>
              <button type="button" className="ic-btn" onClick={ui.closeModal} aria-label="关闭弹窗">
                <CloseIcon size={14} />
              </button>
            </div>
            <div className="perm-box" style={{ margin: '10px 0 12px' }}>
              <div style={{ fontSize: 12.5, fontWeight: 600 }}>
                当前曲目：{player.track ? `${player.track.title} — ${player.track.artistText}` : '未在播放'}
              </div>
              <div style={{ fontSize: 11.5, color: 'var(--text-3)' }}>
                服务商：{providerName} · 模型：<span className="mono">{prefs.aiModel}</span>
              </div>
            </div>
            <div className="chips" style={{ marginBottom: 10 }}>
              <button
                type="button"
                className="var-chip"
                onClick={async () => {
                  await client.queue.refillRecommended();
                  ui.showToast('已按当前曲风为你补充推荐续播曲目');
                  setAiReply('已将同曲风推荐曲目加入待播队列，随时可切歌试听。');
                }}
              >
                按当前曲风续播
              </button>
              {['解读这首歌的编曲与情绪', '推荐适合的 10 段 EQ 方案'].map((chip) => (
                <button
                  key={chip}
                  type="button"
                  className="var-chip"
                  onClick={() => {
                    setAiPrompt(chip);
                    ask(chip);
                  }}
                >
                  {chip}
                </button>
              ))}
              <button
                type="button"
                className="var-chip"
                onClick={() => {
                  ui.closeModal();
                  nav.openSettingsTab('ai');
                }}
              >
                配置 AI 服务
              </button>
            </div>
            {aiReply && (
              <div
                className="perm-box"
                style={{ marginBottom: 10, whiteSpace: 'pre-line', fontSize: 12.5, lineHeight: 1.6 }}
              >
                {aiReply}
              </div>
            )}
            <div className="dir-input-row">
              <input
                autoFocus
                className="input"
                placeholder="问点什么，例如：生成一份雨夜通勤歌单…"
                value={aiPrompt}
                onChange={(e) => setAiPrompt(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') ask(aiPrompt);
                }}
              />
              <button type="button" className="btn primary" onClick={() => ask(aiPrompt)}>
                发送
              </button>
            </div>
          </>
        );
      }

      case 'recognize':
        return (
          <>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <h3 style={{ margin: 0, fontSize: 16 }}>听歌识曲</h3>
              <button type="button" className="ic-btn" onClick={ui.closeModal} aria-label="关闭弹窗">
                <CloseIcon size={14} />
              </button>
            </div>
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: 12,
                padding: '22px 12px',
                textAlign: 'center',
              }}
            >
              <button
                type="button"
                className={`btn primary lg`}
                style={{ borderRadius: 999, padding: '12px 24px' }}
                onClick={() => {
                  setRecListening(true);
                  setRecResult(null);
                  setTimeout(() => {
                    setRecListening(false);
                    setRecResult('七里香 — 周杰伦');
                  }, 900);
                }}
              >
                {recListening ? '正在聆听环境声纹…' : '开始听歌识曲'}
              </button>
              {recResult && (
                <div className="perm-box" style={{ width: '100%' }}>
                  <div style={{ fontWeight: 600, fontSize: 13.5 }}>识别结果：{recResult}</div>
                  <div style={{ display: 'flex', justifyContent: 'center', gap: 8, marginTop: 6 }}>
                    <button
                      type="button"
                      className="btn primary"
                      onClick={() => {
                        ui.closeModal();
                        nav.setSearchQuery('七里香');
                        nav.go('search');
                        void client.catalog.search({
                          query: '七里香',
                          scope: { kind: 'all' },
                          cursor: null,
                          requestId: `rec_${Date.now()}`,
                        });
                      }}
                    >
                      去曲库检索
                    </button>
                  </div>
                </div>
              )}
            </div>
          </>
        );

      case 'login':
        return (
          <>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <h3 style={{ margin: 0, fontSize: 16 }}>账号与云同步</h3>
              <button type="button" className="ic-btn" onClick={ui.closeModal} aria-label="关闭弹窗">
                <CloseIcon size={14} />
              </button>
            </div>

            {prefs.loggedIn && loginTab === 'account' ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginTop: 12 }}>
                <div className="server-pill-bar">
                  <span className="mono" style={{ fontSize: 12 }}>
                    {prefs.cloudServerUrl || 'https://cloud.mynora.app'} · {prefs.cloudServerPing}
                  </span>
                  <button
                    type="button"
                    className="set-text-btn"
                    onClick={() => setLoginTab('server')}
                  >
                    更换服务器
                  </button>
                </div>
                <div className="route-row">
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <span className="sb-avatar">{(prefs.userName || 'N').slice(0, 1).toUpperCase()}</span>
                    <div>
                      <div style={{ fontSize: 13.5, fontWeight: 600 }}>{prefs.userName}</div>
                      <div style={{ fontSize: 11.5, color: 'var(--text-3)' }}>
                        歌单、收藏与偏好设置已开启实时同步
                      </div>
                    </div>
                  </div>
                  <span className="mini-tag" style={{ color: '#28c840' }}>
                    已同步
                  </span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 4 }}>
                  <button
                    type="button"
                    className="danger-btn"
                    onClick={() => {
                      patchPrefs({ loggedIn: false });
                      ui.showToast('已退出登录');
                    }}
                  >
                    退出登录
                  </button>
                  <button
                    type="button"
                    className="btn primary"
                    onClick={() => {
                      ui.closeModal();
                      ui.showToast('资料库同步完成');
                    }}
                  >
                    立即同步资料库
                  </button>
                </div>
              </div>
            ) : (
              <>
                <div className="seg-control" style={{ margin: '12px 0' }}>
                  <button
                    type="button"
                    className={`seg-tab ${loginTab === 'server' ? 'active' : ''}`}
                    onClick={() => setLoginTab('server')}
                  >
                    1. 云服务器
                  </button>
                  <button
                    type="button"
                    className={`seg-tab ${loginTab === 'account' ? 'active' : ''}`}
                    onClick={() => setLoginTab('account')}
                  >
                    2. 账号登录
                  </button>
                </div>

                {loginTab === 'server' ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    <input
                      className="input mono"
                      placeholder="https://cloud.mynora.app"
                      value={serverDraft}
                      onChange={(e) => setServerDraft(e.target.value)}
                    />
                    <div className="chips">
                      <button
                        type="button"
                        className="var-chip"
                        onClick={() => setServerDraft('https://cloud.mynora.app')}
                      >
                        官方演示服
                      </button>
                      <button
                        type="button"
                        className="var-chip"
                        onClick={() => setServerDraft('http://192.168.1.100:8080')}
                      >
                        局域网自建服
                      </button>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 6 }}>
                      <button
                        type="button"
                        className="set-text-btn"
                        onClick={() => {
                          ui.closeModal();
                          nav.openSettingsTab('cloud');
                        }}
                      >
                        前往设置中配置
                      </button>
                      <button
                        type="button"
                        className="btn primary"
                        onClick={() => {
                          patchPrefs({
                            cloudServerUrl: serverDraft.trim() || 'https://cloud.mynora.app',
                            cloudServerConnected: true,
                            cloudServerPing: '22ms',
                          });
                          setLoginTab('account');
                          ui.showToast('云服务器连接成功，请继续登录账号');
                        }}
                      >
                        连接并下一步
                      </button>
                    </div>
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    <div className="seg-control" style={{ alignSelf: 'flex-start' }}>
                      <button
                        type="button"
                        className={`seg-tab ${loginMethod === 'password' ? 'active' : ''}`}
                        onClick={() => setLoginMethod('password')}
                      >
                        账号密码
                      </button>
                      <button
                        type="button"
                        className={`seg-tab ${loginMethod === 'qr' ? 'active' : ''}`}
                        onClick={() => setLoginMethod('qr')}
                      >
                        扫码登录
                      </button>
                    </div>

                    {loginMethod === 'qr' ? (
                      <div
                        style={{
                          display: 'flex',
                          flexDirection: 'column',
                          alignItems: 'center',
                          gap: 10,
                          padding: '14px 8px',
                        }}
                      >
                        <div
                          style={{
                            width: 144,
                            height: 144,
                            borderRadius: 12,
                            background: '#fff',
                            padding: 10,
                            display: 'grid',
                            gridTemplateColumns: 'repeat(7, 1fr)',
                            gap: 3,
                            border: '1px solid var(--border-1)',
                          }}
                        >
                          {Array.from({ length: 49 }).map((_, idx) => (
                            <span
                              key={idx}
                              style={{
                                background:
                                  idx % 2 === 0 || idx < 7 || idx % 7 === 0 ? '#111' : 'transparent',
                                borderRadius: 2,
                              }}
                            />
                          ))}
                        </div>
                        <span style={{ fontSize: 12, color: 'var(--text-3)' }}>
                          使用 NoraMusic 移动端扫描二维码快速授权登录
                        </span>
                        <button
                          type="button"
                          className="btn primary"
                          onClick={() => {
                            patchPrefs({
                              cloudServerConnected: true,
                              cloudServerUrl: prefs.cloudServerUrl || serverDraft,
                              loggedIn: true,
                              userName: loginUser.trim() || 'mynora',
                            });
                            ui.closeModal();
                            ui.showToast(`扫码登录成功，欢迎回来 ${loginUser.trim() || 'mynora'}`);
                          }}
                        >
                          模拟扫码登录
                        </button>
                      </div>
                    ) : (
                      <>
                        <input
                          className="input"
                          placeholder="用户名 / 邮箱"
                          value={loginUser}
                          onChange={(e) => setLoginUser(e.target.value)}
                        />
                        <input
                          className="input"
                          type="password"
                          placeholder="密码"
                          value={loginPass}
                          onChange={(e) => setLoginPass(e.target.value)}
                        />
                        <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 6 }}>
                          <button
                            type="button"
                            className="btn primary"
                            onClick={() => {
                              patchPrefs({
                                cloudServerConnected: true,
                                cloudServerUrl: prefs.cloudServerUrl || serverDraft,
                                loggedIn: true,
                                userName: loginUser.trim() || 'mynora',
                              });
                              ui.closeModal();
                              ui.showToast(`欢迎回来，${loginUser.trim() || 'mynora'}`);
                            }}
                          >
                            登录并开启同步
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                )}
              </>
            )}
          </>
        );

      case 'roomSongPicker': {
        const pool =
          roomPickTab === 'favorites'
            ? library.local.tracks.filter((t) => library.favoriteTrackIds.includes(t.id))
            : [...library.local.tracks, ...library.recentHistory.map((r) => r.track)];
        const dedup = Array.from(new Map(pool.map((t) => [t.id, t])).values()).filter(
          (t) =>
            !roomPickQuery.trim() ||
            t.title.toLowerCase().includes(roomPickQuery.trim().toLowerCase()) ||
            t.artistText.toLowerCase().includes(roomPickQuery.trim().toLowerCase())
        );
        return (
          <>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <h3 style={{ margin: 0, fontSize: 16 }}>房间点歌</h3>
              <button type="button" className="ic-btn" onClick={ui.closeModal} aria-label="关闭弹窗">
                <CloseIcon size={14} />
              </button>
            </div>
            <div style={{ display: 'flex', gap: 8, margin: '12px 0' }}>
              <input
                className="input"
                placeholder="搜索歌曲或歌手…"
                value={roomPickQuery}
                onChange={(e) => setRoomPickQuery(e.target.value)}
              />
              <div className="seg-control" style={{ flexShrink: 0 }}>
                <button
                  type="button"
                  className={`seg-tab ${roomPickTab === 'library' ? 'active' : ''}`}
                  onClick={() => setRoomPickTab('library')}
                >
                  曲库
                </button>
                <button
                  type="button"
                  className={`seg-tab ${roomPickTab === 'favorites' ? 'active' : ''}`}
                  onClick={() => setRoomPickTab('favorites')}
                >
                  喜爱
                </button>
              </div>
            </div>
            <div id="room-picker-list" style={{ maxHeight: 280, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 6 }}>
              {dedup.length === 0 ? (
                <div style={{ padding: 20, textAlign: 'center', fontSize: 12.5, color: 'var(--text-3)' }}>
                  暂无匹配曲目
                </div>
              ) : (
                dedup.slice(0, 20).map((tr) => (
                  <div key={tr.id} className="route-row" style={{ padding: '8px 10px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                      <div className="t-thumb-sm">
                        <img className="img-fill" src={tr.artwork.url} alt="" />
                      </div>
                      <div style={{ minWidth: 0 }}>
                        <div className="ellipsis" style={{ fontSize: 13, fontWeight: 500 }}>
                          {tr.title}
                        </div>
                        <div className="ellipsis" style={{ fontSize: 11.5, color: 'var(--text-3)' }}>
                          {tr.artistText}
                        </div>
                      </div>
                    </div>
                    <button
                      type="button"
                      className="btn primary"
                      style={{ height: 28, fontSize: 12 }}
                      onClick={async () => {
                        await client.queue.enqueueNext({
                          key: tr.key,
                          commandId: `tg_pick_${tr.id}_${Date.now()}`,
                        });
                        ui.showToast(`已点播「${tr.title}」加入房间队列`);
                      }}
                    >
                      点歌
                    </button>
                  </div>
                ))
              )}
            </div>
          </>
        );
      }

      case 'roomInvite': {
        const room = prefs.togetherRoom;
        const inviteText = room
          ? `加入我的 NoraMusic 一起听房间「${room.name}」：#${room.id}${
              inviteIncludeCode && room.accessCode ? `（口令：${room.accessCode}）` : ''
            }`
          : '暂无活跃房间';
        return (
          <>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <h3 style={{ margin: 0, fontSize: 16 }}>邀请好友一起听</h3>
              <button type="button" className="ic-btn" onClick={ui.closeModal} aria-label="关闭弹窗">
                <CloseIcon size={14} />
              </button>
            </div>
            <div className="set-card" style={{ margin: '12px 0' }}>
              <div className="set-row">
                <div>
                  <div className="set-row-title">附带房间口令</div>
                  <div className="set-row-sub">开启后好友可直接凭口令一键进入</div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={inviteIncludeCode}
                  className={`switch ${inviteIncludeCode ? 'on' : ''}`}
                  onClick={() => setInviteIncludeCode((v) => !v)}
                />
              </div>
            </div>
            <div className="preview-strip mono" style={{ marginBottom: 14 }}>
              {inviteText}
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="btn" onClick={ui.closeModal}>
                关闭
              </button>
              <button
                type="button"
                className="btn primary"
                onClick={() => {
                  navigator.clipboard?.writeText(inviteText).catch(() => {});
                  ui.closeModal();
                  ui.showToast('已复制房间邀请口令');
                }}
              >
                复制邀请链接
              </button>
            </div>
          </>
        );
      }

      case 'roomSettings': {
        const room = prefs.togetherRoom;
        if (!room) return null;
        return (
          <>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <h3 style={{ margin: 0, fontSize: 16 }}>房间设置</h3>
              <button type="button" className="ic-btn" onClick={ui.closeModal} aria-label="关闭弹窗">
                <CloseIcon size={14} />
              </button>
            </div>
            <div className="set-card" style={{ margin: '12px 0' }}>
              <div className="set-row">
                <div>
                  <div className="set-row-title">{room.name}</div>
                  <div className="set-row-sub mono">
                    #{room.id} · {room.duo ? '双人房' : '多人房'} · {room.members.length} 人在线
                  </div>
                </div>
              </div>
              {room.members
                .filter((m) => !m.isOwner)
                .map((m) => (
                  <div key={m.id} className="set-row">
                    <div className="set-row-title">{m.name}</div>
                    <button
                      type="button"
                      className="btn"
                      onClick={() => {
                        patchPrefs({
                          togetherRoom: {
                            ...room,
                            isOwner: false,
                            members: room.members.map((x) => ({ ...x, isOwner: x.id === m.id })),
                          },
                        });
                        ui.closeModal();
                        ui.showToast(`已将房主移交给 ${m.name}`);
                      }}
                    >
                      移交房主
                    </button>
                  </div>
                ))}
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
              <button
                type="button"
                className="danger-btn"
                onClick={() => {
                  patchPrefs({ togetherRoom: null });
                  ui.closeModal();
                  ui.showToast('已离开一起听房间');
                }}
              >
                离开房间
              </button>
              <button type="button" className="btn" onClick={ui.closeModal}>
                完成
              </button>
            </div>
          </>
        );
      }

      case 'capabilityNotice':
        return (
          <>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <h3 style={{ margin: 0, fontSize: 16 }}>{modal.title}</h3>
              <button type="button" className="ic-btn" onClick={ui.closeModal} aria-label="关闭弹窗">
                <CloseIcon size={14} />
              </button>
            </div>
            <p style={{ margin: '10px 0 16px', fontSize: 13, lineHeight: 1.6, color: 'var(--text-2)' }}>
              {modal.description}
            </p>
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <button type="button" className="btn primary" onClick={ui.closeModal}>
                知道了
              </button>
            </div>
          </>
        );
    }
  };

  return (
    <div
      id="modal-shell"
      className="modal-mask"
      onClick={(e) => {
        if (e.target === e.currentTarget) ui.closeModal();
      }}
    >
      <div
        id="modal-body"
        className="modal-card lg-surface"
        role="dialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
      >
        {renderBody()}
      </div>
    </div>
  );
};
