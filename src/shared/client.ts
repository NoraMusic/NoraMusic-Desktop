import type {
  BootstrapSnapshot,
  CatalogScope,
  CatalogSearchState,
  DesktopSettings,
  DiscoverSection,
  DiscoverSnapshot,
  HomePageDTO,
  HomeRoute,
  LibrarySnapshot,
  LyricTimeline,
  MusicSourceDTO,
  PlayerSnapshot,
  PlaybackPositionEvent,
  PlaylistDetail,
  PlaylistSummary,
  PlayMode,
  PluginImportPreflight,
  PluginsSnapshot,
  QueueSnapshot,
  Result,
  SourcesSnapshot,
  TrackKey,
  WindowStateSnapshot,
} from './dto';

export interface TopicPayloadMap {
  'player.changed': PlayerSnapshot;
  'player.position': PlaybackPositionEvent;
  'queue.changed': QueueSnapshot;
  'lyrics.changed': LyricTimeline;
  'library.changed': LibrarySnapshot;
  'catalog.searchChanged': CatalogSearchState;
  'plugins.changed': PluginsSnapshot;
  'sources.changed': SourcesSnapshot;
  'settings.changed': DesktopSettings;
  'window.changed': WindowStateSnapshot;
}

export type TopicName = keyof TopicPayloadMap;
export type TopicListener<K extends TopicName> = (payload: TopicPayloadMap[K]) => void;

export interface DesktopClient {
  readonly isElectron: boolean;

  app: {
    bootstrap(): Promise<Result<BootstrapSnapshot>>;
    minimize(): Promise<Result<void>>;
    toggleMaximize(): Promise<Result<void>>;
    closeWindow(): Promise<Result<{ hiddenToTray: boolean }>>;
    toggleMiniMode(open?: boolean): Promise<Result<WindowStateSnapshot>>;
    showMainWindow(): Promise<Result<WindowStateSnapshot>>;
    toggleDesktopLyric(open?: boolean): Promise<Result<WindowStateSnapshot>>;
    setDesktopLyricLocked(locked: boolean): Promise<Result<WindowStateSnapshot>>;
  };

  player: {
    playTrack(input: { key: TrackKey; keepQueue?: boolean }): Promise<Result<PlayerSnapshot>>;
    playPlaylist(input: { playlistId: string; shuffle?: boolean }): Promise<Result<PlayerSnapshot>>;
    playTrackList(input: { keys: TrackKey[]; startIndex?: number; shuffle?: boolean }): Promise<Result<PlayerSnapshot>>;
    pause(): Promise<Result<PlayerSnapshot>>;
    resume(): Promise<Result<PlayerSnapshot>>;
    togglePlay(): Promise<Result<PlayerSnapshot>>;
    next(): Promise<Result<PlayerSnapshot>>;
    previous(): Promise<Result<PlayerSnapshot>>;
    seek(input: { playId: string; positionMs: number }): Promise<Result<PlayerSnapshot>>;
    setVolume(input: { volume: number }): Promise<Result<PlayerSnapshot>>;
    toggleMute(): Promise<Result<PlayerSnapshot>>;
    setMode(input: { mode: PlayMode }): Promise<Result<PlayerSnapshot>>;
    retryCurrent(): Promise<Result<PlayerSnapshot>>;
  };

  queue: {
    list(): Promise<Result<QueueSnapshot>>;
    enqueueNext(input: { key: TrackKey; commandId?: string }): Promise<Result<QueueSnapshot>>;
    moveToTop(input: { queueItemId: string; queueRevision: number }): Promise<Result<QueueSnapshot>>;
    remove(input: { queueItemId: string; queueRevision: number }): Promise<Result<QueueSnapshot>>;
    clearUpcoming(): Promise<Result<QueueSnapshot>>;
    refillRecommended(): Promise<Result<QueueSnapshot>>;
  };

  library: {
    setFavorite(input: { key: TrackKey; favorite: boolean }): Promise<Result<LibrarySnapshot>>;
    createPlaylist(input: { name: string }): Promise<Result<PlaylistSummary>>;
    deletePlaylist(input: { playlistId: string }): Promise<Result<LibrarySnapshot>>;
    addToPlaylist(input: { playlistId: string; key: TrackKey; commandId?: string }): Promise<Result<PlaylistSummary>>;
    removeFromPlaylist(input: { playlistId: string; key: TrackKey }): Promise<Result<PlaylistSummary>>;
    getPlaylistDetail(input: { playlistId: string }): Promise<Result<PlaylistDetail>>;
    importLocalFolder(input?: { folderName?: string }): Promise<Result<LibrarySnapshot>>;
    cancelLocalScan(): Promise<Result<void>>;
    relocateLocalFile(input: { fileId: string; newDisplayPath?: string }): Promise<Result<LibrarySnapshot>>;
  };

