import { useState, type FormEvent } from 'react';
import { NO_ARTWORK } from '../../shared/playlistArtwork';
import { QUALITY_CHOICES } from '../../shared/storageSettings';
import type { PlaylistCoverDraft, Quality, Result, TrackKey, TrackSummary } from '../../shared';
import { useDesktopClient, useDesktopSettings, useLibrarySnapshot } from '../client';
import { useNavigation } from '../state/NavigationContext';
import { useUI, type ModalState } from '../state/UIContext';

export function requireResult<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(result.error.message);
  return result.data;
}

function useLibrarySubmit() {
  const { closeModal, showToast } = useUI();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submit = async (action: () => Promise<string>) => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const message = await action();
      closeModal();
      showToast(message);
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : '操作失败，请重试。');
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, submit, setBusy, setError, closeModal };
}

function DialogActions({ busy, disabled, close, label, danger = false }: {
  busy: boolean; disabled?: boolean; close: () => void; label: string; danger?: boolean;
}) {
  return <div className="library-dialog-actions">
    <button className="btn" type="button" onClick={close} disabled={busy}>取消</button>
    <button className={danger ? 'danger-btn' : 'btn primary'} type="submit" disabled={busy || disabled}>{busy ? '处理中…' : label}</button>
  </div>;
}

export function PlaylistEditDialog({ modal }: { modal: Extract<ModalState, { kind: 'editPlaylist' }> }) {
  const client = useDesktopClient();
  const { playlist } = modal;
  const [name, setName] = useState(playlist.name);
  const [description, setDescription] = useState(playlist.description);
  const [cover, setCover] = useState<PlaylistCoverDraft | null>();
  const { busy, error, submit, setBusy, setError, closeModal } = useLibrarySubmit();
  const chooseCover = async () => {
    setBusy(true);
    setError('');
    try {
      const result = await client.library.pickPlaylistCover({ playlistId: playlist.id });
      if (result.ok) setCover(result.data);
      else if (result.error.code !== 'CANCELLED') setError(result.error.message);
    } finally { setBusy(false); }
  };
  const save = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void submit(async () => {
      const next = requireResult(await client.library.updatePlaylist({ playlistId: playlist.id, patch: {
        name, description, ...(cover !== undefined && { coverToken: cover?.token ?? null }),
      } }));
      return `已保存「${next.name}」`;
    });
  };
  const artwork = cover === undefined ? playlist.artwork : cover?.artwork ?? modal.automaticArtwork ?? NO_ARTWORK;
  return <form className="library-dialog" onSubmit={save}>
    <h3 id="library-dialog-title">编辑歌单信息</h3>
    <label>歌单名称<input autoFocus className="input" value={name} maxLength={120} required onChange={(e) => setName(e.target.value)} /></label>
    <label>歌单简介<textarea className="input" rows={4} value={description} maxLength={2048} onChange={(e) => setDescription(e.target.value)} /></label>
    <div className="library-edit-cover">
      <img src={artwork.url} alt="歌单封面预览" />
      <div>
        <button type="button" className="btn" onClick={() => void chooseCover()} disabled={busy}>更换封面</button>
        {(playlist.customArtwork || (!playlist.artworkTrackId && playlist.artwork.kind !== 'asset') || cover) &&
          <button type="button" className="btn" onClick={() => setCover(null)} disabled={busy || cover === null}>恢复默认</button>}
        <p>JPG、PNG 或 WebP，最大 8 MB</p>
      </div>
    </div>
    {error && <p className="library-dialog-error" role="alert">{error}</p>}
    <DialogActions busy={busy} disabled={!name.trim()} close={closeModal} label="保存" />
  </form>;
}

