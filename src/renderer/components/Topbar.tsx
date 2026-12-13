import React, { useEffect, useRef, useState } from 'react';
import {
  useCapabilities,
  useDesktopClient,
  useDesktopSettings,
  useLibrarySnapshot,
  usePluginsSnapshot,
} from '../client';
import { useNavigation } from '../state/NavigationContext';
import { useCloud } from '../client/useCloud';
import { useUI } from '../state/UIContext';
import { AccountAvatar } from './AccountAvatar';
import { ChevDownIcon, ChevLeftIcon, ChevRightIcon, CloseIcon } from './Icons';
import { CatalogSourceLogo, getCatalogSourceVisual } from './CatalogSourceBadge';

export const Topbar: React.FC = () => {
  const client = useDesktopClient();
  const settings = useDesktopSettings();
  const library = useLibrarySnapshot();
  const pluginsSnap = usePluginsSnapshot();
  const nav = useNavigation();
  const cloud = useCloud();
  const capabilities = useCapabilities();
  const canSignIn = capabilities.cloudSync;
  const account = cloud.account;
  const accountName = account?.nickname || account?.email;
  const ui = useUI();

  const [composing, setComposing] = useState(false);
  const [localInput, setLocalInput] = useState(nav.searchQuery);
  const [sourceMenuOpen, setSourceMenuOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const searchDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const searchCapsuleRef = useRef<HTMLDivElement | null>(null);
  const accountWrapRef = useRef<HTMLDivElement | null>(null);

  const cancelSearchDebounce = () => {
    if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
    searchDebounceRef.current = null;
  };

  useEffect(() => {
    setLocalInput(nav.searchQuery);
    return cancelSearchDebounce;
  }, [nav.searchQuery, nav.searchSource, nav.view]);

  useEffect(() => {
    const viewport = document.getElementById('viewport');
    if (!viewport) return;
    const onScroll = () => setScrolled(viewport.scrollTop > 8);
    onScroll();
    viewport.addEventListener('scroll', onScroll, { passive: true });
    return () => viewport.removeEventListener('scroll', onScroll);
  }, [nav.view, nav.playlistId]);

  useEffect(() => {
    if (!sourceMenuOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!searchCapsuleRef.current?.contains(event.target as Node)) {
        setSourceMenuOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setSourceMenuOpen(false);
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [sourceMenuOpen]);

  useEffect(() => {
    const onShortcut = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        ui.searchInputRef.current?.focus();
        ui.searchInputRef.current?.select();
      }
    };
    window.addEventListener('keydown', onShortcut);
    return () => window.removeEventListener('keydown', onShortcut);
  }, [ui.searchInputRef]);

  useEffect(() => {
    if (!accountOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!accountWrapRef.current?.contains(event.target as Node)) {
        setAccountOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setAccountOpen(false);
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [accountOpen]);

  const activeCatalogPlugins = pluginsSnap.plugins.filter(
    (p) => p.kind === 'catalog' && p.installed && p.desiredEnabled && p.state === 'ready'
  );
  const requestedSourceId = nav.view === 'discover' ? nav.discoverPlugin : nav.searchSource;
  const searchingAll = nav.view === 'search' && nav.searchSource === 'all';
  const selectedPlugin =
    activeCatalogPlugins.find((p) => p.id === requestedSourceId) ?? activeCatalogPlugins[0];
  const effectiveSourceId = selectedPlugin?.id ?? '';
  const sourceVisual = searchingAll
    ? { label: '全部曲库', glyph: '全', color: 'var(--accent-vivid)' }
    : getCatalogSourceVisual(selectedPlugin);

  const submitSearch = (query: string, source?: string) => {
    cancelSearchDebounce();
    nav.openSearch(query, source ?? (searchingAll ? 'all' : effectiveSourceId));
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

  const handleSourceMenu = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    if (!activeCatalogPlugins.length) {
      ui.showToast('暂无已启用的曲库插件，请先前往插件中心安装或启用');
      nav.openSettingsTab('plugins', 'installed');
      return;
    }
    setSourceMenuOpen((open) => !open);
  };

  const handleSelectSource = (chosen: string) => {
    setSourceMenuOpen(false);
    nav.setSearchSource(chosen);
    nav.setDiscoverPlugin(chosen);
    if (nav.view === 'discover' && nav.homeRoute) {
      nav.go('discover');
    } else if (nav.view === 'search' || localInput.trim()) {
      submitSearch(localInput, chosen);
    } else {
      const chosenPlugin = activeCatalogPlugins.find((p) => p.id === chosen);
      ui.showToast(`当前曲库已切换为：${getCatalogSourceVisual(chosenPlugin).label}`);
    }
  };

  const handleSyncNow = async () => {
    if (syncing) return;
    setSyncing(true);
    try {
      const res = await client.cloud.sync();
      ui.showToast(res.ok ? '云端数据同步完成' : res.error.message);
    } finally {
      setSyncing(false);
      setAccountOpen(false);
    }
  };

  const handleSignOut = async () => {
    setAccountOpen(false);
    const res = await client.cloud.signOut();
    ui.showToast(res.ok ? '已退出当前账号' : res.error.message);
  };

  const handleClose = async () => {
    const res = await client.app.closeWindow();
    if (res.ok) {
      ui.showToast(
        res.data.hiddenToTray
          ? '窗口已最小化至系统托盘，音乐继续播放'
          : '正在保存播放状态并退出应用'
      );
    }
  };

  const syncStatusText = syncing || cloud.phase === 'syncing'
    ? '正在同步云端数据…'
    : cloud.error
      ? '同步异常，点击重试'
      : '歌单已云端同步';

  return (
    <header className={`topbar tb-grid${scrolled ? ' is-scrolled' : ''}`}>
      <div className="tb-cluster tb-left">
        <div className="glass-pill lg-surface tb-nav-pill">
          <button
            id="btn-back"
            type="button"
            className="ic-btn"
            disabled={!nav.canGoBack}
            onClick={nav.goBack}
            title="返回上一页"
            aria-label="返回上一页"
          >
            <ChevLeftIcon size={15} />
          </button>
          <button
            id="btn-forward"
            type="button"
            className="ic-btn"
            disabled={!nav.canGoForward}
            onClick={nav.goForward}
            title="前进下一页"
            aria-label="前进下一页"
          >
            <ChevRightIcon size={15} />
          </button>
        </div>
      </div>

      <div className="tb-cluster tb-center" id="topbar-context">
        <div
          ref={searchCapsuleRef}
          className={`tb-search-capsule ${localInput ? 'has-val' : ''} ${sourceMenuOpen ? 'menu-open' : ''}`}
        >
          <button
            id="search-src-btn"
            type="button"
            className={`tb-src-btn ${sourceMenuOpen ? 'open' : ''}`}
            onClick={handleSourceMenu}
            title="切换搜索平台"
            aria-label="切换搜索平台"
            aria-haspopup="listbox"
            aria-expanded={sourceMenuOpen}
          >
            <CatalogSourceLogo visual={sourceVisual} size={18} />
            <span className="tb-src-label">{sourceVisual.label}</span>
            <span className={`tb-src-chev ${sourceMenuOpen ? 'open' : ''}`} aria-hidden="true">
              <ChevDownIcon size={10} />
            </span>
          </button>

          <span className="tb-src-divider" aria-hidden="true" />

          <svg
            className="tb-search-ic"
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.9"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <circle cx="11" cy="11" r="7" />
            <path d="M20 20l-3.5-3.5" />
          </svg>

          <input
            ref={ui.searchInputRef}
            id="q-input"
            className="tb-search-input"
            type="text"
            placeholder={
              selectedPlugin
                ? `在「${sourceVisual.label}」中搜索歌曲、歌单、歌手...`
                : '请先安装并启用曲库插件...'
            }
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

          {localInput ? (
            <button
              id="q-clear-btn"
              className="tb-search-clear"
              type="button"
              onClick={handleClearSearch}
              title="清空搜索"
              aria-label="清空搜索"
            >
              <CloseIcon size={11} />
            </button>
          ) : (
            <kbd className="tb-search-kbd" aria-hidden="true">⌘K</kbd>
          )}

          {sourceMenuOpen && activeCatalogPlugins.length > 0 && (
            <div className="tb-src-menu" role="listbox" aria-label="切换曲库源">
              {activeCatalogPlugins.map((plugin) => {
                const visual = getCatalogSourceVisual(plugin);
                const isSelected = !searchingAll && plugin.id === effectiveSourceId;
                return (
                  <button
                    key={plugin.id}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    className={`tb-src-opt ${isSelected ? 'selected' : ''}`}
                    onClick={() => handleSelectSource(plugin.id)}
                  >
                    <span className="tb-src-opt-l">
                      <CatalogSourceLogo visual={visual} size={18} />
                      <span className="tb-src-opt-label ellipsis">{visual.label}</span>
                    </span>
                    {isSelected && (
                      <svg
                        className="tb-src-opt-check"
                        width="13"
                        height="13"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2.4"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <polyline points="20 6 9 17 4 12" />
                      </svg>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>

      <div className="tb-cluster tb-right">
        {capabilities.aiAssistant && settings.aiShowOrb && (
          <button
            id="ai-orb"
            type="button"
            className="tb-ai-btn"
            onClick={() => ui.openModal({ kind: 'aiAssistant' })}
            title="Nora AI 音乐助手"
            aria-label="打开 AI 音乐助手"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path d="M12 2.5l1.9 5.6L19.5 10l-5.6 1.9L12 17.5l-1.9-5.6L4.5 10l5.6-1.9L12 2.5z" />
              <path d="M18.6 15.2l.9 2.3 2.3.9-2.3.9-.9 2.3-.9-2.3-2.3-.9 2.3-.9.9-2.3z" opacity="0.78" />
            </svg>
            <span>AI 助手</span>
          </button>
        )}
        {canSignIn && (
          <div ref={accountWrapRef} className="tb-user-wrap">
            <button
              id="tb-login-btn"
              type="button"
              className={`tb-avatar-btn ${accountName ? 'logged' : ''}`}
              onClick={() => {
                if (accountName) setAccountOpen((open) => !open);
                else ui.openModal({ kind: 'login' });
              }}
              title={accountName ? accountName : '登录账号与云同步'}
              aria-label={accountName ? `${accountName} · 账号菜单` : '登录账号与云同步'}
              aria-expanded={accountName ? accountOpen : undefined}
              aria-haspopup={accountName ? 'menu' : undefined}
            >
              {account && accountName ? (
                <>
                  <AccountAvatar account={account} avatarUrl={cloud.avatarUrl} />
                  <span
                    className={`tb-avatar-status ${cloud.error ? 'error' : 'online'}`}
                    aria-hidden="true"
                  />
                </>
              ) : (
                <span className="tb-avatar-guest">
                  <svg
                    width="15"
                    height="15"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.9"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <circle cx="12" cy="8" r="4" />
                    <path d="M4 20c1.6-3.6 4.4-5 8-5s6.4 1.4 8 5" />
                  </svg>
                </span>
              )}
            </button>

            {account && accountName && accountOpen && (
              <div className="tb-user-popover" role="menu" aria-label="账号操作">
                <div className="tb-user-pop-head">
                  <AccountAvatar account={account} avatarUrl={cloud.avatarUrl} large />
                  <div className="tb-user-pop-info">
                    <div className="ellipsis tb-user-pop-name">{accountName}</div>
                    <div className={`tb-user-pop-sync ${cloud.error ? 'error' : ''}`}>
                      <span className="tb-sync-dot" aria-hidden="true" />
                      <span>{syncStatusText}</span>
                    </div>
                  </div>
                </div>
                <div className="tb-user-pop-list">
                  <button
                    type="button"
                    role="menuitem"
                    className="tb-user-pop-item"
                    onClick={() => {
                      setAccountOpen(false);
                      nav.openPlaylist('pl_fav');
                    }}
                  >
                    <span className="tb-user-pop-item-l">
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <circle cx="12" cy="8" r="4" />
                        <path d="M4 20c1.6-3.6 4.4-5 8-5s6.4 1.4 8 5" />
                      </svg>
                      <span>个人主页</span>
                    </span>
                    <span className="tb-user-pop-badge mono">{library.favoriteTrackIds.length} 喜爱</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="tb-user-pop-item"
                    disabled={syncing}
                    onClick={() => void handleSyncNow()}
                  >
                    <span className="tb-user-pop-item-l">
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="M21 12a9 9 0 1 1-2.64-6.36" />
                        <polyline points="21 3 21 9 15 9" />
                      </svg>
                      <span>{syncing ? '同步中…' : '立即同步数据'}</span>
                    </span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="tb-user-pop-item"
                    onClick={() => {
                      setAccountOpen(false);
                      ui.openModal({ kind: 'login' });
                    }}
                  >
                    <span className="tb-user-pop-item-l">
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="M12 20h9" />
                        <path d="M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z" />
                      </svg>
                      <span>云同步与账号设置</span>
                    </span>
                  </button>
                  <div className="tb-user-pop-sep" />
                  <button
                    type="button"
                    role="menuitem"
                    className="tb-user-pop-item danger"
                    onClick={() => void handleSignOut()}
                  >
                    <span className="tb-user-pop-item-l">
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
                        <polyline points="16 17 21 12 16 7" />
                        <line x1="21" y1="12" x2="9" y2="12" />
                      </svg>
                      <span>退出登录</span>
                    </span>
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {settings.osStyle === 'windows' && (
          <div className="win-ctrls lg-surface" role="group" aria-label="窗口控制">
            <button
              type="button"
              className="w-btn"
              onClick={() => void client.app.minimize()}
              title="最小化"
              aria-label="最小化"
            >
              <svg width="11" height="11" viewBox="0 0 12 12">
                <path d="M2 6h8" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
              </svg>
            </button>
            <button
              type="button"
              className="w-btn"
              onClick={() => void client.app.toggleMaximize()}
              title="最大化或还原"
              aria-label="最大化"
            >
              <svg width="10" height="10" viewBox="0 0 12 12">
                <rect x="2" y="2" width="8" height="8" rx="1.2" fill="none" stroke="currentColor" strokeWidth="1.4" />
              </svg>
            </button>
            <button
              type="button"
              className="w-btn close"
              onClick={handleClose}
              title="关闭"
              aria-label="关闭"
            >
              <svg width="10" height="10" viewBox="0 0 12 12">
                <path d="M2.5 2.5l7 7M9.5 2.5l-7 7" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
              </svg>
            </button>
          </div>
        )}
      </div>
    </header>
  );
};
