import React, { useEffect, useRef } from 'react';
import { acceleratorFromEvent, normalizeAccelerator, RESERVED_SHORTCUTS } from '../shared/shortcuts';
import type { WindowRole } from '../shared';
import {
  DesktopProvider,
  useCapabilities,
  useDesktopClient,
  useDesktopSettings,
  useLibrarySnapshot,
  usePlaybackPosition,
  usePlayerSnapshot,
  useWindowState,
} from './client';
import { usePagePreload } from './client/pagePreload';
import { NavigationProvider, useNavigation } from './state/NavigationContext';
import { UIProvider, useUI } from './state/UIContext';
import { StorageProvider } from './client/useStorage';
import { TogetherProvider } from './client/useTogether';
import { Sidebar } from './components/Sidebar';
import { Topbar } from './components/Topbar';
import { PlayerDock } from './components/PlayerDock';
import { QueueDrawer } from './components/QueueDrawer';
import { FullPlay } from './components/FullPlay';
import { MiniWindow } from './components/MiniWindow';
import { DesktopLyric } from './components/DesktopLyric';
import { ContextMenu } from './components/ContextMenu';
import { GlassSelectMenu } from './components/GlassSelectMenu';
import { ModalShell } from './components/ModalShell';
import { DropOverlay } from './components/DropOverlay';
import { LaunchSplash } from './components/LaunchSplash';
import { Toast } from './components/Toast';
import { DiscoverPage } from './pages/DiscoverPage';
import { SearchPage } from './pages/SearchPage';
import { PlaylistDetailPage } from './pages/PlaylistDetailPage';
import { MyPlaylistsPage } from './pages/MyPlaylistsPage';
import { RecentPage } from './pages/RecentPage';
import { LocalLibraryPage } from './pages/LocalLibraryPage';
import { TogetherPage } from './pages/TogetherPage';
import { SettingsPage } from './pages/SettingsPage';
import type { DesktopClient } from '../shared';

function isTextInputElement(el: Element | null): boolean {
  if (!el) return false;
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return true;
  if (el instanceof HTMLInputElement) {
    const nonText = new Set(['range', 'checkbox', 'radio', 'button', 'submit', 'color']);
    return !nonText.has(el.type);
  }
  return (el as HTMLElement).isContentEditable === true;
}

const LiquidRefractFilter: React.FC = () => (
  <svg
    width="0"
    height="0"
    style={{ position: 'fixed', pointerEvents: 'none', opacity: 0 }}
    aria-hidden="true"
  >
    <defs>
      <filter
        id="lg-refract"
        x="-10%"
        y="-10%"
        width="120%"
        height="120%"
        colorInterpolationFilters="sRGB"
      >
        <feTurbulence
          type="fractalNoise"
          baseFrequency="0.012 0.018"
          numOctaves="2"
          seed="7"
          result="noise"
        />
        <feGaussianBlur in="noise" stdDeviation="3" result="softNoise" />
        <feDisplacementMap
          id="lg-disp-map"
          in="SourceGraphic"
          in2="softNoise"
          scale="6"
          xChannelSelector="R"
          yChannelSelector="G"
        />
      </filter>
    </defs>
  </svg>
);

