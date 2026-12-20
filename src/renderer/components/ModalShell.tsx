import React, { useEffect, useState } from 'react';
import type { MusicSourceDTO, MusicSourceTestResult } from '../../shared';
import {
  useDesktopClient, useDesktopSettings,
  usePlayerSnapshot,
  usePluginsSnapshot,
  useSourcesSnapshot,
} from '../client';
import { useNavigation } from '../state/NavigationContext';
import { sourcePermissionModal } from '../state/sourceSelection';
import { useUI } from '../state/UIContext';
import { AiAssistant } from './AiAssistant';
import { CloudAccountDialog } from './CloudAccountDialog';
import { CheckIcon, CloseIcon, PingIcon } from './Icons';
import { ExternalPlaylistImportPanel } from './ExternalPlaylistImportPanel';
import { BatchDownloadDialog, BatchPlaylistDialog, ConfirmLibraryDialog, PlaylistEditDialog, TrackInfoDialog } from './LibraryDialogs';

const SOURCE_DETAIL_PLATFORM_LABELS: Record<string, string> = {
  wy: '网易云',
  tx: 'QQ',
  kg: '酷狗',
  kw: '酷我',
  mg: '咪咕',
  qs: '汽水',
};

const SOURCE_DETAIL_QUALITY_LABELS: Record<string, string> = {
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
  SOURCE_DETAIL_PLATFORM_LABELS[platform.toLowerCase()] ?? platform.toUpperCase();

const formatSourceQuality = (quality: string): string =>
  SOURCE_DETAIL_QUALITY_LABELS[quality] ?? quality;

const formatHandshakeStatus = (status: MusicSourceDTO['handshakeStatus']): { label: string; tone: 'ok' | 'warn' | 'err' | 'muted' } => {
  switch (status) {
    case 'ready':
      return { label: '已就绪', tone: 'ok' };
    case 'needsPermission':
      return { label: '待授权域', tone: 'warn' };
    case 'failed':
      return { label: '连接异常', tone: 'err' };
    default:
      return { label: '未测试', tone: 'muted' };
  }
};

const formatOriginType = (originType: MusicSourceDTO['originType']): string => {
  switch (originType) {
    case 'file':
      return '本地文件导入';
    case 'url':
      return 'HTTPS 链接导入';
    case 'plugin':
      return '插件音源';
    case 'builtin':
      return '内置音源';
    default:
      return String(originType);
  }
};

const formatLocalTime = (iso?: string): string => {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
};

const getDetailLatencyTone = (lastTest?: MusicSourceTestResult): 'fast' | 'mid' | 'slow' | 'error' => {
  if (!lastTest) return 'mid';
  if (lastTest.status === 'failed') return 'error';
  if (lastTest.latencyMs <= 600) return 'fast';
  if (lastTest.latencyMs <= 1500) return 'mid';
  return 'slow';
};

export const ModalShell: React.FC = () => {
  const client = useDesktopClient();
  const pluginsSnap = usePluginsSnapshot();
  const sourcesSnap = useSourcesSnapshot();
  const player = usePlayerSnapshot();
  const nav = useNavigation();
  const settings = useDesktopSettings();
  const ui = useUI();

  const [playlistName, setPlaylistName] = useState('');
  const [playlistTab, setPlaylistTab] = useState<'create' | 'import'>('create');
  const [playlistImportBusy, setPlaylistImportBusy] = useState(false);
  const [playlistCreateBusy, setPlaylistCreateBusy] = useState(false);
  const [repoName, setRepoName] = useState('');
  const [repoUrl, setRepoUrl] = useState('');
  const [srcMode, setSrcMode] = useState<'url' | 'file'>('url');
  const [srcUrl, setSrcUrl] = useState('');
  const [srcName, setSrcName] = useState('');
  const [srcBusy, setSrcBusy] = useState(false);
  const [srcError, setSrcError] = useState('');
  const [clearPluginData, setClearPluginData] = useState(false);
  const [eqPresetName, setEqPresetName] = useState('');
  const [detailTesting, setDetailTesting] = useState(false);
  const [digestCopied, setDigestCopied] = useState(false);

  const modal = ui.modal;

  useEffect(() => {
    if (!modal) return;
    if (modal.kind === 'createPlaylist') {
      setPlaylistName('');
      setPlaylistTab(modal.initialTab || 'create');
    }
    if (modal.kind === 'addRepo') {
      setRepoName('');
      setRepoUrl('');
    }
    if (modal.kind === 'importSource') {
      setSrcMode(modal.initialMode);
      setSrcUrl('');
      setSrcName('');
      setSrcError('');
    }
    if (modal.kind === 'pluginDetail') {
      setClearPluginData(false);
    }
    if (modal.kind === 'sourceDetail') {
      setDetailTesting(false);
      setDigestCopied(false);
    }
    if (modal.kind === 'saveEqPreset') setEqPresetName('');
  }, [modal]);

  if (!modal) return null;

  const renderBody = () => {
    switch (modal.kind) {
      case 'editPlaylist':
        return <PlaylistEditDialog key={modal.playlist.id} modal={modal} />;
      case 'batchPlaylist':
        return <BatchPlaylistDialog keys={modal.keys} />;
      case 'batchDownload':
        return <BatchDownloadDialog keys={modal.keys} />;
      case 'confirmLibraryAction':
        return <ConfirmLibraryDialog modal={modal} />;
      case 'trackInfo':
        return <TrackInfoDialog track={modal.track} />;
      case 'createPlaylist': {
        const submitCreate = async () => {
          if (playlistCreateBusy || !playlistName.trim()) return;
          setPlaylistCreateBusy(true);
          try {
            const res = await client.library.createPlaylist({ name: playlistName, initialTrackKey: modal.initialTrack?.key });
            if (res.ok) {
              ui.closeModal();
              ui.showToast(modal.initialTrack
                ? `已创建「${res.data.name}」并添加《${modal.initialTrack.title}》`
                : `已创建空歌单「${res.data.name}」`);
              nav.openPlaylist(res.data.id);
            } else {
              ui.showToast(res.error.message);
            }
          } finally {
            setPlaylistCreateBusy(false);
          }
        };
        const submitImport = async () => {
          setPlaylistImportBusy(true);
          try {
            const result = await client.library.importPlaylist();
            if (result.ok) {
              const { playlist, unmatched } = result.data;
              ui.closeModal();
              ui.showToast(`已导入 ${playlist.trackCount} 首曲目${unmatched ? `，${unmatched} 首未匹配` : ''}`);
              nav.openPlaylist(playlist.id);
            } else if (result.error.code !== 'CANCELLED') {
              ui.showToast(result.error.message);
            }
          } finally {
            setPlaylistImportBusy(false);
          }
        };
        return (
          <>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <h3 style={{ margin: 0, fontSize: 16 }}>
                {playlistTab === 'create' ? '新建自建歌单' : '导入外部歌单'}
              </h3>
              <button type="button" className="ic-btn" disabled={playlistImportBusy || playlistCreateBusy} onClick={ui.closeModal} aria-label="关闭弹窗">
                <CloseIcon size={14} />
              </button>
            </div>
            {!modal.initialTrack && <div className="seg-control" style={{ margin: '12px 0' }}>
              <button
                type="button"
                className={`seg-tab ${playlistTab === 'create' ? 'active' : ''}`}
                disabled={playlistImportBusy || playlistCreateBusy}
                onClick={() => setPlaylistTab('create')}
              >
                新建歌单
              </button>
              <button
                type="button"
                className={`seg-tab ${playlistTab === 'import' ? 'active' : ''}`}
                disabled={playlistImportBusy || playlistCreateBusy}
                onClick={() => setPlaylistTab('import')}
              >
                导入歌单
              </button>
            </div>}

            {playlistTab === 'create' ? (
              <>
                <p style={{ margin: '0 0 12px', fontSize: 12.5, color: 'var(--text-3)' }}>
                  {modal.initialTrack
                    ? `创建后将自动添加：《${modal.initialTrack.title}》`
                    : '新建歌单默认 0 首曲目，支持同时收藏本地音频与跨曲库线上歌曲。'}
                </p>
                <input
                  autoFocus
                  className="input"
                  placeholder="输入歌单名称（如：深夜无损精选）"
                  value={playlistName}
                  maxLength={120}
                  disabled={playlistCreateBusy}
                  onChange={(e) => setPlaylistName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void submitCreate();
                  }}
                />
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 16 }}>
                  <button type="button" className="btn" disabled={playlistCreateBusy} onClick={ui.closeModal}>
                    取消
                  </button>
                  <button type="button" className="btn primary" disabled={playlistCreateBusy || !playlistName.trim()} onClick={() => void submitCreate()}>
                    {playlistCreateBusy ? '创建中…' : '创建歌单'}
                  </button>
                </div>
              </>
            ) : (
              <ExternalPlaylistImportPanel
                onBusyChange={setPlaylistImportBusy}
                onImportLocalFile={submitImport}
                localFileBusy={playlistImportBusy}
              />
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
                  const result = await client.queue.clearUpcoming();
                  if (result.ok) ui.closeModal();
                  ui.showToast(result.ok ? '已清空待播清单' : result.error.message);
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
          const res = await client.library.importLocalFolder();
          if (res.ok) {
            ui.showToast('已扫描所选目录');
          } else if (res.error.code !== 'CANCELLED') {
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
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 16 }}>
              <button type="button" className="btn" onClick={ui.closeModal}>
                取消
              </button>
              <button type="button" className="btn primary" onClick={() => void submit()}>
                选择目录
              </button>
            </div>
          </>
        );
      }

      case 'relocateLocalFile': {
        const submit = async () => {
          const res = await client.library.relocateLocalFile({
            fileId: modal.fileId,
          });
          if (res.ok) {
            ui.closeModal();
            ui.showToast(`已重新定位「${modal.trackTitle}」，原收藏与歌单引用已保留`);
          } else if (res.error.code !== 'CANCELLED') {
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
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 16 }}>
              <button type="button" className="btn" onClick={ui.closeModal}>
                取消
              </button>
              <button type="button" className="btn primary" onClick={() => void submit()}>
                选择音频文件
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
              if (modal.activateSourceAfter) {
                const activated = await client.sources.activate({ sourceId: modal.activateSourceAfter });
                if (!activated.ok) {
                  ui.closeModal();
                  ui.showToast(activated.error.message);
                  return;
                }
              }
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
                    发布者：{pre.plugin.publisherName} · 来源：本地插件包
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
                    className="btn"
                    onClick={async () => {
                      const res = await client.plugins.confirmLocalInstall({
                        operationId: pre.operationId,
                      });
                      if (res.ok) {
                        ui.closeModal();
                        nav.openSettingsTab('plugins', 'installed');
                        ui.showToast(`已安装「${pre.plugin!.name}」（未启用）`);
                      } else {
                        ui.showToast(res.error.message);
                      }
                    }}
                  >
                    仅安装
                  </button>
                  <button
                    type="button"
                    className="btn primary"
                    onClick={async () => {
                      const res = await client.plugins.confirmLocalInstall({
                        operationId: pre.operationId,
                      });
                      if (!res.ok) {
                        ui.showToast(res.error.message);
                        return;
                      }
                      const enableRes = await client.plugins.setEnabled({
                        pluginId: pre.plugin!.id,
                        enabled: true,
                        grantedPermissionKeys: pre.plugin!.permissions.map((g) => g.key),
                      });
                      ui.closeModal();
                      nav.openSettingsTab('plugins', 'installed');
                      if (enableRes.ok) {
                        ui.showToast(`已安装并启用「${pre.plugin!.name}」`);
                      } else {
                        ui.showToast(`已安装「${pre.plugin!.name}」，但启用失败：${enableRes.error.message}`);
                      }
                    }}
                  >
                    安装并启用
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
                      const inst = await client.plugins.installFromStore({ pluginId: p.id });
                      if (!inst.ok) {
                        ui.showToast(inst.error.message);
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
                    }}
                  >
                    安装并启用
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
              : await client.sources.importFromFile();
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
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <span style={{ fontSize: 12.5, color: 'var(--text-2)' }}>
                  选择洛雪自定义音源的 .js 文件，也可以把文件拖进主窗口。
                </span>
              </div>
            )}
            {srcError && <p className="src-import-error" role="alert">{srcError}</p>}

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 16 }}>
              <button type="button" className="btn" disabled={srcBusy} onClick={ui.closeModal}>
                取消
              </button>
              <button type="submit" className="btn primary" disabled={srcBusy}>
                {srcBusy ? '导入中…' : srcMode === 'file' ? '选择本地 .js 文件' : '导入音源'}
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
                    ui.showToast(`已授权并启用「${src.name}」`);
                  } else {
                    ui.showToast(`已确认「${src.name}」网络域授权`);
                  }
                  ui.closeModal();
                }}
              >
                {modal.activateAfter ? '确认域并启用音源' : '确认域授权'}
              </button>
            </div>
          </>
        );
      }

      case 'sourceDetail': {
        const src = sourcesSnap.sources.find((s) => s.id === modal.sourceId);
        if (!src) return null;
        const priority = sourcesSnap.activeSourceIds.indexOf(src.id) + 1;
        const versionText = formatSourceVersion(src.version);
        const handshake = formatHandshakeStatus(src.handshakeStatus);
        const pingTone = src.lastTest ? getDetailLatencyTone(src.lastTest) : undefined;
        const handleCopyDigest = async () => {
          try {
            await navigator.clipboard.writeText(src.scriptDigest);
            setDigestCopied(true);
            ui.showToast('已复制脚本摘要');
            window.setTimeout(() => setDigestCopied(false), 1800);
          } catch {
            ui.showToast('复制失败，请手动选择复制');
          }
        };
        const handleTestDetailSource = async () => {
          if (detailTesting) return;
          setDetailTesting(true);
          try {
            const res = await client.sources.testSource({ sourceId: src.id });
            if (res.ok && res.data.lastTest) {
              ui.showToast(`${src.short || src.name}：${res.data.lastTest.message}`);
            } else if (!res.ok) {
              ui.showToast(res.error.message);
            }
          } finally {
            setDetailTesting(false);
          }
        };
        return (
          <>
            <div className="src-detail-head">
              <div className="src-detail-title-wrap">
                <span className={`src-eng-badge ${src.protocol === 'lx' ? 'lx' : 'ceru'}`} aria-hidden="true">
                  {src.protocol === 'lx' ? 'LX' : '澜音'}
                </span>
                <div className="src-detail-title-col">
                  <h3 className="src-detail-title">{src.name}</h3>
                  <div className="src-detail-badges">
                    <span className={`src-detail-pill ${priority ? 'active' : 'muted'}`}>
                      {priority ? `已启用 · 优先级 ${priority}` : '未启用'}
                    </span>
                    <span className="mini-tag">
                      {src.protocol.toUpperCase()}
                      {versionText ? ` · ${versionText}` : ''}
                    </span>
                    <span className={`src-detail-pill ${handshake.tone}`}>
                      <span className="src-live-dot" />
                      {handshake.label}
                    </span>
                  </div>
                </div>
              </div>
              <button type="button" className="ic-btn" onClick={ui.closeModal} aria-label="关闭弹窗">
                <CloseIcon size={14} />
              </button>
            </div>

            {src.description && (
              <p className="src-detail-desc">{src.description}</p>
            )}

            <div className="src-detail-card">
              <div className="src-detail-row">
                <span className="src-detail-label">支持音质</span>
                <div className="src-chip-row">
                  {src.qualities.map((q) => (
                    <span key={q} className={`src-q-tag ${q === 'flac24bit' ? 'hi' : ''}`}>
                      {formatSourceQuality(q)}
                    </span>
                  ))}
                </div>
              </div>

              <div className="src-detail-row">
                <span className="src-detail-label">支持平台</span>
                <div className="src-chip-row">
                  {src.platforms.map((pl) => (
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

              <div className="src-detail-meta-grid">
                <div className="src-detail-meta-item">
                  <span className="src-detail-label">来源方式</span>
                  <span className="src-detail-val">{formatOriginType(src.originType)}</span>
                </div>
                {src.author && (
                  <div className="src-detail-meta-item">
                    <span className="src-detail-label">作者</span>
                    <span className="src-detail-val">{src.author}</span>
                  </div>
                )}
              </div>

              {src.sourceUrl && (
                <div className="src-detail-row">
                  <span className="src-detail-label">脚本链接</span>
                  <div className="src-detail-code mono">{src.sourceUrl}</div>
                </div>
              )}

              {(src.approvedOrigins.length > 0 || src.pendingOrigins.length > 0) && (
                <div className="src-detail-row">
                  <span className="src-detail-label">授权域名</span>
                  <div className="src-chip-row">
                    {src.approvedOrigins.map((origin) => (
                      <span key={`ok-${origin}`} className="src-detail-origin mono">
                        {origin}
                      </span>
                    ))}
                    {src.pendingOrigins.map((origin) => (
                      <span key={`pending-${origin}`} className="src-detail-origin pending mono">
                        待确认 · {origin}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              <div className="src-detail-row">
                <div className="src-detail-row-top">
                  <span className="src-detail-label">脚本摘要 (SHA-256)</span>
                  <button
                    type="button"
                    className="src-detail-copy-btn"
                    onClick={() => void handleCopyDigest()}
                  >
                    {digestCopied ? (
                      <>
                        <CheckIcon size={11} />
                        <span>已复制</span>
                      </>
                    ) : (
                      <span>复制</span>
                    )}
                  </button>
                </div>
                <div className="src-detail-code mono">{src.scriptDigest}</div>
              </div>

              {src.lastTest && pingTone && (
                <div className="src-detail-probe">
                  <div className="src-detail-probe-top">
                    <span className="src-detail-label">最近测试</span>
                    <span className={`src-ping ${pingTone} mono`}>
                      {src.lastTest.status === 'failed' ? '异常' : `${src.lastTest.latencyMs}ms`}
                    </span>
                  </div>
                  <div className={`src-detail-probe-msg ${pingTone === 'error' ? 'error' : ''}`}>
                    {src.lastTest.message}
                  </div>
                  {src.lastTest.testedAt && (
                    <div className="src-detail-probe-time mono">
                      {formatLocalTime(src.lastTest.testedAt)}
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="src-detail-foot">
              <div className="src-detail-foot-l">
                {src.supportedInV1 && (
                  <button
                    type="button"
                    className="btn"
                    disabled={detailTesting}
                    onClick={() => void handleTestDetailSource()}
                  >
                    <PingIcon size={13} />
                    <span>{detailTesting ? '测试中…' : '测试音源'}</span>
                  </button>
                )}
              </div>
              <div className="src-detail-foot-r">
                {src.pendingOrigins.length > 0 && (
                  <button
                    type="button"
                    className="btn primary"
                    onClick={() => ui.openModal(sourcePermissionModal(src))}
                  >
                    {src.originType === 'plugin' ? '确认插件权限' : '确认待授权域'}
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

      case 'saveEqPreset': {
        const submit = async () => {
          const clean = eqPresetName.trim();
          if (!clean || clean.length > 64) { ui.showToast('请输入 1 至 64 字的预设名称。'); return; }
          const result = await client.settings.patch({ customEqPresets: { ...settings.customEqPresets, [clean]: [...settings.proEqVals] }, proEqPreset: clean });
          if (result.ok) ui.closeModal();
          else ui.showToast(result.error.message);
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

      case 'aiAssistant':
        return <AiAssistant />;

      case 'login':
        return <CloudAccountDialog />;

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
        className={`modal-card lg-surface${modal.kind === 'sourceDetail' ? ' modal-card--source-detail' : ''}${modal.kind === 'aiAssistant' ? ' modal-card--ai' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={['editPlaylist', 'batchPlaylist', 'batchDownload', 'confirmLibraryAction', 'trackInfo'].includes(modal.kind)
          ? 'library-dialog-title' : undefined}
        onClick={(e) => e.stopPropagation()}
      >
        {renderBody()}
      </div>
    </div>
  );
};
