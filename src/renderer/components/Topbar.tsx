import React from 'react';
import type { DiscoverSection } from '../../shared';
import { useCapabilities, useDesktopClient, useDesktopSettings } from '../client';
import { useNavigation } from '../state/NavigationContext';
import { useUI } from '../state/UIContext';
import { ChevLeftIcon, ChevRightIcon } from './Icons';

const DISCOVER_TABS: Array<{ id: DiscoverSection; label: string }> = [
  { id: 'recommend', label: '主页' },
  { id: 'ranks', label: '排行榜' },
  { id: 'playlists', label: '歌单' },
];

export const Topbar: React.FC = () => {
  const client = useDesktopClient();
  const capabilities = useCapabilities();
  const settings = useDesktopSettings();
  const nav = useNavigation();
  const ui = useUI();

  const activeDiscoverIdx = Math.max(
    0,
    DISCOVER_TABS.findIndex((t) => t.id === nav.discoverTab)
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
        {nav.view === 'discover' && (
          <div
            className="top-seg lg-surface"
            role="tablist"
            aria-label="探索分类"
            style={
              {
                '--tab-count': 3,
                '--tab-idx': activeDiscoverIdx,
              } as React.CSSProperties
            }
          >
            <span className="top-seg-droplet" aria-hidden="true" />
            {DISCOVER_TABS.map((t) => (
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
            onClick={() => {
              if (capabilities.recognize) {
                ui.showToast('正在启动听歌识曲');
              } else {
                ui.openModal({
                  kind: 'capabilityNotice',
                  title: '听歌识曲 · 后续迭代能力',
                  description:
                    '听歌识曲与麦克风音频指纹识别规划于第三轮桌面扩展接入。你可以通过左侧搜索框或已启用的曲库插件快速检索曲目。',
                });
              }
            }}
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
            className="tb-login-btn"
            onClick={() => {
              if (capabilities.cloudSync) {
                nav.openSettingsTab('cloud');
              } else {
                ui.openModal({
                  kind: 'capabilityNotice',
                  title: '本地优先模式 · 云同步规划中',
                  description:
                    '首版采用单机本地优先存储，你的收藏、自建歌单、本地目录、插件与音源状态均安全保存在本机。账号登录与移动端云同步将按第三轮规划接入。',
                });
              }
            }}
            title="本地资料库与云同步状态"
            aria-label="本地资料库与云同步状态"
          >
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
            <span>{capabilities.cloudSync ? '登录' : '本地模式'}</span>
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
