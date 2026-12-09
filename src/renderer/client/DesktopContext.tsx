import { migrateLegacyPreferences } from './migrateLegacyPreferences';
import React, { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AppCapabilities,
  BootstrapSnapshot,
  CatalogSearchState,
  DesktopClient,
  DesktopSettings,
  LibrarySnapshot,
  LyricTimeline,
  PlaybackPositionEvent,
  PlayerSnapshot,
  PluginsSnapshot,
  QueueSnapshot,
  SourcesSnapshot,
  TopicName,
  WindowRole,
  WindowStateSnapshot,
} from '../../shared';
import { MemoryDesktopClient } from './MemoryDesktopClient';
import { PreloadDesktopClient } from './PreloadDesktopClient';
import { ACCENTS } from '../data/seed';

export function createDesktopClient(role: WindowRole = 'main'): DesktopClient {
  if (typeof window !== 'undefined' && window.noraDesktop) {
    return new PreloadDesktopClient(window.noraDesktop);
  }
  return new MemoryDesktopClient({ role });
}

// Separate granular contexts so 4Hz playback position updates never re-render search inputs,
// settings forms, plugin cards, or vinyl disc spin animations.
const ClientCtx = createContext<DesktopClient | null>(null);
const CapabilitiesCtx = createContext<AppCapabilities | null>(null);
const WindowStateCtx = createContext<WindowStateSnapshot | null>(null);
const PlayerCtx = createContext<PlayerSnapshot | null>(null);
const PositionCtx = createContext<PlaybackPositionEvent | null>(null);
const QueueCtx = createContext<QueueSnapshot | null>(null);
const LyricsCtx = createContext<LyricTimeline | null>(null);
const LibraryCtx = createContext<LibrarySnapshot | null>(null);
const PluginsCtx = createContext<PluginsSnapshot | null>(null);
const SourcesCtx = createContext<SourcesSnapshot | null>(null);
const SettingsCtx = createContext<DesktopSettings | null>(null);
const SearchStateCtx = createContext<CatalogSearchState | null>(null);

export interface DesktopProviderProps {
  client?: DesktopClient;
  role?: WindowRole;
  children: React.ReactNode;
}

