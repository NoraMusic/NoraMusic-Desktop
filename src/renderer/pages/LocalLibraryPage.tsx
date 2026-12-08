import React, { useMemo, useState } from 'react';
import type { TrackSummary } from '../../shared';
import { useDesktopClient, useLibrarySnapshot } from '../client';
import { usePreferences } from '../state/PreferencesContext';
import { useUI } from '../state/UIContext';
import { TrackList } from '../components/TrackList';
import { CloseIcon, FolderPlusIcon, PlayIcon } from '../components/Icons';

type LocalSubTab = 'all' | 'downloaded' | 'cached' | 'tasks' | 'missing';

export const LocalLibraryPage: React.FC = () => {
  const client = useDesktopClient();
  const library = useLibrarySnapshot();
  const ui = useUI();
  const { prefs, completeDownloadTask, cancelDownloadTask, clearAllCache } = usePreferences();
  const [tab, setTab] = useState<LocalSubTab>('all');

  const localTracks = library.local.tracks;
  const missingTracks = localTracks.filter((t) => t.localFileMissing);
  const playableTracks = localTracks.filter((t) => !t.localFileMissing);
  const scanJob = library.local.scanJob;

  // Build lookup of known tracks from local + recent so downloaded/cached IDs resolve cleanly
  const knownTrackMap = useMemo(() => {
    const map = new Map<string, TrackSummary>();
    for (const tr of localTracks) map.set(tr.id, tr);
    for (const r of library.recentHistory) map.set(r.track.id, r.track);
    return map;
  }, [localTracks, library.recentHistory]);

  const downloadedTracks = useMemo<TrackSummary[]>(() => {
    const fromIds: TrackSummary[] = [];
    for (const id of prefs.downloadedTrackIds) {
      const existing = knownTrackMap.get(id);
      if (existing) {
        fromIds.push(existing);
        continue;
      }
      const task = prefs.downloadTasks.find((t) => t.trackId === id);
      if (task) {
        fromIds.push({
          key: { kind: 'local', fileId: task.trackId },
          id: task.trackId,
          title: task.title,
          artists: [task.artist],
          artistText: task.artist,
          album: '已下载音频',
          durationMs: 235_000,
          artwork: { kind: 'asset', url: task.cover || '/assets/desktop/cover-1.jpg' },
          qualityBadge: task.quality,
        });
      }
    }
    return fromIds;
  }, [prefs.downloadedTrackIds, prefs.downloadTasks, knownTrackMap]);

  const cachedTracks = useMemo<TrackSummary[]>(() => {
    const list: TrackSummary[] = [];
    for (const id of prefs.cachedTrackIds) {
      const existing = knownTrackMap.get(id);
      if (existing) list.push(existing);
    }
    // If user hasn't cleared cache and we have recent tracks, surface them as cached items
    if (list.length === 0 && prefs.cacheUsedGb > 0 && library.recentHistory.length > 0) {
      return library.recentHistory.slice(0, 6).map((r) => r.track);
    }
    return list;
  }, [prefs.cachedTrackIds, prefs.cacheUsedGb, knownTrackMap, library.recentHistory]);

  const activeTasksCount = prefs.downloadTasks.filter((t) => t.status === 'downloading').length;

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
            {library.local.roots.map((root) => (
              <span key={root.rootId} className="mini-tag">
                {root.displayName} · {root.trackCount} 首
              </span>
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
            正在扫描目录「{scanJob.rootName}」({scanJob.scanned}/{scanJob.total})…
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
              已缓存 <strong className="mono">{prefs.cacheUsedGb.toFixed(2)} GB</strong> /{' '}
              <span className="mono">{prefs.cacheMaxGb} GB</span> · {cachedTracks.length} 首
            </span>
            <button
              type="button"
              className="danger-btn"
              onClick={() => {
                clearAllCache();
                ui.showToast('已清除全部播放缓存');
              }}
            >
              清除缓存
            </button>
          </div>
          <TrackList
            tracks={cachedTracks}
            emptyText="暂无缓存曲目，播放流媒体歌曲后将自动缓存至本地"
          />
        </>
      )}

      {tab === 'downloaded' && (
        <TrackList
          tracks={downloadedTracks}
          emptyText="暂无已下载曲目，可在任意歌曲右键菜单或歌单页点击「下载音频」"
        />
      )}

      {tab === 'tasks' && (
        <div>
          {prefs.downloadTasks.length === 0 ? (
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
              {prefs.downloadTasks.map((task) => (
                <div key={task.id} className="route-row">
                  <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0, flex: 1 }}>
                    <div className="t-thumb">
                      <img
                        className="img-fill"
                        src={task.cover || '/assets/desktop/cover-1.jpg'}
                        alt=""
                      />
                    </div>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <span className="ellipsis" style={{ fontSize: 13.5, fontWeight: 600 }}>
                          {task.title}
                        </span>
                        <span className="mini-tag mono">{task.quality}</span>
                      </div>
                      <div className="ellipsis" style={{ fontSize: 12, color: 'var(--text-3)', marginTop: 2 }}>
                        {task.artist} · {task.size}
                      </div>
                      {task.status === 'downloading' && (
                        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 6 }}>
                          <div className="dl-bar" style={{ flex: 1, maxWidth: 260 }}>
                            <div className="dl-fill" style={{ width: `${task.progress}%` }} />
                          </div>
                          <span className="mono" style={{ fontSize: 11.5, color: 'var(--text-2)' }}>
                            {task.progress}%
                          </span>
                        </div>
                      )}
                    </div>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                    {task.status === 'downloading' ? (
                      <>
                        <button
                          type="button"
                          className="set-text-btn"
                          onClick={() => {
                            completeDownloadTask(task.id);
                            ui.showToast(`已完成下载：${task.title}`);
                          }}
                        >
                          完成
                        </button>
                        <button
                          type="button"
                          className="ic-btn"
                          aria-label="取消下载"
                          title="取消下载"
                          onClick={() => {
                            cancelDownloadTask(task.id);
                            ui.showToast(`已取消下载：${task.title}`);
                          }}
                        >
                          <CloseIcon size={13} />
                        </button>
                      </>
                    ) : (
                      <>
                        <span className="mini-tag" style={{ color: '#28c840' }}>
                          已完成
                        </span>
                        <button
                          type="button"
                          className="ic-btn"
                          aria-label="播放"
                          title="播放"
                          onClick={() => {
                            const found = knownTrackMap.get(task.trackId);
                            if (found) {
                              void client.player.playTrack({ key: found.key });
                            } else {
                              ui.showToast(`正在播放已下载曲目：${task.title}`);
                            }
                          }}
                        >
                          <PlayIcon size={13} />
                        </button>
                      </>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {(tab === 'all' || tab === 'missing') && (
        <TrackList
          tracks={tab === 'missing' ? missingTracks : localTracks}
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
