import React, { useState } from 'react';
import { GIB, QUALITY_CHOICES } from '../../shared/storageSettings';
import type { TrackKey } from '../../shared';
import { useDesktopClient, useDesktopSettings, useLibrarySnapshot, useQueueSnapshot } from '../client';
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

const formatSize = (value: number) => {
  if (value >= GIB) return `${(value / GIB).toFixed(2)} GB`;
  if (value >= 1024 ** 2) return `${(value / 1024 ** 2).toFixed(1)} MB`;
  if (value > 0) return `${(value / 1024).toFixed(0)} KB`;
  return '0 MB';
};

const StorageStat: React.FC<{ label: string; value: string; suffix?: string }> = ({ label, value, suffix }) => (
  <span className="local-stat">
    <span className="local-stat-label">{label}</span>
    <strong className="local-stat-value">{value}</strong>
    {suffix && <span className="local-stat-suffix">{suffix}</span>}
  </span>
);

export const LocalLibraryPage: React.FC = () => {
  const client = useDesktopClient();
  const library = useLibrarySnapshot();
  const queue = useQueueSnapshot();
  const ui = useUI();
  const storage = useStorage();
  const settings = useDesktopSettings();
  const { localTab: tab, setLocalTab: setTab } = useNavigation();
  const { reportError, revealLabel } = useTrackActions();
  const [startingScan, setStartingScan] = useState(false);
  const [taskBatchBusy, setTaskBatchBusy] = useState(false);

  const localTracks = library.local.tracks;
  const missingTracks = localTracks.filter((t) => t.localFileMissing);
  const scanJob = library.local.scanJob;
  const scanning = startingScan || Boolean(scanJob?.active);

  const cachedTracks = storage.cached;
  const downloadedTracks = [...new Map(storage.downloads.filter((task) => task.status === 'completed').map((task) => [task.track.id, task.track])).values()];
  const allTracks = [...new Map([...localTracks, ...downloadedTracks, ...cachedTracks].map((track) => [track.id, track])).values()];
  const playableTracks = allTracks.filter((t) => !t.localFileMissing);
  const activeTasksCount = storage.downloads.filter((task) => task.status === 'queued' || task.status === 'downloading').length;
  const pausedOrFailedCount = storage.downloads.filter((task) => task.status === 'cancelled' || task.status === 'failed').length;
  const unfinishedTasksCount = activeTasksCount + pausedOrFailedCount;
  const completedTasksCount = storage.downloads.length - unfinishedTasksCount;
  const bytes = (value: number) => value < 1024 ? `${value} B` : value < 1024 ** 2 ? `${(value / 1024).toFixed(1)} KiB` : `${(value / 1024 ** 2).toFixed(2)} MiB`;

  const runBatchDownloadAction = async (action: 'cancel' | 'retry' | 'delete', successMsg: string) => {
    if (taskBatchBusy) return;
    setTaskBatchBusy(true);
    try {
      const result = await client.storage.manageDownload('*', action);
      if (result.ok) ui.showToast(successMsg);
      else ui.showToast(result.error.message);
    } finally {
      setTaskBatchBusy(false);
    }
  };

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

  const executePlayAllLocal = async (): Promise<string> => {
    const res = await client.player.playTrackList({
      keys: playableTracks.map((t) => t.key),
      startIndex: 0,
    });
    if (!res.ok) {
      ui.showToast(res.error.message);
      return '';
    }
    return `已开始播放本地资料库（${playableTracks.length} 首）`;
  };

  const handlePlayAllLocal = async () => {
    if (playableTracks.length === 0) {
      ui.showToast('当前没有可直接播放的本地音频文件');
      return;
    }
    const existingQueueCount = (queue.current ? 1 : 0) + queue.upcoming.length;
    if (existingQueueCount > 0) {
      ui.openModal({
        kind: 'confirmLibraryAction',
        title: '播放本地并替换播放队列？',
        description: `当前播放队列中已有 ${existingQueueCount} 首歌曲，此操作会替换当前播放队列。`,
        label: '确认播放',
        confirm: executePlayAllLocal,
      });
      return;
    }
    await executePlayAllLocal();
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

  const localBytes = localTracks.reduce((sum, t) => sum + (t.localFileMissing ? 0 : t.audioSpecs?.sizeBytes ?? 0), 0);
  const downloadBytes = [...new Map(storage.downloads
    .filter((task) => task.status === 'completed')
    .map((task) => [task.track.id, task.totalBytes ?? task.receivedBytes])).values()]
    .reduce((sum, value) => sum + value, 0);
  const totalBytes = localBytes + downloadBytes + storage.cacheBytes;

  const allSegments = [
    { key: 'download', label: '下载', bytes: downloadBytes },
    { key: 'cache', label: '缓存', bytes: storage.cacheBytes },
    { key: 'local', label: '本地', bytes: localBytes },
  ].filter((seg) => seg.bytes > 0);

  const allSummary = (
    <div className="local-cache-bar">
      <StorageStat label="共占用" value={formatSize(totalBytes)} />
      {allSegments.length > 1 && (
        <>
          <span className="local-sep" aria-hidden="true" />
          <span className="local-legend">
            {allSegments.map((seg) => (
              <span key={seg.key} className="local-legend-item">
                <i className={`local-legend-dot is-${seg.key}`} aria-hidden="true" />
                {seg.label}<b>{formatSize(seg.bytes)}</b>
              </span>
            ))}
          </span>
        </>
      )}
    </div>
  );

  const downloadSummary = (
    <div className="local-cache-bar">
      <StorageStat label="已下载" value={formatSize(downloadBytes)} />
    </div>
  );

  const cacheRatio = Math.min(1, storage.cacheBytes / Math.max(1, settings.cacheMaxGb * GIB));

  const cacheSummary = (
    <>
      <StorageStat label="已缓存" value={formatSize(storage.cacheBytes)} suffix={`/ ${settings.cacheMaxGb} GB`} />
      <span
        className="local-meter"
        role="meter"
        aria-label="缓存占用"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(cacheRatio * 100)}
      >
        <i style={{ width: `${Math.max(cacheRatio * 100, storage.cacheBytes > 0 ? 4 : 0)}%` }} />
      </span>
      <button
        type="button"
        className="local-cache-clear"
        disabled={cachedTracks.length === 0}
        onClick={() => ui.openModal({
          kind: 'confirmLibraryAction', title: '清除全部音频缓存？', label: '确认清除',
          description: '清理当前目录的音乐缓存，正在使用的文件会在切歌或退出后移除。',
          confirm: async () => { requireResult(await client.storage.clearCache()); return '已清除音频缓存'; },
        })}
      >
        清除缓存
      </button>
    </>
  );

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
              全部 ({allTracks.length})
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
          {storage.cacheError && <div className="local-cache-bar" role="alert">{storage.cacheError}</div>}
          {!!storage.pendingCacheBytes && <div className="local-cache-bar" role="status">正在使用的缓存会在切歌或退出后释放。</div>}
          {cachedTracks.length === 0 && storage.cacheBytes > 0 && (
            <div className="local-cache-bar">{cacheSummary}</div>
          )}
          <TrackStream
            key="cached"
            tracks={cachedTracks}
            toolbarLeading={<div className="local-cache-bar">{cacheSummary}</div>}
            localView="cached"
            batchRemoveLabel="批量清除缓存"
            onBatchRemove={clearCached}
            emptyText="开启自动缓存后，完整接收且符合音质上限的歌曲会显示在这里。"
          />
        </>
      )}

      {tab === 'downloaded' && (
        <TrackStream
          key="downloaded"
          tracks={downloadedTracks}
          toolbarLeading={downloadSummary}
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
          <>
            <div className="route-row">
              <span style={{ fontSize: 13, color: 'var(--text-2)' }}>
                进行中 <strong className="mono">{activeTasksCount}</strong>
                {pausedOrFailedCount > 0 && (
                  <> · 已暂停/失败 <strong className="mono">{pausedOrFailedCount}</strong></>
                )}
                {completedTasksCount > 0 && (
                  <> · 已完成 <strong className="mono">{completedTasksCount}</strong></>
                )}
              </span>
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                {activeTasksCount > 0 && (
                  <button
                    type="button"
                    className="btn"
                    disabled={taskBatchBusy}
                    onClick={() => void runBatchDownloadAction('cancel', `已暂停全部 ${activeTasksCount} 个下载任务`)}
                  >
                    全部暂停
                  </button>
                )}
                {pausedOrFailedCount > 0 && (
                  <button
                    type="button"
                    className="btn"
                    disabled={taskBatchBusy}
                    onClick={() => void runBatchDownloadAction('retry', `已继续 ${pausedOrFailedCount} 个下载任务`)}
                  >
                    全部继续
                  </button>
                )}
                {unfinishedTasksCount > 0 && (
                  <button
                    type="button"
                    className="danger-btn"
                    disabled={taskBatchBusy}
                    onClick={() => ui.openModal({
                      kind: 'confirmLibraryAction',
                      title: '关闭全部未完成下载任务？',
                      label: '全部关闭',
                      description: `将立即停止并移除 ${unfinishedTasksCount} 个未完成的下载任务；已下载完成的音频文件会保留。`,
                      confirm: async () => {
                        requireResult(await client.storage.manageDownload('*', 'delete'));
                        return `已关闭 ${unfinishedTasksCount} 个下载任务`;
                      },
                    })}
                  >
                    全部关闭
                  </button>
                )}
              </div>
            </div>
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
          </>
        )
      )}

      {(tab === 'all' || tab === 'missing') && (
        tab === 'all' && allTracks.length === 0 ? (
          <div className="ps-empty-card">
            <div className="ps-empty-icon" aria-hidden="true">
              <FolderPlusIcon size={22} />
            </div>
            <h3>还没有本地音乐</h3>
            <p>导入一个文件夹，或播放/下载歌曲后，这里即可离线播放。</p>
            <button type="button" className="btn primary" onClick={() => void handleImportLocalFolder()}>
              选择音乐文件夹
            </button>
          </div>
        ) : (
          <TrackStream
            key={tab}
            tracks={tab === 'missing' ? missingTracks : allTracks}
            toolbarLeading={tab === 'all' ? allSummary : undefined}
            showSpecs
            emptyText="所有本地曲目的路径都有效，没有缺失文件。"
          />
        )
      )}
    </div>
  );
};
