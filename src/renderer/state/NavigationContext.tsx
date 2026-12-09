import React, { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react';
import type { DiscoverSection, HomeRoute, PluginKind } from '../../shared';

export type MainView =
  | 'discover'
  | 'my_playlists'
  | 'playlist_detail'
  | 'recent'
  | 'local'
  | 'together'
  | 'search'
  | 'settings';

export type LocalTab = 'all' | 'downloaded' | 'cached' | 'tasks' | 'missing';
export type SettingsTab =
  | 'appearance'
  | 'audio'
  | 'lyrics'
  | 'sources'
  | 'plugins'
  | 'storage'
  | 'keys'
  | 'network'
  | 'system'
  | 'ai'
  | 'cloud';
export type PluginSubTab = 'installed' | 'store' | 'updates' | 'repos';

export interface RouteEntry {
  view: MainView;
  playlistId: string;
  discoverTab: DiscoverSection;
  homeRoute: HomeRoute | null;
  settingsTab: SettingsTab;
  pluginSubTab: PluginSubTab;
  localTab: LocalTab;
}

interface NavigationState extends RouteEntry {
  discoverPlugin: string; // active catalog pluginId (empty when none enabled)
  playlistCategory: string | null;
  searchQuery: string;
  searchSource: string; // active catalog pluginId (empty when none enabled)
  pluginCategory: 'all' | PluginKind;
  pluginQuery: string;
  canGoBack: boolean;
  canGoForward: boolean;
  transitionDir: 'none' | 'left' | 'right';
}

interface NavigationContextValue extends NavigationState {
  go: (view: MainView) => void;
  openPlaylist: (playlistId: string) => void;
  openHomePage: (route: HomeRoute) => void;
  setDiscoverTab: (tab: DiscoverSection) => void;
  setDiscoverPlugin: (pluginId: string) => void;
  setPlaylistCategory: (cat: string | null) => void;
  setLocalTab: (tab: LocalTab) => void;
  openSettingsTab: (tab: SettingsTab, pluginSub?: PluginSubTab, category?: 'all' | PluginKind) => void;
  setPluginSubTab: (sub: PluginSubTab) => void;
  setPluginCategory: (category: 'all' | PluginKind) => void;
  setPluginQuery: (query: string) => void;
  openSearch: (query: string, source?: string) => void;
  setSearchQuery: (q: string) => void;
  setSearchSource: (source: string) => void;
  goBack: () => void;
  goForward: () => void;
  saveScrollTop: (scrollTop: number) => void;
  getSavedScrollTop: () => number;
}

const DEFAULT_ENTRY: RouteEntry = {
  view: 'discover',
  playlistId: 'pl_fav',
  discoverTab: 'recommend',
  homeRoute: null,
  settingsTab: 'appearance',
  pluginSubTab: 'installed',
  localTab: 'all',
};

const NavigationCtx = createContext<NavigationContextValue | null>(null);

function routeKey(entry: RouteEntry): string {
  return JSON.stringify([entry.view, entry.playlistId, entry.discoverTab, entry.homeRoute, entry.settingsTab, entry.localTab]);
}

function sameEntry(a: RouteEntry, b: RouteEntry): boolean {
  return (
    a.view === b.view &&
    a.playlistId === b.playlistId &&
    a.discoverTab === b.discoverTab &&
    a.homeRoute?.pluginId === b.homeRoute?.pluginId &&
    a.homeRoute?.providerKey === b.homeRoute?.providerKey &&
    a.homeRoute?.pageId === b.homeRoute?.pageId &&
    a.homeRoute?.selection === b.homeRoute?.selection &&
    a.settingsTab === b.settingsTab &&
    a.pluginSubTab === b.pluginSubTab &&
    a.localTab === b.localTab
  );
}

export const NavigationProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [history, setHistory] = useState<RouteEntry[]>([DEFAULT_ENTRY]);
  const [historyIdx, setHistoryIdx] = useState(0);
  const [discoverPlugin, setDiscoverSource] = useState('');
  const [playlistCategory, setPlaylistCategory] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchSource, setSearchSource] = useState('');
  const [pluginCategory, setPluginCategory] = useState<'all' | PluginKind>('all');
  const [pluginQuery, setPluginQuery] = useState('');
  const [transitionDir, setTransitionDir] = useState<'none' | 'left' | 'right'>('none');

  const scrollPositionsRef = useRef<Map<string, number>>(new Map());
  const current = history[historyIdx] || DEFAULT_ENTRY;
  const setDiscoverPlugin = useCallback((pluginId: string) => {
    setPlaylistCategory(null);
    setDiscoverSource(pluginId);
  }, []);

  const pushEntry = useCallback(
    (patch: Partial<RouteEntry>, dir: 'none' | 'left' | 'right' = 'none') => {
      setTransitionDir(dir);
      setHistory((prev) => {
        const cur = prev[historyIdx] || DEFAULT_ENTRY;
        const next: RouteEntry = { ...cur, ...patch };
        if (sameEntry(cur, next)) return prev;
        const sliced = prev.slice(0, historyIdx + 1);
        sliced.push(next);
        setHistoryIdx(sliced.length - 1);
        return sliced;
      });
    },
    [historyIdx]
  );

  const go = useCallback((view: MainView) => pushEntry(
    view === 'discover' ? { view, discoverTab: 'recommend', homeRoute: null } : { view }
  ), [pushEntry]);

  const openPlaylist = useCallback(
    (playlistId: string) => pushEntry({ view: 'playlist_detail', playlistId }),
    [pushEntry]
  );

  const openHomePage = useCallback(
    (homeRoute: HomeRoute) => pushEntry({ view: 'discover', discoverTab: 'recommend', homeRoute }, 'left'),
    [pushEntry]
  );

  const setDiscoverTab = useCallback(
    (tab: DiscoverSection) => {
      const order: DiscoverSection[] = ['recommend', 'ranks', 'playlists'];
      const curIdx = order.indexOf(current.discoverTab);
      const nextIdx = order.indexOf(tab);
      const dir = nextIdx > curIdx ? 'left' : nextIdx < curIdx ? 'right' : 'none';
      pushEntry({ view: 'discover', discoverTab: tab, homeRoute: null }, dir);
    },
    [current.discoverTab, pushEntry]
  );

  const setLocalTab = useCallback((localTab: LocalTab) => pushEntry({ view: 'local', localTab }), [pushEntry]);

  const openSearch = useCallback((query: string, source?: string) => {
    setSearchQuery(query);
    if (source !== undefined) setSearchSource(source);
    pushEntry({ view: 'search' });
  }, [pushEntry]);

  const openSettingsTab = useCallback(
    (settingsTab: SettingsTab, pluginSub?: PluginSubTab, category?: 'all' | PluginKind) => {
      if (category) {
        setPluginCategory(category);
        setPluginQuery('');
      }
      pushEntry({
        view: 'settings',
        settingsTab,
        ...(pluginSub ? { pluginSubTab: pluginSub } : {}),
      });
    },
    [pushEntry]
  );

  const setPluginSubTab = useCallback(
    (pluginSubTab: PluginSubTab) => pushEntry({ view: 'settings', settingsTab: 'plugins', pluginSubTab }),
    [pushEntry]
  );

  const goBack = useCallback(() => {
    setTransitionDir('right');
    setHistoryIdx((idx) => (idx > 0 ? idx - 1 : idx));
  }, []);

  const goForward = useCallback(() => {
    setTransitionDir('left');
    setHistoryIdx((idx) => (idx < history.length - 1 ? idx + 1 : idx));
  }, [history.length]);

  const saveScrollTop = useCallback(
    (scrollTop: number) => {
      scrollPositionsRef.current.set(routeKey(current), scrollTop);
    },
    [current]
  );

  const getSavedScrollTop = useCallback(() => {
    return scrollPositionsRef.current.get(routeKey(current)) ?? 0;
  }, [current]);

  const value = useMemo<NavigationContextValue>(
    () => ({
      ...current,
      discoverPlugin,
      playlistCategory,
      searchQuery,
      searchSource,
      pluginCategory,
      pluginQuery,
      canGoBack: historyIdx > 0,
      canGoForward: historyIdx < history.length - 1,
      transitionDir,
      go,
      openPlaylist,
      openHomePage,
      setDiscoverTab,
      setDiscoverPlugin,
      setPlaylistCategory,
      setLocalTab,
      openSettingsTab,
      setPluginSubTab,
      setPluginCategory,
      setPluginQuery,
      openSearch,
      setSearchQuery,
      setSearchSource,
      goBack,
      goForward,
      saveScrollTop,
      getSavedScrollTop,
    }),
    [
      current,
      discoverPlugin,
      playlistCategory,
      searchQuery,
      searchSource,
      pluginCategory,
      pluginQuery,
      historyIdx,
      history.length,
      transitionDir,
      go,
      openPlaylist,
      openHomePage,
      setDiscoverTab,
      setDiscoverPlugin,
      setLocalTab,
      openSettingsTab,
      setPluginSubTab,
      openSearch,
      goBack,
      goForward,
      saveScrollTop,
      getSavedScrollTop,
    ]
  );

  return <NavigationCtx.Provider value={value}>{children}</NavigationCtx.Provider>;
};

export function useNavigation(): NavigationContextValue {
  const ctx = useContext(NavigationCtx);
  if (!ctx) throw new Error('useNavigation must be used inside NavigationProvider');
  return ctx;
}
