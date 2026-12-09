import React, { useMemo, useState } from 'react';
import type { PlaylistDetail } from '../../shared';
import { useDesktopClient, usePluginsSnapshot } from '../client';
import { useNavigation } from '../state/NavigationContext';
import { useUI } from '../state/UIContext';
import { CatalogSourceLogo, getCatalogSourceVisual } from './CatalogSourceBadge';
import { formatDurationMs } from './Icons';

export interface ExternalPlaylistImportPanelProps {
  onBusyChange?: (busy: boolean) => void;
  onImportLocalFile: () => Promise<void>;
  localFileBusy: boolean;
}

export const ExternalPlaylistImportPanel: React.FC<ExternalPlaylistImportPanelProps> = ({
  onBusyChange,
  onImportLocalFile,
  localFileBusy,
}) => {
  const client = useDesktopClient();
  const pluginsSnap = usePluginsSnapshot();
  const nav = useNavigation();
  const ui = useUI();

  const activeCatalogs = useMemo(
    () =>
      pluginsSnap.plugins.filter(
        (p) => p.kind === 'catalog' && p.installed && p.desiredEnabled && p.state === 'ready'
      ),
    [pluginsSnap.plugins]
  );

  const [selectedPluginId, setSelectedPluginId] = useState<string>('auto');
  const [inputText, setInputText] = useState('');
  const [resolving, setResolving] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [preview, setPreview] = useState<PlaylistDetail | null>(null);
  const [customTitle, setCustomTitle] = useState('');

  const busy = resolving || saving || localFileBusy;

  const setBusy = (next: boolean) => {
    onBusyChange?.(next);
  };

  const handleResolve = async () => {
    const trimmed = inputText.trim();
    if (!trimmed) {
      setErrorMsg('请先粘贴歌单分享链接或输入歌单 ID');
      return;
    }
    setErrorMsg(null);
    setResolving(true);
    setBusy(true);
    try {
      const res = await client.catalog.resolveExternalPlaylist({
        input: trimmed,
        pluginId: selectedPluginId === 'auto' ? undefined : selectedPluginId,
      });
      if (!res.ok) {
        setErrorMsg(res.error.message);
        if (res.error.action === 'openPlugins') {
          ui.showToast('请先在插件中心启用对应平台的曲库插件');
        }
        return;
      }
      setPreview(res.data);
      setCustomTitle(res.data.playlist.name || '导入的外部歌单');
    } finally {
      setResolving(false);
      setBusy(false);
    }
  };

  const handleConfirmImport = async () => {
    if (!preview || saving) return;
    const finalName = customTitle.trim() || preview.playlist.name || '导入的外部歌单';
    setSaving(true);
    setBusy(true);
    try {
      const created = await client.library.createPlaylist({ name: finalName });
      if (!created.ok) {
        setErrorMsg(created.error.message);
        return;
      }
      const keys = preview.tracks.map((t) => t.key);
      if (keys.length > 0) {
        const added = await client.library.addTracksToPlaylist({
          playlistId: created.data.id,
          keys,
        });
        if (!added.ok) {
          ui.showToast(`歌单已创建，但部分曲目写入失败：${added.error.message}`);
        }
      }
      ui.closeModal();
      ui.showToast(`已导入歌单「${finalName}」（${keys.length} 首歌曲）`);
      nav.openPlaylist(created.data.id);
    } finally {
      setSaving(false);
      setBusy(false);
    }
  };

  if (preview) {
    const cover = preview.playlist.artwork.url || preview.tracks[0]?.artwork.url || '/assets/desktop/cover-1.jpg';
    const sampleTracks = preview.tracks.slice(0, 5);
    const remainCount = Math.max(0, preview.tracks.length - sampleTracks.length);

    return (
      <div className="ext-import-panel">
        <div className="ext-import-preview-card">
          <img className="ext-import-preview-cover" src={cover} alt="" />
          <div className="ext-import-preview-meta">
            <label className="ext-import-field-label" htmlFor="ext-pl-name">
              保存为本地歌单名称
            </label>
            <input
              id="ext-pl-name"
              className="input ext-import-name-input"
              value={customTitle}
              maxLength={120}
              disabled={saving}
              onChange={(e) => setCustomTitle(e.target.value)}
            />
            <div className="ext-import-preview-sub">
              <span>共 {preview.tracks.length} 首曲目</span>
              {preview.playlist.curator && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="ellipsis">{preview.playlist.curator}</span>
                </>
              )}
            </div>
          </div>
        </div>

        <div className="ext-import-track-list" aria-label="曲目预览">
          {sampleTracks.map((track, idx) => (
            <div key={track.id} className="ext-import-track-row">
              <span className="ext-import-track-idx mono">{idx + 1}</span>
              <span className="ext-import-track-title ellipsis">{track.title}</span>
              <span className="ext-import-track-artist ellipsis">{track.artistText}</span>
              <span className="ext-import-track-dur mono">{formatDurationMs(track.durationMs)}</span>
            </div>
          ))}
          {remainCount > 0 && (
            <div className="ext-import-track-more">以及其余 {remainCount} 首歌曲…</div>
          )}
        </div>

        {errorMsg && (
          <div className="ext-import-error" role="alert">
            {errorMsg}
          </div>
        )}

        <div className="ext-import-footer">
          <button
            type="button"
            className="btn"
            disabled={saving}
            onClick={() => {
              setPreview(null);
              setErrorMsg(null);
            }}
          >
            重新输入
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={saving}
            onClick={() => void handleConfirmImport()}
          >
            {saving ? '导入保存中…' : `确认导入 (${preview.tracks.length} 首)`}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="ext-import-panel">
      <p className="ext-import-desc">
        粘贴网易云、QQ、酷狗、酷我、咪咕或汽水音乐的公开歌单分享链接 / 歌单 ID，将通过已安装的曲库插件自动解析并导入。
      </p>

      <div className="ext-import-sources" role="radiogroup" aria-label="选择解析曲库">
        <button
          type="button"
          role="radio"
          aria-checked={selectedPluginId === 'auto'}
          className={`ext-import-src-pill ${selectedPluginId === 'auto' ? 'active' : ''}`}
          disabled={busy}
          onClick={() => setSelectedPluginId('auto')}
        >
          自动识别
        </button>
        {activeCatalogs.map((plugin) => {
          const visual = getCatalogSourceVisual(plugin);
          const isSelected = selectedPluginId === plugin.id;
          return (
            <button
              key={plugin.id}
              type="button"
              role="radio"
              aria-checked={isSelected}
              className={`ext-import-src-pill ${isSelected ? 'active' : ''}`}
              disabled={busy}
              onClick={() => setSelectedPluginId(plugin.id)}
            >
              <CatalogSourceLogo visual={visual} size={15} />
              <span>{visual.label}</span>
            </button>
          );
        })}
      </div>

      <textarea
        autoFocus
        rows={3}
        className="input ext-import-textarea"
        placeholder="粘贴歌单分享文案、完整链接或歌单 ID（支持酷狗码:xxxx）…"
        value={inputText}
        disabled={busy}
        onChange={(e) => {
          setInputText(e.target.value);
          if (errorMsg) setErrorMsg(null);
        }}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
            e.preventDefault();
            void handleResolve();
          }
        }}
      />

      {errorMsg && (
        <div className="ext-import-error" role="alert">
          {errorMsg}
        </div>
      )}

      <div className="ext-import-footer split">
        <button
          type="button"
          className="ext-import-local-link"
          disabled={busy}
          onClick={() => void onImportLocalFile()}
        >
          {localFileBusy ? '正在导入文件…' : '导入本地 JSON / M3U 文件'}
        </button>

        <div style={{ display: 'flex', gap: 8 }}>
          <button type="button" className="btn" disabled={busy} onClick={ui.closeModal}>
            取消
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={busy || !inputText.trim()}
            onClick={() => void handleResolve()}
          >
            {resolving ? '解析歌单中…' : '解析预览'}
          </button>
        </div>
      </div>
    </div>
  );
};
