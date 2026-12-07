import React, { useEffect, useRef } from 'react';
import type { WindowRole } from '../shared';
import {
  DesktopProvider,
  useDesktopClient,
  useDesktopSettings,
  useLibrarySnapshot,
  usePlaybackPosition,
  usePlayerSnapshot,
  useWindowState,
} from './client';
import { NavigationProvider, useNavigation } from './state/NavigationContext';
import { UIProvider, useUI } from './state/UIContext';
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
import { SettingsPage } from './pages/SettingsPage';
import type { DesktopClient } from '../shared';

function buildKeyCombo(e: KeyboardEvent): string | null {
  const ignore = new Set(['Control', 'Shift', 'Alt', 'Meta']);
  if (ignore.has(e.key)) return null;
  const parts: string[] = [];
  if (e.ctrlKey) parts.push('Ctrl');
  if (e.metaKey) parts.push('Cmd');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey) parts.push('Shift');
  const keyMap: Record<string, string> = {
    ArrowLeft: 'Left',
    ArrowRight: 'Right',
    ArrowUp: 'Up',
    ArrowDown: 'Down',
    ' ': 'Space',
  };
  const k = keyMap[e.key] || (e.key.length === 1 ? e.key.toUpperCase() : e.key);
  parts.push(k);
  return parts.join('+');
}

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
  const ui = useUI();

  const viewportRef = useRef<HTMLElement | null>(null);
  const dragDepthRef = useRef(0);

  // Restore saved scroll position when view/tab changes
  useEffect(() => {
    const vp = viewportRef.current;
    if (!vp) return;
    vp.scrollTop = nav.getSavedScrollTop();
  }, [nav.view, nav.playlistId, nav.discoverTab, nav.settingsTab, nav.localTab]);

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
      // 1. Shortcut recording mode
      if (ui.recordingShortcutId) {
        e.preventDefault();
        if (e.key === 'Escape') {
          ui.setRecordingShortcutId(null);
          return;
        }
        const combo = buildKeyCombo(e);
        if (!combo) return;
        const next = settings.globalShortcuts.map((sc) => {
          if (sc.id === ui.recordingShortcutId) return { ...sc, keys: combo };
          if (sc.keys === combo) return { ...sc, keys: '' };
          return sc;
        });
        void client.settings.patch({ globalShortcuts: next });
        ui.setRecordingShortcutId(null);
        ui.showToast(`快捷键已更新为 ${combo}`);
        return;
      }

      // 2. Cmd/Ctrl + K always focuses search & restores main window
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        void client.app.showMainWindow();
        ui.focusSearchInput();
        return;
      }

      // 3. Ctrl+Alt+U unlocks desktop lyric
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
      if (settings.globalKeysEnabled && (e.ctrlKey || e.altKey || e.metaKey)) {
        const combo = buildKeyCombo(e);
        if (combo) {
          const matched = settings.globalShortcuts.find((sc) => sc.keys === combo);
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
        className={`window ${ui.sidebarCollapsed ? 'sidebar-collapsed' : ''}`}
        onDragEnter={handleDragEnter}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={(e) => void handleDrop(e)}
      >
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
        <FullPlay />
        <DropOverlay />
        <ModalShell />
      </div>

      <MiniWindow />
      <DesktopLyric />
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

export const App: React.FC<AppProps> = ({ client, role }) => {
  const resolvedRole: WindowRole =
    role ||
    (typeof window !== 'undefined'
      ? ((new URLSearchParams(window.location.search).get('role') as WindowRole | null) || 'main')
      : 'main');

  return (
    <DesktopProvider client={client} role={resolvedRole}>
      <NavigationProvider>
        <UIProvider>
          {resolvedRole === 'mini' ? (
            <div className="standalone-role-root">
              <LiquidRefractFilter />
              <MiniWindow standalone />
            </div>
          ) : resolvedRole === 'lyric' ? (
            <div className="standalone-role-root">
              <LiquidRefractFilter />
              <DesktopLyric standalone />
            </div>
          ) : (
            <MainShell />
          )}
        </UIProvider>
      </NavigationProvider>
    </DesktopProvider>
  );
};
