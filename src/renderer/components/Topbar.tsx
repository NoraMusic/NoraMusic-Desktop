import React, { useEffect, useMemo } from 'react';
import type { DiscoverSection } from '../../shared';
import { useDesktopClient, useDesktopSettings, usePluginsSnapshot } from '../client';
import { useNavigation } from '../state/NavigationContext';
import { usePreferences } from '../state/PreferencesContext';
import { useUI } from '../state/UIContext';
import { ChevLeftIcon, ChevRightIcon } from './Icons';

const DISCOVER_TABS: Array<{ id: DiscoverSection; label: string }> = [
  { id: 'recommend', label: '主页' },
  { id: 'ranks', label: '排行榜' },
  { id: 'playlists', label: '歌单' },
];

export const Topbar: React.FC = () => {
  const client = useDesktopClient();
  const settings = useDesktopSettings();
  const pluginsSnap = usePluginsSnapshot();
  const nav = useNavigation();
  const { prefs } = usePreferences();
  const ui = useUI();

  const visibleDiscoverTabs = useMemo(() => {
    const activeCatalogs = pluginsSnap.plugins.filter(
      (p) => p.kind === 'catalog' && p.installed && p.desiredEnabled && p.state === 'ready'
    );
    const scopedCatalogs =
      nav.discoverPlugin === 'all'
        ? activeCatalogs
        : activeCatalogs.filter((p) => p.id === nav.discoverPlugin);
    if (scopedCatalogs.length === 0) return [];
    const supported = new Set<DiscoverSection>();
    for (const p of scopedCatalogs) {
      const sections: DiscoverSection[] =
        p.discoverSections && p.discoverSections.length > 0
          ? p.discoverSections
          : ['recommend', 'ranks', 'playlists'];
      for (const s of sections) supported.add(s);
    }
    return DISCOVER_TABS.filter((t) => supported.has(t.id));
  }, [pluginsSnap.plugins, nav.discoverPlugin]);

  useEffect(() => {
    if (
      nav.view === 'discover' &&
      visibleDiscoverTabs.length > 0 &&
      !visibleDiscoverTabs.some((t) => t.id === nav.discoverTab)
    ) {
      nav.setDiscoverTab(visibleDiscoverTabs[0].id);
    }
  }, [nav, visibleDiscoverTabs]);

  const activeDiscoverIdx = Math.max(
    0,
    visibleDiscoverTabs.findIndex((t) => t.id === nav.discoverTab)
  );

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

  return (
    <header className="topbar">
      <div className="tb-cluster">
        <div className="glass-pill lg-surface">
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

      <div className="tb-cluster" id="topbar-context">
        {nav.view === 'discover' && visibleDiscoverTabs.length > 0 && (
          <div
            className="top-seg lg-surface"
            role="tablist"
            aria-label="探索分类"
            style={
              {
                '--tab-count': visibleDiscoverTabs.length,
                '--tab-idx': activeDiscoverIdx,
              } as React.CSSProperties
            }
          >
            <span className="top-seg-droplet" aria-hidden="true" />
            {visibleDiscoverTabs.map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={nav.discoverTab === t.id}
                className={`top-seg-btn ${nav.discoverTab === t.id ? 'active' : ''}`}
                onClick={() => nav.setDiscoverTab(t.id)}
              >
                {t.label}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="tb-cluster">
        <div className="glass-pill lg-surface">
          <button
            type="button"
            className="ic-btn"
            onClick={() => void client.app.toggleMiniMode()}
            title="切换迷你播放器"
            aria-label="切换迷你播放器"
          >
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <rect x="3" y="4" width="18" height="16" rx="2.5" />
              <rect x="12" y="12" width="7" height="5" rx="1" fill="currentColor" />
            </svg>
          </button>
          <button
            type="button"
            className="ic-btn"
            onClick={() => ui.openModal({ kind: 'recognize' })}
            title="听歌识曲"
            aria-label="听歌识曲"
          >
            <svg
              width="15"
              height="15"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3z" />
              <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
              <line x1="12" y1="19" x2="12" y2="22" />
            </svg>
          </button>
          <button
            id="tb-login-btn"
            type="button"
            className={`tb-login-btn ${prefs.loggedIn ? 'logged' : ''}`}
            onClick={() => ui.openModal({ kind: 'login' })}
            title="登录账号与云同步"
            aria-label="本地资料库与云同步状态"
          >
            {prefs.loggedIn ? (
              <span className="avatar-dot">{prefs.userName.slice(0, 1).toUpperCase()}</span>
            ) : (
              <span style={{ display: 'inline-flex', alignItems: 'center' }}>
                <svg
                  width="13"
                  height="13"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <circle cx="12" cy="8" r="4" />
                  <path d="M4 20c1.6-3.6 4.4-5 8-5s6.4 1.4 8 5" />
                </svg>
              </span>
            )}
            <span>{prefs.loggedIn ? prefs.userName : '登录'}</span>
          </button>
        </div>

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