export function BatchPlaylistDialog({ keys }: { keys: TrackKey[] }) {
  const client = useDesktopClient();
  const lists = useLibrarySnapshot().playlists.filter((playlist) => playlist.custom || playlist.systemFavorites);
  const [target, setTarget] = useState(lists[0]?.id ?? 'new');
  const [name, setName] = useState('');
  const { busy, error, submit, closeModal } = useLibrarySubmit();
  return <form className="library-dialog" onSubmit={(event) => {
    event.preventDefault();
    void submit(async () => {
      if (target === 'new') {
        const playlist = requireResult(await client.library.createPlaylist({ name, keys }));
        return `已创建「${playlist.name}」并添加 ${playlist.trackCount} 首`;
      }
      const { changed, skipped } = requireResult(await client.library.addTracksToPlaylist({ playlistId: target, keys }));
      return `已添加 ${changed} 首，跳过 ${skipped} 首已存在曲目`;
    });
  }}>
    <h3 id="library-dialog-title">添加 {keys.length} 首到歌单</h3>
    <label>目标歌单<select autoFocus className="input" value={target} onChange={(event) => setTarget(event.target.value)}>
      {lists.map((playlist) => <option key={playlist.id} value={playlist.id}>{playlist.name}</option>)}
      <option value="new">新建歌单并加入</option>
    </select></label>
    {target === 'new' && <label>歌单名称<input className="input" value={name} maxLength={120} required onChange={(e) => setName(e.target.value)} /></label>}
    {error && <p className="library-dialog-error" role="alert">{error}</p>}
    <DialogActions busy={busy} disabled={target === 'new' && !name.trim()} close={closeModal} label="添加" />
  </form>;
}

export function BatchDownloadDialog({ keys }: { keys: TrackKey[] }) {
  const client = useDesktopClient();
  const { prefQuality } = useDesktopSettings();
  const nav = useNavigation();
  const [quality, setQuality] = useState<Quality>(prefQuality);
  const [chooseSource, setChooseSource] = useState(false);
  const localCount = keys.filter((key) => key.kind === 'local').length;
  const { busy, error, submit, closeModal } = useLibrarySubmit();
  return <form className="library-dialog" onSubmit={(event) => {
    event.preventDefault();
    void submit(async () => {
      const result = await client.storage.download({ keys, quality });
      setChooseSource(!result.ok && result.error.action === 'chooseSource');
      const { added, skipped, warning } = requireResult(result);
      return `已加入 ${added} 首，跳过 ${skipped} 首。${warning?.message ?? ''}`;
    });
  }}>
    <h3 id="library-dialog-title">批量下载</h3>
    {localCount > 0 && <p>将跳过 {localCount} 首本地文件。</p>}
    <label>下载音质<select autoFocus className="input" value={quality} onChange={(e) => setQuality(e.target.value as Quality)}>
      {QUALITY_CHOICES.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
    </select></label>
    {error && <p className="library-dialog-error" role="alert">{error}</p>}
    {chooseSource && <button className="btn" type="button" onClick={() => { closeModal(); nav.openSettingsTab('sources'); }}>打开音源设置</button>}
    <DialogActions busy={busy} disabled={localCount === keys.length} close={closeModal} label="加入下载队列" />
  </form>;
}

export function ConfirmLibraryDialog({ modal }: { modal: Extract<ModalState, { kind: 'confirmLibraryAction' }> }) {
  const { busy, error, submit, closeModal } = useLibrarySubmit();
  return <form className="library-dialog" onSubmit={(event) => {
    event.preventDefault();
    void submit(async () => {
      const message = await modal.confirm();
      modal.onSuccess?.();
      return message;
    });
  }}>
    <h3 id="library-dialog-title">{modal.title}</h3>
    <p>{modal.description}</p>
    {error && <p className="library-dialog-error" role="alert">{error}</p>}
    <DialogActions busy={busy} close={closeModal} label={modal.label} danger />
  </form>;
}

export function TrackInfoDialog({ track }: { track: TrackSummary }) {
  const { closeModal } = useUI();
  const info = track.audioSpecs;
  const fields = [
    ['格式', info?.format], ['容器', info?.container], ['编码', info?.codec],
    ['采样率', info?.sampleRate && `${info.sampleRate / 1000} kHz`],
    ['位深', info?.bitsPerSample && `${info.bitsPerSample} bit`],
    ['码率', info?.bitrate && `${Math.round(info.bitrate / 1000)} kbps`],
    ['声道', info?.channels], ['大小', track.sizeLabel], ['相对路径', track.localDisplayPath],
  ].filter(([, value]) => value !== undefined);
  return <div className="library-dialog">
    <h3 id="library-dialog-title">歌曲信息</h3>
    <strong>{track.title}</strong>
    {!info && <p>重新扫描所属目录可补齐音频规格。</p>}
    <dl className="track-spec-details">{fields.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
    <div className="library-dialog-actions"><button autoFocus type="button" className="btn" onClick={closeModal}>关闭</button></div>
  </div>;
}