export const DesktopProvider: React.FC<DesktopProviderProps> = ({
  client: providedClient,
  role = 'main',
  children,
}) => {
  const client = useMemo(() => providedClient ?? createDesktopClient(role), [providedClient, role]);

  const [ready, setReady] = useState(false);
  const [capabilities, setCapabilities] = useState<AppCapabilities | null>(null);
  const [windowState, setWindowState] = useState<WindowStateSnapshot | null>(null);
  const [player, setPlayer] = useState<PlayerSnapshot | null>(null);
  const [position, setPosition] = useState<PlaybackPositionEvent | null>(null);
  const [queue, setQueue] = useState<QueueSnapshot | null>(null);
  const [lyrics, setLyrics] = useState<LyricTimeline | null>(null);
  const [library, setLibrary] = useState<LibrarySnapshot | null>(null);
  const [plugins, setPlugins] = useState<PluginsSnapshot | null>(null);
  const [sources, setSources] = useState<SourcesSnapshot | null>(null);
  const [settings, setSettings] = useState<DesktopSettings | null>(null);
  const [searchState, setSearchState] = useState<CatalogSearchState | null>(null);

  const playerRevisionRef = useRef(0);
  const positionSeqRef = useRef(0);
  const activePlayIdRef = useRef<string | null>(null);

  useEffect(() => {
    let mounted = true;
    let bootstrapped = false;
    const buffered: Array<{ topic: TopicName; payload: unknown }> = [];

    const applyTopic = (topic: TopicName, payload: unknown) => {
      if (!mounted) return;
      switch (topic) {
        case 'player.changed': {
          const snap = payload as PlayerSnapshot;
          if (snap.revision < playerRevisionRef.current) return;
          playerRevisionRef.current = snap.revision;
          if (snap.playId !== activePlayIdRef.current) {
            activePlayIdRef.current = snap.playId;
            positionSeqRef.current = 0;
          }
          setPlayer(snap);
          setPosition({
            playId: snap.playId,
            positionSeq: positionSeqRef.current,
            positionMs: snap.positionMs,
            durationMs: snap.durationMs,
            seekable: snap.seekable,
          });
          break;
        }
        case 'player.position': {
          const pos = payload as PlaybackPositionEvent;
          if (pos.playId !== activePlayIdRef.current) return;
          if (pos.positionSeq < positionSeqRef.current) return;
          positionSeqRef.current = pos.positionSeq;
          setPosition(pos);
          break;
        }
        case 'queue.changed':
          setQueue(payload as QueueSnapshot);
          break;
        case 'lyrics.changed':
          setLyrics(payload as LyricTimeline);
          break;
        case 'library.changed':
          setLibrary(payload as LibrarySnapshot);
          break;
        case 'plugins.changed':
          setPlugins(payload as PluginsSnapshot);
          break;
        case 'sources.changed':
          setSources(payload as SourcesSnapshot);
          break;
        case 'settings.changed':
          setSettings(payload as DesktopSettings);
          break;
        case 'window.changed':
          setWindowState(payload as WindowStateSnapshot);
          break;
        case 'catalog.searchChanged':
          setSearchState(payload as CatalogSearchState);
          break;
      }
    };

    // Spec §3: Subscribe BEFORE bootstrap and buffer events, then apply only newer revisions
    const topics: TopicName[] = [
      'player.changed',
      'player.position',
      'queue.changed',
      'lyrics.changed',
      'library.changed',
      'catalog.searchChanged',
      'plugins.changed',
      'sources.changed',
      'settings.changed',
      'window.changed',
    ];

    const unsubs = topics.map((topic) =>
      client.subscribe(topic, (payload) => {
        if (!bootstrapped) {
          buffered.push({ topic, payload });
        } else {
          applyTopic(topic, payload);
        }
      })
    );

    const boot = async () => {
      if (role === 'main' && client.isElectron) await migrateLegacyPreferences(client);
      return client.app.bootstrap();
    };
    void boot().then((res) => {
      if (!mounted || !res.ok) return;
      const snap: BootstrapSnapshot = res.data;
      playerRevisionRef.current = snap.player.revision;
      activePlayIdRef.current = snap.player.playId;
      positionSeqRef.current = 0;

      setCapabilities(snap.capabilities);
      setWindowState(snap.windowState);
      setPlayer(snap.player);
      setPosition({
        playId: snap.player.playId,
        positionSeq: 0,
        positionMs: snap.player.positionMs,
        durationMs: snap.player.durationMs,
        seekable: snap.player.seekable,
      });
      setQueue(snap.queue);
      setLyrics(snap.lyrics);
      setLibrary(snap.library);
      setPlugins(snap.plugins);
      setSources(snap.sources);
      setSettings(snap.settings);

      bootstrapped = true;
      for (const item of buffered) {
        applyTopic(item.topic, item.payload);
      }
      buffered.length = 0;
      setReady(true);
    });

    return () => {
      mounted = false;
      unsubs.forEach((u) => u());
    };
  }, [client, role]);

  // Synchronize theme, OS chrome, accent variables, and Liquid Glass level to <html>
  useEffect(() => {
    if (!settings || typeof document === 'undefined') return;
    const html = document.documentElement;
    const mq =
      typeof window !== 'undefined' && window.matchMedia
        ? window.matchMedia('(prefers-color-scheme: dark)')
        : null;

    const applyThemeAndAccent = () => {
      const resolvedTheme =
        settings.themeMode === 'auto' ? (mq?.matches ? 'dark' : 'light') : settings.themeMode;
      html.dataset.theme = resolvedTheme;
      html.dataset.os = settings.osStyle;
      html.dataset.glass = settings.glassLevel;

      const accent = ACCENTS[settings.accentIdx] || ACCENTS[0];
      const isDark = resolvedTheme === 'dark';
      html.style.setProperty('--accent', isDark ? accent.dark : accent.light);
      html.style.setProperty('--accent-hover', isDark ? accent.hoverDark : accent.hoverLight);
      html.style.setProperty('--accent-fg', isDark ? accent.fgDark : accent.fgLight);
      html.style.setProperty('--accent-vivid', accent.vivid);
      html.style.setProperty('--accent-text', isDark ? accent.textDark : accent.textLight);
      html.style.setProperty('--accent-soft', accent.soft);

      const dispMap = document.getElementById('lg-disp-map');
      if (dispMap) {
        const scale = settings.glassLevel === 'soft' ? '3' : settings.glassLevel === 'clear' ? '10' : '6';
        dispMap.setAttribute('scale', scale);
      }
    };

    applyThemeAndAccent();
    const onMqChange = () => {
      if (settings.themeMode === 'auto') applyThemeAndAccent();
    };
    mq?.addEventListener?.('change', onMqChange);
    return () => mq?.removeEventListener?.('change', onMqChange);
  }, [settings]);

  if (!ready || !player || !queue || !library || !plugins || !sources || !settings || !capabilities || !windowState || !lyrics || !position) {
    return null;
  }

  return (
    <ClientCtx.Provider value={client}>
      <CapabilitiesCtx.Provider value={capabilities}>
        <WindowStateCtx.Provider value={windowState}>
          <SettingsCtx.Provider value={settings}>
            <PluginsCtx.Provider value={plugins}>
              <SourcesCtx.Provider value={sources}>
                <LibraryCtx.Provider value={library}>
                  <SearchStateCtx.Provider value={searchState}>
                    <QueueCtx.Provider value={queue}>
                      <LyricsCtx.Provider value={lyrics}>
                        <PlayerCtx.Provider value={player}>
                          <PositionCtx.Provider value={position}>{children}</PositionCtx.Provider>
                        </PlayerCtx.Provider>
                      </LyricsCtx.Provider>
                    </QueueCtx.Provider>
                  </SearchStateCtx.Provider>
                </LibraryCtx.Provider>
              </SourcesCtx.Provider>
            </PluginsCtx.Provider>
          </SettingsCtx.Provider>
        </WindowStateCtx.Provider>
      </CapabilitiesCtx.Provider>
    </ClientCtx.Provider>
  );
};

