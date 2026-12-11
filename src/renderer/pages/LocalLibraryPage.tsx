import React, { useState } from 'react';
import { GIB, QUALITY_CHOICES } from '../../shared/storageSettings';
import type { TrackKey } from '../../shared';
import { useDesktopClient, useDesktopSettings, useLibrarySnapshot } from '../client';
import { useStorage } from '../client/useStorage';
import { useUI } from '../state/UIContext';
import { useNavigation } from '../state/NavigationContext';
import { useTrackActions } from '../state/useTrackActions';
import { TrackStream } from '../components/TrackStream';
import { requireResult } from '../components/LibraryDialogs';
import { FolderPlusIcon, PlayIcon } from '../components/Icons';

const STATUS_LABELS = {
  queued: '等待下载',
  downloading: '下载中',
  completed: '已完成',
  cancelled: '已取消',
  failed: '失败',
} as const;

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

  const removeDownloads = (keys: TrackKey[]) => {
    ui.openModal({
      kind: 'confirmLibraryAction', title: '删除所选下载', label: '确认删除',
      description: `将从磁盘删除这 ${keys.length} 首曲目的下载文件及其附带歌词。`,
      confirm: async () => {
        const { deleted } = requireResult(await client.storage.deleteDownloads(keys));
        return `已删除 ${deleted} 个下载文件`;
      },
    });
  };

  const clearCached = (keys: TrackKey[]) => {
    ui.openModal({
      kind: 'confirmLibraryAction', title: '清除所选缓存', label: '确认清除',
      description: `将删除这 ${keys.length} 首曲目的缓存文件。以后播放时可重新缓存。`,
      confirm: async () => {
        requireResult(await client.storage.clearCacheTracks(keys));
        return `已清除所选 ${keys.length} 首的缓存`;
      },
    });
  };

  const showRoots = (tab === 'all' || tab === 'missing') && library.local.roots.length > 0;

  return (
    <div className="ps-page local-page">
      <header className="page-header">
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
      </header>

      {showRoots && (
        <div className="local-roots-bar">
          <div className="local-root-chips">
            <span style={{ fontSize: 12, color: 'var(--text-3)' }}>已授权本地目录：</span>
            <button type="button" className="btn" disabled={scanning}
              onClick={() => void scan()}>全部重新扫描</button>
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
          <div className="route-row">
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
          <TrackStream
            key="cached"
            tracks={cachedTracks}
            localView="cached"
            batchRemoveLabel="批量清除缓存"
            onBatchRemove={clearCached}
            emptyText="播放过的歌曲会自动缓存到这里，下次离线也能听。"
          />
        </>
      )}

      {tab === 'downloaded' && (
        <TrackStream
          key="downloaded"
          tracks={downloadedTracks}
          localView="downloaded"
          batchRemoveLabel="批量删除下载"
          onBatchRemove={removeDownloads}
          emptyText="在任意歌曲的菜单里选择「下载音频」，下载好的歌曲会出现在这里。"
        />
      )}

      {tab === 'tasks' && (
        storage.downloads.length === 0 ? (
          <div className="ps-empty-card">
            <div className="ps-empty-icon" aria-hidden="true">
              <PlayIcon size={22} />
            </div>
            <h3>暂无下载任务</h3>
            <p>在任意歌曲的菜单里选择「下载音频」，或在歌单页点「全部下载」。</p>
          </div>
        ) : (
          <div className="dl-task-list">
            {storage.downloads.map((task) => {
              const active = task.status === 'queued' || task.status === 'downloading';
              const manage = async (action: 'retry' | 'cancel' | 'delete') => {
                const result = await client.storage.manageDownload(task.id, action);
                if (!result.ok) reportError(result.error, task.track);
                else if (action === 'delete') ui.showToast(`已删除《${task.track.title}》的下载任务`);
              };
              const requested = QUALITY_CHOICES.find((choice) => choice.value === task.requestedQuality)?.label;
              const actual = QUALITY_CHOICES.find((choice) => choice.value === task.quality)?.label;
              const size = task.totalBytes && task.receivedBytes !== task.totalBytes
                ? `${bytes(task.receivedBytes)} / ${bytes(task.totalBytes)}`
                : bytes(task.receivedBytes);
              return (
                <div key={task.id} className="dl-task">
                  <div className="dl-task-cover">
                    <img className="img-fill" src={task.track.artwork.url} alt="" />
                  </div>
                  <div className="dl-task-main">
                    <div className="dl-task-title ellipsis">{task.track.title} · {task.track.artistText}</div>
                    <div className="dl-task-sub ellipsis">
                      {STATUS_LABELS[task.status]} · {actual}
                      {requested && requested !== actual && `（请求 ${requested}）`}
                      {' · '}{size}
                    </div>
                    {task.status === 'downloading' && (
                      <progress
                        aria-label="下载进度"
                        value={task.totalBytes ? Math.min(task.totalBytes, task.receivedBytes) : undefined}
                        max={task.totalBytes ?? undefined}
                      />
                    )}
                    {task.message && <div className="dl-task-sub" role="status">{task.message}</div>}
                  </div>
                  <div className="dl-task-actions">
                    {active ? (
                      <button type="button" className="dl-task-btn" onClick={() => void manage('cancel')}>取消</button>
                    ) : (
                      <>
                        {task.status === 'completed' ? (
                          <>
                            <button
                              type="button"
                              className="dl-task-play"
                              aria-label={`播放 ${task.track.title}`}
                              onClick={async () => {
                                const result = await client.player.playTrack({ key: task.track.key });
                                if (!result.ok) reportError(result.error, task.track);
                              }}
                            >
                              <PlayIcon size={12} />
                            </button>
                            <button type="button" className="dl-task-btn" onClick={async () => {
                              const result = await client.storage.revealDownload(task.id);
                              if (!result.ok) reportError(result.error);
                            }}>{revealLabel}</button>
                          </>
                        ) : (
                          <button type="button" className="dl-task-btn" onClick={() => void manage('retry')}>重试</button>
                        )}
                        <button type="button" className="dl-task-btn danger" onClick={() => {
                          if (task.status !== 'completed') { void manage('delete'); return; }
                          ui.openModal({
                            kind: 'confirmLibraryAction', title: '删除下载文件？', label: '确认删除',
                            description: `将从磁盘删除《${task.track.title}》的这个下载版本及其附带歌词。`,
                            confirm: async () => { requireResult(await client.storage.manageDownload(task.id, 'delete')); return '已删除下载文件'; },
                          });
                        }}>删除</button>
                      </>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )
      )}

      {(tab === 'all' || tab === 'missing') && (
        tab === 'all' && localTracks.length === 0 ? (
          <div className="ps-empty-card">
            <div className="ps-empty-icon" aria-hidden="true">
              <FolderPlusIcon size={22} />
            </div>
            <h3>还没有本地音乐</h3>
            <p>导入一个文件夹，里面的 MP3 / AAC / FLAC 就能离线播放。</p>
            <button type="button" className="btn primary" onClick={() => void handleImportLocalFolder()}>
              选择音乐文件夹
            </button>
          </div>
        ) : (
          <TrackStream
            key={tab}
            tracks={tab === 'missing' ? missingTracks : localTracks}
            showSpecs
            emptyText="所有本地曲目的路径都有效，没有缺失文件。"
          />
        )
      )}
    </div>
  );
};
