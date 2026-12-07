import React, { useState } from 'react';
import { useCapabilities, useDesktopClient, useLibrarySnapshot } from '../client';
import { useUI } from '../state/UIContext';
import { TrackList } from '../components/TrackList';
import { FolderPlusIcon, PlayIcon } from '../components/Icons';

type LocalSubTab = 'all' | 'missing' | 'downloads';

export const LocalLibraryPage: React.FC = () => {
  const client = useDesktopClient();
  const capabilities = useCapabilities();
  const library = useLibrarySnapshot();
  const ui = useUI();
  const [tab, setTab] = useState<LocalSubTab>('all');

  const localTracks = library.local.tracks;
  const missingTracks = localTracks.filter((t) => t.localFileMissing);
  const playableTracks = localTracks.filter((t) => !t.localFileMissing);
  const scanJob = library.local.scanJob;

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
          <div className="seg-control" role="tablist" aria-label="本地资料库分类">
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
              aria-selected={tab === 'missing'}
              className={`seg-tab ${tab === 'missing' ? 'active' : ''}`}
              onClick={() => setTab('missing')}
            >
              缺失文件 ({missingTracks.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'downloads'}
              className={`seg-tab ${tab === 'downloads' ? 'active' : ''}`}
              onClick={() => setTab('downloads')}
            >
              下载管理
            </button>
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

      {tab === 'downloads' && !capabilities.downloads ? (
        <div className="plug-empty">
          <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-1)' }}>
            在线下载与缓存管理 · 第二轮迭代开放
          </div>
          <div>
            首版优先保证本地 MP3 / AAC / FLAC 导入与离线播放闭环。在线曲目下载队列、缓存上限与标签写入将在第二轮复用媒体代理接入。
          </div>
          <button
            type="button"
            className="btn primary"
            onClick={() => void handleImportLocalFolder()}
          >
            导入本地音乐目录
          </button>
        </div>
      ) : (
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
