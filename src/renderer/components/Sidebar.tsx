import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  useCapabilities,
  useDesktopClient,
  useLibrarySnapshot,
  usePluginsSnapshot,
  useSourcesSnapshot,
} from '../client';
import { useNavigation } from '../state/NavigationContext';
import { useUI } from '../state/UIContext';
import { ChevDownIcon, ChevRightIcon, CloseIcon, GearIcon, PlusIcon } from './Icons';
import { CatalogSourceLogo, getCatalogSourceVisual } from './CatalogSourceBadge';
import { useStorage } from '../client/useStorage';
import { useTogether } from '../client/useTogether';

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

  const [composing, setComposing] = useState(false);
  const [localInput, setLocalInput] = useState(nav.searchQuery);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const pillRef = useRef<HTMLDivElement | null>(null);
  const searchDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelSearchDebounce = () => {
    if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
    searchDebounceRef.current = null;
  };

  // Sync external search query changes (e.g. "Go to Artist" or hot tag click)
  useEffect(() => {
    setLocalInput(nav.searchQuery);
    return cancelSearchDebounce;
  }, [nav.searchQuery, nav.searchSource, nav.view]);

  const activeCatalogPlugins = pluginsSnap.plugins.filter(
    (p) => p.kind === 'catalog' && p.installed && p.desiredEnabled && p.state === 'ready'
  );
  const selectedSearchPlugin =
    nav.searchSource === 'all' ? undefined : activeCatalogPlugins.find((p) => p.id === nav.searchSource);
  const searchSourceVisual = getCatalogSourceVisual(selectedSearchPlugin);
  const activeSource = sourcesSnap.sources.find((s) => s.active && s.supportedInV1);
  const updateCount = pluginsSnap.plugins.filter((p) => p.installed && p.hasUpdate).length;
  const activeDownloads = storage.downloads.filter(({ status }) => status === 'queued' || status === 'downloading').length;

  const submitSearch = (query: string, source?: string) => {
    cancelSearchDebounce();
    nav.openSearch(query, source);
  };

  const handleInputChange = (val: string) => {
    setLocalInput(val);
    if (composing) return;
    cancelSearchDebounce();
    searchDebounceRef.current = setTimeout(() => submitSearch(val), 120);
  };

  const handleCompositionEnd = (val: string) => {
    setComposing(false);
    setLocalInput(val);
    submitSearch(val);
  };

  const handleClearSearch = (e: React.MouseEvent) => {
    e.stopPropagation();
    cancelSearchDebounce();
    setLocalInput('');
    nav.setSearchQuery('');
    ui.searchInputRef.current?.focus();
  };

  const handleSearchSourceMenu = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    const anchor = (e.currentTarget.closest('.sb-search') as HTMLElement | null) ?? e.currentTarget;
    const allVisual = getCatalogSourceVisual();
    const items = [
      {
        value: 'all',
        label: allVisual.label,
        leading: <CatalogSourceLogo visual={allVisual} size={18} />,
      },
      ...activeCatalogPlugins.map((p) => {
        const visual = getCatalogSourceVisual(p);
        return {
          value: p.id,
          label: visual.label,
          leading: <CatalogSourceLogo visual={visual} size={18} />,
        };
      }),
    ];
    ui.openSelectMenu(anchor, items, nav.searchSource, (chosen) => {
      if (nav.view === 'search' || localInput.trim()) {
        submitSearch(localInput, chosen);
      } else {
        nav.setSearchSource(chosen);
        const chosenPlugin = chosen === 'all' ? undefined : activeCatalogPlugins.find((p) => p.id === chosen);
        ui.showToast(`搜索范围已切换为：${getCatalogSourceVisual(chosenPlugin).label}`);
      }
    });
  };

  const handleCollapsedSearchClick = () => {
    if (ui.sidebarCollapsed) {
      ui.setSidebarCollapsed(false);
      setTimeout(() => {
        ui.searchInputRef.current?.focus();
      }, 140);
    }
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

  // Liquid spring active indicator inside .sb-scroll
  const positionActivePill = (instant = false) => {
    const container = scrollRef.current;
    const pill = pillRef.current;
    if (!container || !pill) return;
    const activeBtn = container.querySelector<HTMLElement>('.sb-item.active');
    if (!activeBtn) {
      pill.style.opacity = '0';
      return;
    }
    const cRect = container.getBoundingClientRect();
    const bRect = activeBtn.getBoundingClientRect();
    const top = bRect.top - cRect.top + container.scrollTop;
    const left = bRect.left - cRect.left;
    if (instant) pill.style.transition = 'none';
    pill.style.opacity = '1';
    pill.style.width = `${bRect.width}px`;
    pill.style.height = `${bRect.height}px`;
    pill.style.transform = `translate3d(${left}px, ${top}px, 0)`;
    if (instant) {
      void pill.offsetHeight;
      pill.style.transition = '';
    }
  };

  useLayoutEffect(() => {
    positionActivePill(false);
  }, [nav.view, nav.playlistId, ui.sidebarCollapsed]);

  useEffect(() => {
    const onResize = () => positionActivePill(true);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  return (
    <aside id="sidebar" className="sidebar lg-surface" aria-label="主导航">
      <div>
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
            onClick={() => void client.app.toggleMiniMode()}
            title="切换迷你模式"
            aria-label="切换迷你模式"
          />
          <button
            type="button"
            className="dot dot-g"
            onClick={() => ui.setFullPlay(!ui.fullPlay)}
            title="切换全屏播放"
            aria-label="切换全屏播放"
          />
        </div>

        <div className="sb-top">
          <div className="brand">
            <span className="brand-icon" aria-hidden="true">
              <img className="brand-logo-img" src="/assets/brand/logo.svg" alt="" />
            </span>
            <span className="brand-name">NoraMusic</span>
          </div>
          <button
            type="button"
            className="ic-btn sb-toggle-btn"
            onClick={ui.toggleSidebar}
            title="折叠或展开侧边栏"
            aria-label="折叠或展开侧边栏"
            style={{ width: 26, height: 26 }}
          >
            <svg
              width="15"
              height="15"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <rect x="3" y="4" width="18" height="16" rx="3" />
              <path d="M9 4v16" />
            </svg>
          </button>
        </div>

        <div
          className={`sb-search ${localInput ? 'has-val' : ''}`}
          onClick={handleCollapsedSearchClick}
          title="搜索歌曲、歌手或歌单"
        >
          <svg
            className="sb-search-ic"
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.85"
            strokeLinecap="round"
            strokeLinejoin="round"
            style={{ color: 'var(--text-3)' }}
            aria-hidden="true"
          >
            <circle cx="11" cy="11" r="7" />
            <path d="M20 20l-3.5-3.5" />
          </svg>
          <button
            id="search-src-btn"
            className={`sb-src-inline ${nav.searchSource !== 'all' ? 'filtered' : ''}`}
            type="button"
            onClick={handleSearchSourceMenu}
            title="切换搜索曲库"
            aria-label="筛选搜索曲库源"
          >
            <CatalogSourceLogo visual={searchSourceVisual} size={16} />
            <span className="sb-src-inline-label">{searchSourceVisual.label}</span>
            <ChevDownIcon size={10} />
          </button>
          <span className="sb-src-divider" aria-hidden="true" />
          <input
            ref={ui.searchInputRef}
            id="q-input"
            type="text"
            placeholder="搜索"
            aria-label="搜索歌曲、歌手或歌单"
            value={localInput}
            onCompositionStart={() => { cancelSearchDebounce(); setComposing(true); }}
            onCompositionEnd={(e) => handleCompositionEnd(e.currentTarget.value)}
            onChange={(e) => handleInputChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !composing) {
                submitSearch(localInput);
              } else if (e.key === 'Escape') {
                cancelSearchDebounce();
                setLocalInput('');
                nav.setSearchQuery('');
                e.currentTarget.blur();
              }
            }}
          />
          {localInput && (
            <button
              id="q-clear-btn"
              className="sb-clear-btn"
              type="button"
              style={{ display: 'inline-flex' }}
              onClick={handleClearSearch}
              title="清空搜索"
              aria-label="清空搜索"
            >
              <CloseIcon size={10} />
            </button>
          )}
        </div>
      </div>

      <div
        ref={scrollRef}
        className="sb-scroll"
        style={{ position: 'relative' }}
        onScroll={() => positionActivePill(true)}
      >
        <div ref={pillRef} className="sb-active-pill" aria-hidden="true" />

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
            title="所有歌单"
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
              <span className="sb-text">所有歌单</span>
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
        {library.playlists.some((playlist) => playlist.custom) && (
          <div className="sb-group">
            <div className="sb-label">自建歌单</div>
            {library.playlists.filter((playlist) => playlist.custom).map((playlist) => (
              <button
                key={playlist.id}
                type="button"
                className={`sb-item ${nav.view === 'playlist_detail' && nav.playlistId === playlist.id ? 'active' : ''}`}
                title={playlist.name}
                aria-label={playlist.name}
                onClick={() => nav.openPlaylist(playlist.id)}
                onContextMenu={(event) => ui.openPlaylistContextMenu(event, playlist)}
                onKeyDown={(event) => {
                  if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) ui.openPlaylistContextMenu(event, playlist);
                }}
              >
                <span className="sb-left">
                  <img className="sb-playlist-cover" src={playlist.artwork.url} alt="" />
                  <span className="sb-text">{playlist.name}</span>
                </span>
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="sb-footer">
        <button
          type="button"
          className="sb-src-meta"
          onClick={() => nav.openSettingsTab('sources')}
          title="切换当前激活音源"
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
            <span className={`sb-src-dot ${activeSource ? 'live' : 'idle'}`} aria-hidden="true" />
            <span id="sb-live-txt" className="ellipsis">
              {activeSource ? activeSource.short : '未激活音源'}
            </span>
          </span>
          <ChevRightIcon size={12} />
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
