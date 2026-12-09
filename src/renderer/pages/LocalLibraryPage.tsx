import React, { useState } from 'react';
import { GIB, QUALITY_CHOICES } from '../../shared/storageSettings';
import { useDesktopClient, useDesktopSettings, useLibrarySnapshot } from '../client';
import { useStorage } from '../client/useStorage';
import { useUI } from '../state/UIContext';
import { useNavigation } from '../state/NavigationContext';
import { useTrackActions } from '../state/useTrackActions';
import { TrackList } from '../components/TrackList';
import { requireResult } from '../components/LibraryDialogs';
import { FolderPlusIcon, PlayIcon } from '../components/Icons';

export const LocalLibraryPage: React.FC = () => {
  const client = useDesktopClient();
  const library = useLibrarySnapshot();
  const ui = useUI();
  const storage = useStorage();
  const settings = useDesktopSettings();
  const { localTab: tab, setLocalTab: setTab } = useNavigation();
  const { reportError, revealLabel } = useTrackActions();
  const [startingScan, setStartingScan] = useState(false);

  const localTracks = library.local.tracks;
  const missingTracks = localTracks.filter((t) => t.localFileMissing);
  const playableTracks = localTracks.filter((t) => !t.localFileMissing);
  const scanJob = library.local.scanJob;
  const scanning = startingScan || Boolean(scanJob?.active);

  const cachedTracks = storage.cached;
  const downloadedTracks = [...new Map(storage.downloads.filter((task) => task.status === 'completed').map((task) => [task.track.id, task.track])).values()];
  const activeTasksCount = storage.downloads.filter((task) => task.status === 'queued' || task.status === 'downloading').length;
  const statusLabels = { queued: '等待下载', downloading: '下载中', completed: '已完成', cancelled: '已取消', failed: '失败' };
  const bytes = (value: number) => value < 1024 ? `${value} B` : value < 1024 ** 2 ? `${(value / 1024).toFixed(1)} KiB` : `${(value / 1024 ** 2).toFixed(2)} MiB`;


  const handleImportLocalFolder = async () => {
    if (client.isElectron) {
      const res = await client.library.importLocalFolder();
      if (res.ok) {
        ui.showToast('已完成本地音乐目录导入');
      } else if (res.error.code !== 'CANCELLED') {
        ui.showToast(res.error.message);
      }
      return;
    }
    ui.openModal({ kind: 'importLocalFolder' });
  };

  const handlePlayAllLocal = async () => {
    if (playableTracks.length === 0) {
      ui.showToast('当前没有可直接播放的本地音频文件');
      return;
    }
    const res = await client.player.playTrackList({
      keys: playableTracks.map((t) => t.key),
      startIndex: 0,
    });
    if (!res.ok) ui.showToast(res.error.message);
  };
  const scan = async (rootId?: string) => {
    setStartingScan(true);
    try {
      const result = await client.library.rescanRoot(rootId ? { rootId } : undefined);
      ui.showToast(result.ok ? '目录扫描已完成' : result.error.code === 'CANCELLED' ? '已取消扫描' : result.error.message);
    } finally { setStartingScan(false); }
  };

  return (
    <>
      <div className="page-header">
        <h1 className="h1">本地资料库</h1>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <div className="seg-control" role="tablist" aria-label="本地与下载分类">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'all'}
              className={`seg-tab ${tab === 'all' ? 'active' : ''}`}
              onClick={() => setTab('all')}
            >
              全部本地 ({localTracks.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'downloaded'}
              className={`seg-tab ${tab === 'downloaded' ? 'active' : ''}`}
              onClick={() => setTab('downloaded')}
            >
              已下载 ({downloadedTracks.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'cached'}
              className={`seg-tab ${tab === 'cached' ? 'active' : ''}`}
              onClick={() => setTab('cached')}
            >
              缓存 ({cachedTracks.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'tasks'}
              className={`seg-tab ${tab === 'tasks' ? 'active' : ''}`}
              onClick={() => setTab('tasks')}
            >
              下载任务 ({activeTasksCount})
            </button>
            {missingTracks.length > 0 && (
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'missing'}
                className={`seg-tab ${tab === 'missing' ? 'active' : ''}`}
                onClick={() => setTab('missing')}
              >
                缺失文件 ({missingTracks.length})
              </button>
            )}
          </div>
          <button
            type="button"
            className="btn"
            disabled={playableTracks.length === 0}
            onClick={() => void handlePlayAllLocal()}
          >
            <PlayIcon size={12} />
            <span>播放本地</span>
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={scanning}
            onClick={() => void handleImportLocalFolder()}
          >
            <FolderPlusIcon size={14} />
            <span>导入本地目录</span>
          </button>
        </div>
      </div>

      {(tab === 'all' || tab === 'missing') && (
        <div className="local-roots-bar">
          <div className="local-root-chips">
            <span style={{ fontSize: 12, color: 'var(--text-3)' }}>已授权本地目录：</span>
            {library.local.roots.length > 0 && <button type="button" className="btn" disabled={scanning}
              onClick={() => void scan()}>全部重新扫描</button>}
            {library.local.roots.map((root) => (
              <div key={root.rootId} className="local-root-chip">
                <span>{root.displayName} · {root.trackCount} 首</span>
                <button type="button" className="btn" disabled={scanning} aria-label={`重新扫描：${root.displayName}`}
                  onClick={() => void scan(root.rootId)}>重新扫描</button>
                <button type="button" className="btn" disabled={scanning} aria-label={`移除目录：${root.displayName}`}
                  onClick={() => ui.openModal({
                    kind: 'confirmLibraryAction', title: `移除「${root.displayName}」？`, label: '确认移除',
                    description: '将从资料库、收藏和歌单移除该目录的曲目记录。磁盘上的原始音频文件会保留。',
                    confirm: async () => {
                      requireResult(await client.library.removeRoot({ rootId: root.rootId }));
                      return '已移除本地目录';
                    },
                  })}>移除目录</button>
              </div>
            ))}
          </div>
          <span style={{ fontSize: 12, color: 'var(--text-3)' }}>
            离线可直接播放 MP3 / AAC / FLAC，不依赖在线音源
          </span>
        </div>
      )}

      {scanJob?.active && (
        <div className="route-row" role="status" aria-live="polite">
          <span style={{ fontSize: 13 }}>
            正在扫描目录「{scanJob.rootName}」，已检查 {scanJob.scanned} 个音频文件…
          </span>
          <button
            type="button"
            className="danger-btn"
            onClick={() => void client.library.cancelLocalScan()}
          >
            取消扫描
          </button>
        </div>
      )}

      {tab === 'cached' && (
        <>
          <div className="route-row" style={{ marginBottom: 14 }}>
            <span style={{ fontSize: 13, color: 'var(--text-2)' }}>
              已缓存 <strong className="mono">{(storage.cacheBytes / GIB).toFixed(2)} GB</strong> /{' '}
              <span className="mono">{settings.cacheMaxGb} GB</span> · {cachedTracks.length} 首
            </span>
            <button
              type="button"
              className="danger-btn"
              disabled={storage.cacheBytes === 0}
              onClick={() => ui.openModal({
                kind: 'confirmLibraryAction', title: '清除全部音频缓存？', label: '确认清除',
                description: '已缓存的音频文件会从磁盘移除，重新播放时可再次缓存。',
                confirm: async () => { requireResult(await client.storage.clearCache()); return '已清除音频缓存'; },
              })}
            >
              清除缓存
            </button>
          </div>
          <TrackList
            key="cached"
            tracks={cachedTracks}
            localView="cached"
            emptyText="暂无缓存曲目，播放流媒体歌曲后将自动缓存至本地"
          />
        </>
      )}

      {tab === 'downloaded' && (
        <TrackList
          key="downloaded"
          tracks={downloadedTracks}
          localView="downloaded"
          emptyText="暂无已下载曲目，可在任意歌曲右键菜单或歌单页点击「下载音频」"
        />
      )}

      {tab === 'tasks' && (
        <div>
          {storage.downloads.length === 0 ? (
            <div className="plug-empty">
              <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-1)' }}>
                暂无下载任务
              </div>
              <div>
                在任意曲目右键选择「下载音频」，或在歌单详情页点击「全部下载」即可添加到此处管理。
              </div>
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {storage.downloads.map((task) => {
                const active = task.status === 'queued' || task.status === 'downloading';
                const manage = async (action: 'retry' | 'cancel' | 'delete') => {
                  const result = await client.storage.manageDownload(task.id, action);
                  if (!result.ok) reportError(result.error, task.track);
                  else if (action === 'delete') ui.showToast(`已删除《${task.track.title}》的下载任务`);
                };
                const requested = QUALITY_CHOICES.find((choice) => choice.value === task.requestedQuality)?.label;
                const actual = QUALITY_CHOICES.find((choice) => choice.value === task.quality)?.label;
                return <div key={task.id} className="route-row">
                  <div className="t-thumb"><img className="img-fill" src={task.track.artwork.url} alt="" /></div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="set-row-title ellipsis">{task.track.title} · {task.track.artistText}</div>
                    <div className="set-row-sub">
                      {statusLabels[task.status]} · {actual}
                      {requested && requested !== actual && `（请求 ${requested}）`}
                      {' · '}{bytes(task.receivedBytes)}{task.totalBytes ? ` / ${bytes(task.totalBytes)}` : ''}
                    </div>
                    {task.status === 'downloading' && <progress aria-label="下载进度" value={task.totalBytes ? Math.min(task.totalBytes, task.receivedBytes) : undefined} max={task.totalBytes ?? undefined} />}
                    {task.message && <div className="set-row-sub" role="status">{task.message}</div>}
                  </div>
                  {active ? <button type="button" className="btn" onClick={() => void manage('cancel')}>取消</button> : <>
                    {task.status === 'completed' ? <>
                      <button type="button" className="ic-btn" aria-label={`播放 ${task.track.title}`} onClick={async () => {
                      const result = await client.player.playTrack({ key: task.track.key });
                      if (!result.ok) reportError(result.error, task.track);
                      }}><PlayIcon size={13} /></button>
                      <button type="button" className="btn" onClick={async () => {
                        const result = await client.storage.revealDownload(task.id);
                        if (!result.ok) reportError(result.error);
                      }}>{revealLabel}</button>
                    </> : <button type="button" className="btn" onClick={() => void manage('retry')}>重试</button>}
                    <button type="button" className="btn" onClick={() => {
                      if (task.status !== 'completed') { void manage('delete'); return; }
                      ui.openModal({
                        kind: 'confirmLibraryAction', title: '删除下载文件？', label: '确认删除',
                        description: `将从磁盘删除《${task.track.title}》的这个下载版本及其附带歌词。`,
                        confirm: async () => { requireResult(await client.storage.manageDownload(task.id, 'delete')); return '已删除下载文件'; },
                      });
                    }}>删除</button>
                  </>}
                </div>;
              })}
            </div>
          )}
        </div>
      )}

      {(tab === 'all' || tab === 'missing') && (
        <TrackList
          key={tab}
          tracks={tab === 'missing' ? missingTracks : localTracks}
          showAudioSpecs
          emptyText={
            tab === 'missing'
              ? '所有本地曲目路径均有效，没有缺失文件'
              : '尚未导入本地音乐，点击右上角「导入本地目录」开始离线播放'
          }
        />
      )}
    </>
  );
};