const MainShell: React.FC = () => {
  const client = useDesktopClient();
  const settings = useDesktopSettings();
  const player = usePlayerSnapshot();
  const position = usePlaybackPosition();
  const library = useLibrarySnapshot();
  const winState = useWindowState();
  const nav = useNavigation();
  usePagePreload(nav.discoverPlugin, nav.view === 'discover' ? nav.discoverTab : '');
  const capabilities = useCapabilities();
  const ui = useUI();

  const viewportRef = useRef<HTMLElement | null>(null);
  const dragDepthRef = useRef(0);

  // Sync custom global background & sidebar translucency CSS variables
  useEffect(() => {
    const winEl = document.getElementById('main-window');
    if (!winEl) return;
    winEl.classList.toggle('has-global-bg', settings.bgEnabled);
    if (settings.bgEnabled) {
      const hex = settings.bgSbColor;
      let rgb = '247, 247, 249';
      if (hex && /^#[0-9a-f]{6}$/i.test(hex)) {
        rgb = `${parseInt(hex.slice(1, 3), 16)}, ${parseInt(hex.slice(3, 5), 16)}, ${parseInt(hex.slice(5, 7), 16)}`;
      } else if (document.documentElement.dataset.theme === 'dark') {
        rgb = '24, 24, 28';
      }
      const alpha = Math.max(0, Math.min(1, settings.bgSbOpacity / 100));
      winEl.style.setProperty('--sb-custom-bg', `rgba(${rgb}, ${alpha.toFixed(2)})`);
      winEl.style.setProperty('--sb-custom-blur', `blur(${settings.bgSbBlur}px)`);
    } else {
      winEl.style.removeProperty('--sb-custom-bg');
      winEl.style.removeProperty('--sb-custom-blur');
    }
  }, [settings.bgEnabled, settings.bgSbColor, settings.bgSbOpacity, settings.bgSbBlur, settings.themeMode]);

  // Restore saved scroll position when view/tab changes
  useEffect(() => {
    const vp = viewportRef.current;
    if (!vp) return;
    vp.scrollTop = nav.getSavedScrollTop();
  }, [nav.view, nav.playlistId, nav.discoverTab, nav.homeRoute, nav.settingsTab, nav.localTab, nav.getSavedScrollTop]);

  // Optical Liquid Glass pointer sheen tracking
  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const target = (e.target as HTMLElement | null)?.closest<HTMLElement>('.lg-surface');
      if (!target) return;
      const rect = target.getBoundingClientRect();
      target.style.setProperty('--gx', `${e.clientX - rect.left}px`);
      target.style.setProperty('--gy', `${e.clientY - rect.top}px`);
    };
    window.addEventListener('pointermove', onMove, { passive: true });
    return () => window.removeEventListener('pointermove', onMove);
  }, []);

  // Global keyboard handler (layered Esc, Cmd/Ctrl+K, Space, Arrows, F, global shortcuts, shortcut recorder)
  useEffect(() => {
    const runGlobalAction = async (actionId: string) => {
      switch (actionId) {
        case 'play_pause':
          await client.player.togglePlay();
          break;
        case 'prev':
          await client.player.previous();
          break;
        case 'next':
          await client.player.next();
          break;
        case 'seek_back':
          if (player.playId && position.seekable) {
            await client.player.seek({
              playId: player.playId,
              positionMs: Math.max(0, position.positionMs - 5000),
            });
          }
          break;
        case 'seek_fwd':
          if (player.playId && position.seekable) {
            await client.player.seek({
              playId: player.playId,
              positionMs: position.positionMs + 5000,
            });
          }
          break;
        case 'dlyric':
          await client.app.toggleDesktopLyric();
          break;
        case 'vol_down':
          await client.player.setVolume({ volume: Math.max(0, player.volume - 5) });
          break;
        case 'vol_up':
          await client.player.setVolume({ volume: Math.min(100, player.volume + 5) });
          break;
        case 'mode_seq':
          await client.player.setMode({ mode: 'sequential' });
          ui.showToast('顺序播放');
          break;
        case 'mode_shuf':
          await client.player.setMode({ mode: 'shuffle' });
          ui.showToast('随机播放');
          break;
        case 'mode_loop':
          await client.player.setMode({
            mode: player.mode === 'repeatOne' ? 'sequential' : 'repeatOne',
          });
          ui.showToast(player.mode === 'repeatOne' ? '顺序播放' : '单曲循环');
          break;
        case 'fav':
          if (player.track) {
            const isFav = library.favoriteTrackIds.includes(player.track.id);
            await client.library.setFavorite({ key: player.track.key, favorite: !isFav });
            ui.showToast(!isFav ? '已添加到「喜爱的歌曲」' : '已取消喜爱');
          }
          break;
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      // 1. Shortcut recording mode
      if (ui.recordingShortcutId) {
        e.preventDefault();
        if (e.key === 'Escape') {
          ui.setRecordingShortcutId(null);
          return;
        }
        const mac = winState.platform === 'macos' || (!client.isElectron && /mac/i.test(navigator.userAgent));
        const combo = acceleratorFromEvent(e, mac);
        if (!combo) return;
        if (RESERVED_SHORTCUTS.has(combo) || settings.globalShortcuts.some((sc) => sc.id !== ui.recordingShortcutId && normalizeAccelerator(sc.keys, mac) === combo)) {
          ui.showToast('该组合键已被使用，请选择其他组合。');
          return;
        }
        const next = settings.globalShortcuts.map((sc) => sc.id === ui.recordingShortcutId ? { ...sc, keys: combo } : sc);
        void client.settings.patch({ globalShortcuts: next }).then((result) => {
          if (result.ok) ui.setRecordingShortcutId(null);
          else ui.showToast(result.error.message);
        });
        return;
      }

      // 2. Cmd/Ctrl + K always focuses search & restores main window
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        void client.app.showMainWindow();
        ui.focusSearchInput();
        return;
      }

      // 3. Alt+O switches A/B output devices when no modal is open
      if (e.altKey && !e.ctrlKey && !e.metaKey && (e.code === 'KeyO' || e.key.toLowerCase() === 'o') && !e.repeat && !e.shiftKey && !ui.modal && !isTextInputElement(document.activeElement)) {
        e.preventDefault();
        void client.audio.toggleAB().then((result) => {
          ui.showToast(result.ok ? `已切换至设备 ${result.data.active}：${result.data.device}` : result.error.message);
        });
        return;
      }

      // 4. Ctrl+Alt+U unlocks desktop lyric
      if (e.ctrlKey && e.altKey && e.key.toLowerCase() === 'u') {
        e.preventDefault();
        if (winState.desktopLyricLocked) {
          void client.app.setDesktopLyricLocked(false);
          ui.showToast('已通过快捷键解锁桌面歌词');
        }
        return;
      }

      // 4. Layered Esc priority
      if (e.key === 'Escape') {
        if (ui.splashVisible) {
          ui.dismissSplash();
          return;
        }
        if (ui.contextMenu || ui.selectMenu) {
          ui.contextMenu?.trigger.focus({ preventScroll: true });
          ui.closeFloatingMenus(true);
          return;
        }
        if (ui.modal) {
          ui.closeModal();
          return;
        }
        if (ui.fullPlay) {
          ui.setFullPlay(false);
          return;
        }
        if (ui.queueOpen) {
          ui.setQueueOpen(false);
          return;
        }
      }

      if (ui.modal) return;

      // 5. Global shortcut bindings (when enabled)
      if (!client.isElectron && settings.globalKeysEnabled) {
        const mac = /mac/i.test(navigator.userAgent);
        const combo = acceleratorFromEvent(e, mac);
        if (combo) {
          const matched = settings.globalShortcuts.find((sc) => normalizeAccelerator(sc.keys, mac) === combo);
          if (matched) {
            e.preventDefault();
            void runGlobalAction(matched.id);
            return;
          }
        }
      }

      const activeEl = document.activeElement;
      if (isTextInputElement(activeEl)) return;

      const isRange = activeEl instanceof HTMLInputElement && activeEl.type === 'range';
      const isSwitchOrCheckbox =
        activeEl?.getAttribute('role') === 'switch' ||
        (activeEl instanceof HTMLInputElement && activeEl.type === 'checkbox');

      if (e.key === ' ' && !isSwitchOrCheckbox && !(activeEl instanceof HTMLButtonElement)) {
        e.preventDefault();
        void client.player.togglePlay();
        return;
      }

      if (isRange) return;

      if (e.key === 'ArrowUp') {
        e.preventDefault();
        void client.player.setVolume({ volume: Math.min(100, player.volume + 5) });
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        void client.player.setVolume({ volume: Math.max(0, player.volume - 5) });
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        if (player.playId && position.seekable) {
          void client.player.seek({
            playId: player.playId,
            positionMs: Math.max(0, position.positionMs - 5000),
          });
        }
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        if (player.playId && position.seekable) {
          void client.player.seek({
            playId: player.playId,
            positionMs: position.positionMs + 5000,
          });
        }
      } else if (e.key.toLowerCase() === 'f' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        ui.setFullPlay(!ui.fullPlay);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [client, settings, player, position, library, winState, ui]);

  const handleDragEnter = (e: React.DragEvent) => {
    e.preventDefault();
    dragDepthRef.current += 1;
    ui.setDragOverlayVisible(true);
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) ui.setDragOverlayVisible(false);
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    dragDepthRef.current = 0;
    ui.setDragOverlayVisible(false);
    const file = e.dataTransfer?.files?.[0];
    if (!file) return;
    const res = await client.plugins.preflightImport({ fileName: file.name });
    if (res.ok) {
      ui.openModal({ kind: 'pluginImportPreflight', preflight: res.data });
    } else {
      ui.showToast(res.error.message);
    }
  };

  const renderPage = () => {
    switch (nav.view) {
      case 'discover':
        return <DiscoverPage />;
      case 'search':
        return <SearchPage />;
      case 'playlist_detail':
        return <PlaylistDetailPage />;
      case 'my_playlists':
        return <MyPlaylistsPage />;
      case 'recent':
        return <RecentPage />;
      case 'local':
        return <LocalLibraryPage />;
      case 'together':
        return <TogetherPage />;
      case 'settings':
        return <SettingsPage />;
      default:
        return <DiscoverPage />;
    }
  };

  return (
    <div
      className="app-desktop-root"
      onClick={() => ui.closeFloatingMenus(false)}
    >
      <LiquidRefractFilter />
      <div
        id="main-window"
        className={`window ${ui.sidebarCollapsed ? 'sidebar-collapsed' : ''} ${
          settings.bgEnabled ? 'has-global-bg' : ''
        }`}
        onDragEnter={handleDragEnter}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={(e) => void handleDrop(e)}
      >
        <div
          id="global-bg-layer"
          className={`global-bg-layer ${settings.bgEnabled ? 'on' : ''}`}
          aria-hidden="true"
        >
          {settings.bgEnabled &&
            (settings.bgIsVideo ? (
              <video
                src={settings.bgSrc}
                autoPlay
                loop
                muted
                playsInline
                style={{
                  width: '100%',
                  height: '100%',
                  objectFit: 'cover',
                  opacity: settings.bgOpacity / 100,
                  filter: `blur(${settings.bgBlur}px) brightness(${settings.bgBrightness}%)`,
                  transform: 'scale(1.06)',
                }}
              />
            ) : (
              <img
                src={settings.bgSrc}
                alt=""
                style={{
                  width: '100%',
                  height: '100%',
                  objectFit: 'cover',
                  opacity: settings.bgOpacity / 100,
                  filter: `blur(${settings.bgBlur}px) brightness(${settings.bgBrightness}%)`,
                  transform: 'scale(1.06)',
                }}
              />
            ))}
        </div>

        <LaunchSplash />

        <main
          ref={viewportRef}
          id="viewport"
          className="viewport"
          onScroll={(e) => nav.saveScrollTop(e.currentTarget.scrollTop)}
        >
          {renderPage()}
        </main>
        <div className="scroll-edge-top" aria-hidden="true" />
        <div className="scroll-edge-bottom" aria-hidden="true" />

        <Sidebar />
        <Topbar />
        <PlayerDock />
        <QueueDrawer />
        {capabilities.aiAssistant && settings.aiShowOrb && (
          <button
            id="ai-orb"
            type="button"
            className="ai-orb"
            onClick={() => ui.openModal({ kind: 'aiAssistant' })}
            title="Nora AI 音乐助手"
            aria-label="打开 AI 音乐助手"
          >
            <svg width="21" height="21" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <defs>
                <linearGradient id="aiOrbGrad" x1="4" y1="4" x2="20" y2="20" gradientUnits="userSpaceOnUse">
                  <stop offset="0%" stopColor="#ff6b8b" />
                  <stop offset="52%" stopColor="var(--accent-vivid)" />
                  <stop offset="100%" stopColor="#a78bfa" />
                </linearGradient>
              </defs>
              <path
                d="M10.5 5.3 Q11.4 11.6 17.7 12.5 Q11.4 13.4 10.5 19.7 Q9.6 13.4 3.3 12.5 Q9.6 11.6 10.5 5.3 Z"
                fill="url(#aiOrbGrad)"
              />
              <path
                d="M18.2 3.6 Q18.55 5.85 20.8 6.2 Q18.55 6.55 18.2 8.8 Q17.85 6.55 15.6 6.2 Q17.85 5.85 18.2 3.6 Z"
                fill="url(#aiOrbGrad)"
                opacity="0.88"
              />
            </svg>
          </button>
        )}
        <FullPlay />
        <DropOverlay />
        <ModalShell />
      </div>

      <MiniWindow />
      {!winState.isElectron && <DesktopLyric />}
      <ContextMenu />
      <GlassSelectMenu />
      <Toast />
    </div>
  );
};

export interface AppProps {
  client?: DesktopClient;
  role?: WindowRole;
}

export const App: React.FC<AppProps> = ({ client, role = 'main' }) => {
  return (
    <DesktopProvider client={client} role={role}>
      <NavigationProvider>
        <UIProvider>
          {role === 'mini' ? (
            <div className="standalone-role-root">
              <LiquidRefractFilter />
              <MiniWindow standalone />
            </div>
          ) : role === 'lyric' ? (
            <div className="standalone-role-root">
              <LiquidRefractFilter />
              <DesktopLyric standalone />
            </div>
          ) : (
            <StorageProvider><TogetherProvider><MainShell /></TogetherProvider></StorageProvider>
          )}
        </UIProvider>
      </NavigationProvider>
    </DesktopProvider>
  );
};
