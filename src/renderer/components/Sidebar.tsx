import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  useCapabilities,
  useDesktopClient,
  useLibrarySnapshot,
  usePluginsSnapshot,
  useSourcesSnapshot,
} from '../client';
import { useNavigation } from '../state/NavigationContext';
import { enabledSources, needsSourcePermission } from '../state/sourceSelection';
import { useUI } from '../state/UIContext';
import { ChevRightIcon, GearIcon, PlusIcon } from './Icons';
import { getImportedPlaylistMeta } from './playlistSourceMeta';
import { useStorage } from '../client/useStorage';
import { useTogether } from '../client/useTogether';

import type { MusicSourceDTO } from '../../shared';

type SourceHealth = 'idle' | 'live' | 'warning' | 'error';

function formatSourceLabel(raw: string): string {
  const cleaned = raw
    .replace(/\s*[\[【]\s*(?:已)?过期\s*[\]】]\s*/gi, ' ')
    .replace(/\s*[\[【]\s*(?:已)?过(?:期)?\s*$/gi, '')
    .replace(/\s*已过期\s*/gi, ' ')
    .replace(/\s*[（(]([^()（）]+)[)）]\s*/g, ' · $1 ')
    .replace(/\s*·\s*$/, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return cleaned || raw;
}

function getSourceStatus(source?: MusicSourceDTO): {
  health: SourceHealth;
  label: string;
  subtitle: string;
  title: string;
} {
  if (!source) {
    return {
      health: 'idle',
      label: '未启用音源',
      subtitle: '点击前往音源设置',
      title: '管理音乐源',
    };
  }
  const label = formatSourceLabel(source.short || source.name);
  if (needsSourcePermission(source)) {
    return {
      health: 'warning',
      label,
      subtitle: '待授权 · 点击处理',
      title: `${source.name}（待授权，点击前往管理）`,
    };
  }
  if (source.handshakeStatus === 'failed' || source.lastTest?.status === 'failed') {
    return {
      health: 'error',
      label,
      subtitle: '连接异常 · 点击管理',
      title: `${source.name}（${source.lastTest?.message || '连接异常'}）`,
    };
  }
  return {
    health: 'live',
    label,
    subtitle: '运行正常 · 点击管理',
    title: `${source.name}（运行正常，点击前往管理）`,
  };
}

function getSourcesStatus(sources: MusicSourceDTO[]): ReturnType<typeof getSourceStatus> {
  if (sources.length < 2) return getSourceStatus(sources[0]);
  const statuses = sources.map(getSourceStatus);
  const pending = statuses.filter(({ health }) => health === 'warning').length;
  const failed = statuses.filter(({ health }) => health === 'error').length;
  const issues = [pending ? `${pending} 个待授权` : '', failed ? `${failed} 个异常` : ''].filter(Boolean);
  return {
    health: failed === sources.length ? 'error' : issues.length ? 'warning' : 'live',
    label: `已启用 ${sources.length} 个音源`,
    subtitle: issues.length ? issues.join(' · ') : '运行正常 · 点击管理',
    title: statuses.map(({ title }) => title).join('\n'),
  };
}

export const Sidebar: React.FC = () => {
  const client = useDesktopClient();
  const capabilities = useCapabilities();
  const library = useLibrarySnapshot();
  const pluginsSnap = usePluginsSnapshot();
  const sourcesSnap = useSourcesSnapshot();
  const nav = useNavigation();
  const ui = useUI();
  const storage = useStorage();
  const together = useTogether();

  const sourceStatus = getSourcesStatus(enabledSources(sourcesSnap));
  const updateCount = pluginsSnap.plugins.filter((p) => p.installed && p.hasUpdate).length;
  const activeDownloads = storage.downloads.filter(({ status }) => status === 'queued' || status === 'downloading').length;
  const customPlaylists = useMemo(
    () => library.playlists.filter((playlist) => playlist.custom && !playlist.systemFavorites),
    [library.playlists]
  );
  const [draggingPlaylistId, setDraggingPlaylistId] = useState<string | null>(null);
  const [previewPlaylistIds, setPreviewPlaylistIds] = useState<string[] | null>(null);
  const suppressPlaylistClickRef = useRef(false);
  const sidebarDragCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => () => sidebarDragCleanupRef.current?.(), []);

  const orderedCustomPlaylists = useMemo(() => {
    if (!previewPlaylistIds) return customPlaylists;
    const byId = new Map(customPlaylists.map((p) => [p.id, p]));
    const mapped = previewPlaylistIds
      .map((id) => byId.get(id))
      .filter((p): p is (typeof customPlaylists)[number] => Boolean(p));
    for (const item of customPlaylists) {
      if (!previewPlaylistIds.includes(item.id)) mapped.push(item);
    }
    return mapped;
  }, [customPlaylists, previewPlaylistIds]);

  const startSidebarPlaylistDrag = (
    e: React.PointerEvent<HTMLButtonElement>,
    playlistId: string
  ) => {
    if (customPlaylists.length <= 1 || e.button !== 0) return;
    const startX = e.clientX;
    const startY = e.clientY;
    const initialIds = customPlaylists.map((p) => p.id);
    let started = false;
    let currentIds = initialIds;

    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      sidebarDragCleanupRef.current = null;
    };

    const finish = (commit: boolean) => {
      cleanup();
      if (!started) return;
      suppressPlaylistClickRef.current = true;
      window.setTimeout(() => {
        suppressPlaylistClickRef.current = false;
      }, 80);
      setDraggingPlaylistId(null);
      setPreviewPlaylistIds(null);
      if (!commit) return;
      if (!currentIds.some((id, idx) => id !== initialIds[idx])) return;
      void client.library.reorderPlaylists({ playlistIds: currentIds }).then((res) => {
        if (!res.ok) ui.showToast(res.error.message || '调整歌单顺序失败');
      });
    };

    const onMove = (moveEvent: PointerEvent) => {
      if (!started) {
        if (Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY) < 5) return;
        started = true;
        setDraggingPlaylistId(playlistId);
        setPreviewPlaylistIds(initialIds);
      }
      const el = document
        .elementFromPoint(moveEvent.clientX, moveEvent.clientY)
        ?.closest<HTMLElement>('[data-sb-playlist-id]');
      const targetId = el?.dataset.sbPlaylistId;
      if (targetId && targetId !== playlistId) {
        const fromIdx = currentIds.indexOf(playlistId);
        const toIdx = currentIds.indexOf(targetId);
        if (fromIdx >= 0 && toIdx >= 0 && fromIdx !== toIdx) {
          const nextIds = [...currentIds];
          const [moved] = nextIds.splice(fromIdx, 1);
          nextIds.splice(toIdx, 0, moved);
          currentIds = nextIds;
          setPreviewPlaylistIds(nextIds);
        }
      }
    };

    const onUp = () => finish(true);
    const onCancel = () => finish(false);

    sidebarDragCleanupRef.current?.();
    sidebarDragCleanupRef.current = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
  };

  const handleWindowClose = async () => {
    const res = await client.app.closeWindow();
    if (res.ok) {
      ui.showToast(
        res.data.hiddenToTray
          ? '窗口已最小化至系统托盘，音乐继续播放'
          : '正在保存播放状态并退出应用（预览模式保留窗口）'
      );
    }
  };

  const isNavActive = (key: string): boolean => {
    if (key === 'fav') return nav.view === 'playlist_detail' && nav.playlistId === 'pl_fav';
    if (key === 'discover') return nav.view === 'discover';
    if (key === 'together') return nav.view === 'together';
    if (key === 'recent') return nav.view === 'recent';
    if (key === 'my_playlists') return nav.view === 'my_playlists';
    if (key === 'local') return nav.view === 'local';
    if (key === 'settings') return nav.view === 'settings';
    return false;
  };

  return (
    <aside id="sidebar" className="sidebar lg-surface" aria-label="主导航">
      <div className="sb-win-bar">
        <div className="mac-lights" role="group" aria-label="窗口控制">
          <button
            type="button"
            className="dot dot-r"
            onClick={handleWindowClose}
            title="关闭窗口"
            aria-label="关闭窗口"
          />
          <button
            type="button"
            className="dot dot-y"
            onClick={() => void client.app.minimize()}
            title="最小化窗口"
            aria-label="最小化窗口"
          />
          <button
            type="button"
            className="dot dot-g"
            onClick={(event) => void (event.altKey ? client.app.toggleMaximize() : client.app.toggleFullscreen())}
            title="进入或退出全屏"
            aria-label="全屏窗口"
          />
        </div>

        <span className="sb-brand-win">NoraMusic</span>
      </div>

      <div className="sb-scroll">

        <div className="sb-group">
          <button
            type="button"
            className={`sb-item ${isNavActive('discover') ? 'active' : ''}`}
            id="nav-discover"
            onClick={() => nav.go('discover')}
            title="主页"
          >
            <span className="sb-left">
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M3 10.5L12 3l9 7.5" />
                <path d="M5 9.5V20a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9.5" />
              </svg>
              <span className="sb-text">主页</span>
            </span>
          </button>
          {capabilities.together && <button
            type="button" id="nav-together" title="一起听"
            className={`sb-item ${isNavActive('together') ? 'active' : ''}`}
            aria-current={isNavActive('together') ? 'page' : undefined}
            onClick={() => nav.go('together')}>
            <span className="sb-left">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
                <path d="M3 14v-2a9 9 0 0 1 18 0v2M3 13h2a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2 2 2 0 0 1-2-2zm18 0h-2a2 2 0 0 0-2 2v4a2 2 0 0 0 2 2 2 2 0 0 0 2-2z" />
              </svg>
              <span className="sb-text">一起听</span>
            </span>
            {together.connection === 'connected' && <span className="together-online-dot" title="房间已连接" aria-label="房间已连接" />}
          </button>}
        </div>

        <div className="sb-group">
          <div className="sb-label">
            <span>资料库</span>
          </div>

          <button
            type="button"
            className={`sb-item ${isNavActive('recent') ? 'active' : ''}`}
            id="nav-recent"
            onClick={() => nav.go('recent')}
            title="最近播放"
          >
            <span className="sb-left">
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <circle cx="12" cy="12" r="9" />
                <polyline points="12 7 12 12 15 15" />
              </svg>
              <span className="sb-text">最近播放</span>
            </span>
          </button>

          <button
            type="button"
            className={`sb-item ${isNavActive('fav') ? 'active' : ''}`}
            id="nav-fav"
            onClick={() => nav.openPlaylist('pl_fav')}
            title="喜爱的歌曲"
          >
            <span className="sb-left">
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M19 14c1.5-1.4 3-3.2 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.7 0-3 .5-4.5 2-1.5-1.5-2.8-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.1 3 5.5l7 7Z" />
              </svg>
              <span className="sb-text">喜爱的歌曲</span>
            </span>
            <span className="sb-pill" id="sb-fav-count">
              {library.favoriteTrackIds.length}
            </span>
          </button>

          <button
            type="button"
            className={`sb-item ${isNavActive('my_playlists') ? 'active' : ''}`}
            id="nav-my_playlists"
            onClick={() => nav.go('my_playlists')}
            title="歌单"
          >
            <span className="sb-left">
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <rect x="3" y="3" width="7" height="7" rx="1.5" />
                <rect x="14" y="3" width="7" height="7" rx="1.5" />
                <rect x="3" y="14" width="7" height="7" rx="1.5" />
                <rect x="14" y="14" width="7" height="7" rx="1.5" />
              </svg>
              <span className="sb-text">歌单</span>
            </span>
          </button>

          <div className="sb-local-nav">
            <button
              type="button"
              className={`sb-item ${isNavActive('local') ? 'active' : ''}`}
              id="nav-local"
              onClick={() => nav.setLocalTab('all')}
              title="本地音乐"
            >
              <span className="sb-left">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                  strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                  <polyline points="7 10 12 15 17 10" />
                  <line x1="12" y1="15" x2="12" y2="3" />
                </svg>
                <span className="sb-text">本地资料库</span>
              </span>
            </button>
            {activeDownloads > 0 && (
              <button
                type="button"
                className="sb-pill sb-download-badge"
                id="sb-dl-badge"
                title={`查看 ${activeDownloads} 个进行中的下载任务`}
                aria-label={`查看 ${activeDownloads} 个进行中的下载任务`}
                onClick={() => nav.setLocalTab('tasks')}
              >
                {activeDownloads}
              </button>
            )}
          </div>
        </div>

        <div className="sb-group">
          <div className="sb-label">
            <span>歌单</span>
            <button
              type="button"
              className="sb-add"
              onClick={() => ui.openModal({ kind: 'createPlaylist' })}
              title="新建歌单"
              aria-label="新建歌单"
            >
              <PlusIcon size={13} />
            </button>
          </div>
          {orderedCustomPlaylists.map((playlist) => {
            const canDrag = customPlaylists.length > 1;
            const importMeta = getImportedPlaylistMeta(playlist);
            const isActive = nav.view === 'playlist_detail' && nav.playlistId === playlist.id;
            const sourceLabel = importMeta ? importMeta.shortLabel : '自建';
            return (
              <button
                key={playlist.id}
                type="button"
                data-sb-playlist-id={playlist.id}
                className={`sb-item sb-playlist-item sb-imported-item ${canDrag ? 'is-reorderable' : ''} ${isActive ? 'active' : ''} ${draggingPlaylistId === playlist.id ? 'is-dragging' : ''}`}
                title={`${playlist.name} · ${sourceLabel} · ${playlist.trackCount} 首`}
                aria-label={playlist.name}
                onPointerDown={canDrag ? (e) => startSidebarPlaylistDrag(e, playlist.id) : undefined}
                onClick={(e) => {
                  if (suppressPlaylistClickRef.current) {
                    e.preventDefault();
                    e.stopPropagation();
                    return;
                  }
                  nav.openPlaylist(playlist.id);
                }}
                onContextMenu={(event) => ui.openPlaylistContextMenu(event, playlist)}
                onKeyDown={(event) => {
                  if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) ui.openPlaylistContextMenu(event, playlist);
                }}
              >
                <span className="sb-left sb-imported-left">
                  <img className="sb-playlist-cover" src={playlist.artwork.url} alt="" draggable={false} />
                  <span className="sb-imported-copy">
                    <span className="sb-text">{playlist.name}</span>
                    <span className="sb-imported-sub">
                      {importMeta ? (
                        <>
                          <span className="sb-source-tag">{importMeta.shortLabel}</span>
                          <span className="ellipsis">· {playlist.trackCount} 首</span>
                        </>
                      ) : (
                        <span className="ellipsis">自建 · {playlist.trackCount} 首</span>
                      )}
                    </span>
                  </span>
                </span>
                {canDrag && (
                  <span className="sb-drag-grip" aria-hidden="true">
                    <svg width="10" height="10" viewBox="0 0 16 16" fill="currentColor">
                      <circle cx="5.5" cy="3.5" r="1.3" />
                      <circle cx="10.5" cy="3.5" r="1.3" />
                      <circle cx="5.5" cy="8" r="1.3" />
                      <circle cx="10.5" cy="8" r="1.3" />
                      <circle cx="5.5" cy="12.5" r="1.3" />
                      <circle cx="10.5" cy="12.5" r="1.3" />
                    </svg>
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      <div className="sb-footer">
        <button
          type="button"
          className={`sb-src-meta ${sourceStatus.health}`}
          onClick={() => nav.openSettingsTab('sources')}
          title={sourceStatus.title}
        >
          <span
            className={`sb-src-dot ${sourceStatus.health}`}
            aria-hidden="true"
          />
          <span className="sb-src-info">
            <span id="sb-live-txt" className="sb-src-name">
              {sourceStatus.label}
            </span>
            <span className={`sb-src-sub ${sourceStatus.health}`}>
              {sourceStatus.subtitle}
            </span>
          </span>
          <span className="sb-src-chev" aria-hidden="true">
            <ChevRightIcon size={12} />
          </span>
        </button>
        <button
          type="button"
          className={`sb-item ${isNavActive('settings') ? 'active' : ''}`}
          id="nav-settings"
          onClick={() => nav.go('settings')}
          title="设置"
        >
          <span className="sb-left">
            <GearIcon size={16} />
            <span className="sb-text">设置</span>
          </span>
          {updateCount > 0 && (
            <span className="sb-pill upd" id="sb-upd">
              {updateCount}
            </span>
          )}
        </button>
      </div>
    </aside>
  );
};