export function useDesktopClient(): DesktopClient {
  const ctx = useContext(ClientCtx);
  if (!ctx) throw new Error('useDesktopClient must be used inside DesktopProvider');
  return ctx;
}
export function useCapabilities(): AppCapabilities {
  return useContext(CapabilitiesCtx)!;
}
export function useWindowState(): WindowStateSnapshot {
  return useContext(WindowStateCtx)!;
}
export function usePlayerSnapshot(): PlayerSnapshot {
  return useContext(PlayerCtx)!;
}
export function usePlaybackPosition(): PlaybackPositionEvent {
  return useContext(PositionCtx)!;
}
export function useQueueSnapshot(): QueueSnapshot {
  return useContext(QueueCtx)!;
}
export function useLyricsTimeline(): LyricTimeline {
  return useContext(LyricsCtx)!;
}
export function useLibrarySnapshot(): LibrarySnapshot {
  return useContext(LibraryCtx)!;
}
export function usePluginsSnapshot(): PluginsSnapshot {
  return useContext(PluginsCtx)!;
}
export function useSourcesSnapshot(): SourcesSnapshot {
  return useContext(SourcesCtx)!;
}
export function useDesktopSettings(): DesktopSettings {
  return useContext(SettingsCtx)!;
}
export function useCatalogSearchState(): CatalogSearchState | null {
  return useContext(SearchStateCtx);
}