  catalog: {
    search(input: {
      query: string;
      scope: CatalogScope;
      cursor: string | null;
      requestId: string;
      retryPluginId?: string;
    }): Promise<Result<CatalogSearchState>>;
    cancelSearch(input: { requestId: string }): Promise<Result<void>>;
    getHome(input: HomeRoute & { cursor?: string | null }): Promise<Result<HomePageDTO>>;
    getDiscover(input: { section: DiscoverSection; scope: CatalogScope; categoryId?: string }): Promise<Result<DiscoverSnapshot>>;
    getPlaylist(input: { playlistId: string; cursor?: string | null }): Promise<Result<PlaylistDetail>>;
    getLyricsTimeline(input: { playId: string | null }): Promise<Result<LyricTimeline>>;
    setLyricOffset(input: { offsetMs: number }): Promise<Result<LyricTimeline>>;
  };

  plugins: {
    list(): Promise<Result<PluginsSnapshot>>;
    preflightImport(input: { fileName: string; kindHint?: 'nmp' | 'js' }): Promise<Result<PluginImportPreflight>>;
    installFromStore(input: { pluginId: string }): Promise<Result<PluginsSnapshot>>;
    confirmLocalInstall(input: { operationId: string }): Promise<Result<PluginsSnapshot>>;
    setEnabled(input: { pluginId: string; enabled: boolean; grantedPermissionKeys?: string[] }): Promise<Result<PluginsSnapshot>>;
    revokePermission(input: { pluginId: string; permissionKey: string }): Promise<Result<PluginsSnapshot>>;
    updatePlugin(input: { pluginId: string; approveNewPermissions?: boolean }): Promise<Result<PluginsSnapshot>>;
    updateAllPlugins(): Promise<Result<{ updated: string[]; failed: Array<{ pluginId: string; error: string }> }>>;
    rollbackPlugin(input: { pluginId: string }): Promise<Result<PluginsSnapshot>>;
    uninstallPlugin(input: { pluginId: string; clearData?: boolean }): Promise<Result<PluginsSnapshot>>;
    addRepo(input: { name: string; url: string }): Promise<Result<PluginsSnapshot>>;
    removeRepo(input: { repoId: string }): Promise<Result<PluginsSnapshot>>;
    syncRepo(input: { repoId?: string }): Promise<Result<PluginsSnapshot>>;
  };

  sources: {
    list(): Promise<Result<SourcesSnapshot>>;
    importFromUrl(input: { url: string; name?: string }): Promise<Result<MusicSourceDTO>>;
    importFromFile(input: { fileName: string; content?: string }): Promise<Result<MusicSourceDTO>>;
    approveOrigins(input: { sourceId: string; origins: string[] }): Promise<Result<SourcesSnapshot>>;
    activate(input: { sourceId: string }): Promise<Result<SourcesSnapshot>>;
    deactivate(): Promise<Result<SourcesSnapshot>>;
    testSource(input: { sourceId: string }): Promise<Result<MusicSourceDTO>>;
    testAllSources(): Promise<Result<SourcesSnapshot>>;
    removeSource(input: { sourceId: string }): Promise<Result<SourcesSnapshot>>;
  };

  settings: {
    read(): Promise<Result<DesktopSettings>>;
    patch(patch: Partial<DesktopSettings>): Promise<Result<DesktopSettings>>;
    resetShortcuts(): Promise<Result<DesktopSettings>>;
    resetLyrics(): Promise<Result<DesktopSettings>>;
  };

  diagnostics: {
    exportSummary(): Promise<Result<{ fileName: string; content: string }>>;
  };

  subscribe<K extends TopicName>(topic: K, listener: TopicListener<K>): () => void;
}

export interface NoraPreloadBridge {
  invoke<T>(channel: string, payload?: unknown): Promise<Result<T>>;
  subscribe<K extends TopicName>(topic: K, listener: TopicListener<K>): () => void;
}

declare global {
  interface Window {
    noraDesktop?: NoraPreloadBridge;
  }
}
