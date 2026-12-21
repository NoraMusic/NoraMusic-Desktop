import type { CloudConnection, CloudCredentials, CloudRegistration, CloudState } from './cloud';
import type { CreateRoomInput, JoinRoomInput, RoomAction, TogetherState } from './together';
import type { AiDraft, AiMessage, AiState, AiStreamEvent, ConnectionMeasurement, ProxyDraft, ProxyState } from './remoteSettings';
import type { AppUpdateState } from './updates';
import type {
  AudioOutputSnapshot,
  DlnaSnapshot,
  StorageSnapshot,
  Quality,
  BootstrapSnapshot,
  CatalogScope,
  CatalogSearchState,
  DesktopError,
  DesktopSettings,
  DiscoverSection,
  DiscoverSnapshot,
  HomePageDTO,
  HomeRoute,
  LibrarySnapshot,
  LyricTimeline,
  MiniPlayerMode,
  MiniResizeEdge,
  MusicSourceDTO,
  PlayerSnapshot,
  PlaybackPositionEvent,
  PlaylistDetail,
  PlaylistBatchResult,
  PlaylistCoverDraft,
  PlaylistPatch,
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
  'together.changed': TogetherState;
  'catalog.searchChanged': CatalogSearchState;
  'plugins.changed': PluginsSnapshot;
  'sources.changed': SourcesSnapshot;
  'settings.changed': DesktopSettings;
  'window.changed': WindowStateSnapshot;
  'audio.outputs': AudioOutputSnapshot;
  'audio.spectrum': number[];
  'audio.dlna': DlnaSnapshot;
  'storage.changed': StorageSnapshot;
  'cloud.changed': CloudState;
  'updates.changed': AppUpdateState;
  'ai.stream': AiStreamEvent;
}

export type TopicName = keyof TopicPayloadMap;
export type TopicListener<K extends TopicName> = (payload: TopicPayloadMap[K]) => void;

export interface DesktopClient {
  readonly isElectron: boolean;

  app: {
    bootstrap(): Promise<Result<BootstrapSnapshot>>;
    minimize(): Promise<Result<void>>;
    toggleMaximize(): Promise<Result<void>>;
    toggleFullscreen(): Promise<Result<void>>;
    closeWindow(): Promise<Result<{ hiddenToTray: boolean }>>;
    toggleMiniMode(open?: boolean): Promise<Result<WindowStateSnapshot>>;
    setMiniExpanded?(expanded: boolean, mode?: MiniPlayerMode): Promise<Result<void>>;
    setMiniAlwaysOnTop?(alwaysOnTop: boolean): Promise<Result<WindowStateSnapshot>>;
    resizeMiniWindow?(input: { phase: 'start' | 'move' | 'end'; edge: MiniResizeEdge }): Promise<Result<void>>;
    dragMiniWindow?(input: { phase: 'start' | 'move' | 'end' }): Promise<Result<void>>;
    showMainWindow(): Promise<Result<WindowStateSnapshot>>;
    toggleDesktopLyric(open?: boolean): Promise<Result<WindowStateSnapshot>>;
    setDesktopLyricLocked(locked: boolean): Promise<Result<WindowStateSnapshot>>;
    setDesktopLyricInteractive?(interactive: boolean, allowWhenLocked?: boolean): Promise<Result<void>>;
    dragDesktopLyric?(input: { phase: 'start' | 'move' | 'end' | 'center'; dx?: number; dy?: number }): Promise<Result<void>>;
  };

  updates?: {
    read(): Promise<Result<AppUpdateState>>;
    check(): Promise<Result<AppUpdateState>>;
    install(input: { id: string }): Promise<Result<AppUpdateState>>;
    cancel(input: { id: string }): Promise<Result<void>>;
    quit(input: { id: string }): Promise<Result<void>>;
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

  audio: {
    outputs(): Promise<Result<AudioOutputSnapshot>>;
    setOutput(deviceId: string): Promise<Result<AudioOutputSnapshot>>;
    assignOutput(slot: 'A' | 'B', deviceId: string): Promise<Result<DesktopSettings>>;
    toggleAB(): Promise<Result<{ active: 'A' | 'B'; device: string }>>;
    testOutput(deviceId: string): Promise<Result<void>>;
    setSpectrum(active: boolean): Promise<Result<void>>;
    importEq(): Promise<Result<DesktopSettings>>;
    exportEq(): Promise<Result<void>>;
    dlna(): Promise<Result<DlnaSnapshot>>;
    scanDlna(): Promise<Result<DlnaSnapshot>>;
    cast(id: string | null): Promise<Result<DlnaSnapshot>>;
  };

  queue: {
    importPlaylist(): Promise<Result<{ imported: number; unmatched: number; skipped: number }>>;
    exportPlaylist(): Promise<Result<{ count: number }>>;
    list(): Promise<Result<QueueSnapshot>>;
    enqueueNext(input: { key: TrackKey; commandId?: string }): Promise<Result<QueueSnapshot>>;
    enqueueBatch(input: { keys: TrackKey[]; commandId?: string }): Promise<Result<QueueSnapshot>>;
    moveToTop(input: { queueItemId: string; queueRevision: number }): Promise<Result<QueueSnapshot>>;
    remove(input: { queueItemId: string; queueRevision: number }): Promise<Result<QueueSnapshot>>;
    clearUpcoming(): Promise<Result<QueueSnapshot>>;
    refillRecommended(): Promise<Result<QueueSnapshot>>;
  };

  library: {
    setFavorite(input: { key: TrackKey; favorite: boolean }): Promise<Result<LibrarySnapshot>>;
    createPlaylist(input: { name: string; initialTrackKey?: TrackKey; keys?: TrackKey[] }): Promise<Result<PlaylistSummary>>;
    importPlaylist(): Promise<Result<{ playlist: PlaylistSummary; unmatched: number }>>;
    deletePlaylist(input: { playlistId: string }): Promise<Result<LibrarySnapshot>>;
    addToPlaylist(input: { playlistId: string; key: TrackKey; commandId?: string }): Promise<Result<PlaylistSummary>>;
    removeFromPlaylist(input: { playlistId: string; key: TrackKey }): Promise<Result<PlaylistSummary>>;
    pickPlaylistCover(input: { playlistId: string }): Promise<Result<PlaylistCoverDraft>>;
    updatePlaylist(input: { playlistId: string; patch: PlaylistPatch }): Promise<Result<PlaylistSummary>>;
    reorderPlaylist(input: { playlistId: string; trackIds: string[] }): Promise<Result<PlaylistSummary>>;
    reorderPlaylists(input: { playlistIds: string[] }): Promise<Result<LibrarySnapshot>>;
    addTracksToPlaylist(input: { playlistId: string; keys: TrackKey[] }): Promise<Result<PlaylistBatchResult>>;
    removeTracksFromPlaylist(input: { playlistId: string; keys: TrackKey[] }): Promise<Result<PlaylistBatchResult>>;
    getPlaylistDetail(input: { playlistId: string }): Promise<Result<PlaylistDetail>>;
    importLocalFolder(input?: { folderName?: string }): Promise<Result<LibrarySnapshot>>;
    cancelLocalScan(): Promise<Result<void>>;
    rescanRoot(input?: { rootId: string }): Promise<Result<LibrarySnapshot>>;
    removeRoot(input: { rootId: string }): Promise<Result<LibrarySnapshot>>;
    relocateLocalFile(input: { fileId: string; newDisplayPath?: string }): Promise<Result<LibrarySnapshot>>;
    revealLocalFile(key: Extract<TrackKey, { kind: 'local' }>): Promise<Result<void>>;
    removeRecent(input: { playId: string }): Promise<Result<LibrarySnapshot>>;
  };

  together: {
    read(): Promise<Result<TogetherState>>;
    create(input: CreateRoomInput): Promise<Result<TogetherState>>;
    join(input: JoinRoomInput): Promise<Result<TogetherState>>;
    dispatch(action: RoomAction): Promise<Result<TogetherState>>;
    align(): Promise<Result<TogetherState>>;
    copyRoomId(): Promise<Result<void>>;
    leave(): Promise<Result<TogetherState>>;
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
    resolveExternalPlaylist(input: { input: string; pluginId?: string }): Promise<Result<PlaylistDetail>>;
    getLyricsTimeline(input: { playId: string | null }): Promise<Result<LyricTimeline>>;
    setLyricOffset(input: { offsetMs: number }): Promise<Result<LyricTimeline>>;
    refreshLyrics(input: { playId: string | null }): Promise<Result<LyricTimeline>>;
  };

  plugins: {
    list(): Promise<Result<PluginsSnapshot>>;
    preflightImport(input?: { fileName?: string; kindHint?: 'nmp' | 'js' }): Promise<Result<PluginImportPreflight>>;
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
    importFromFile(input?: { fileName?: string; content?: string }): Promise<Result<MusicSourceDTO>>;
    approveOrigins(input: { sourceId: string; origins: string[] }): Promise<Result<SourcesSnapshot>>;
    activate(input: { sourceId: string }): Promise<Result<SourcesSnapshot>>;
    deactivate(input?: { sourceId?: string }): Promise<Result<SourcesSnapshot>>;
    reorderActive(input: { sourceIds: string[] }): Promise<Result<SourcesSnapshot>>;
    testSource(input: { sourceId: string }): Promise<Result<MusicSourceDTO>>;
    testAllSources(): Promise<Result<SourcesSnapshot>>;
    removeSource(input: { sourceId: string }): Promise<Result<SourcesSnapshot>>;
  };

  storage: {
    read(): Promise<Result<StorageSnapshot>>;
    setDirectory(kind: 'cache' | 'download', path?: string): Promise<Result<StorageSnapshot>>;
    clearCache(key?: TrackKey): Promise<Result<StorageSnapshot>>;
    clearOtherCache(scope: 'artwork' | 'inactive'): Promise<Result<StorageSnapshot>>;
    download(input: { key?: TrackKey; keys?: TrackKey[]; playlistId?: string; quality?: Quality }): Promise<Result<{ added: number; skipped: number; warning?: DesktopError }>>;
    clearCacheTracks(keys: TrackKey[]): Promise<Result<StorageSnapshot>>;
    deleteDownloads(keys: TrackKey[]): Promise<Result<{ deleted: number }>>;
    manageDownload(id: string, action: 'cancel' | 'retry' | 'delete'): Promise<Result<StorageSnapshot>>;
    revealDownload(id: string): Promise<Result<void>>;
  };

  network: {
    read(): Promise<Result<ProxyState>>;
    save(draft: ProxyDraft): Promise<Result<ProxyState>>;
    test(draft?: ProxyDraft): Promise<Result<ConnectionMeasurement>>;
  };

  ai: {
    read(): Promise<Result<AiState>>;
    save(draft: AiDraft): Promise<Result<AiState>>;
    test(draft?: AiDraft): Promise<Result<ConnectionMeasurement>>;
    listModels(draft?: AiDraft): Promise<Result<string[]>>;
    chat(messages: AiMessage[], options?: { turnId?: string }): Promise<Result<AiMessage>>;
    cancel(): Promise<Result<void>>;
    clearSession(): Promise<Result<void>>;
  };

  cloud: {
    read(): Promise<Result<CloudState>>;
    testServer(url?: string): Promise<Result<CloudConnection>>;
    saveServer(url: string): Promise<Result<CloudState>>;
    signIn(input: CloudCredentials): Promise<Result<CloudState>>;
    register(input: CloudRegistration): Promise<Result<CloudState>>;
    signOut(): Promise<Result<CloudState>>;
    account(): Promise<Result<CloudState>>;
    sync(): Promise<Result<CloudState>>;
  };

  settings: {
    migrateLegacy(patch: Partial<DesktopSettings>): Promise<Result<DesktopSettings>>;
    read(): Promise<Result<DesktopSettings>>;
    patch(patch: Partial<DesktopSettings>): Promise<Result<DesktopSettings>>;
    resetShortcuts(): Promise<Result<DesktopSettings>>;
    resetLyrics(): Promise<Result<DesktopSettings>>;
    importBackground(): Promise<Result<DesktopSettings>>;
    useBackgroundPreset(input: { src: string }): Promise<Result<DesktopSettings>>;
    clearBackground(): Promise<Result<DesktopSettings>>;
  };

  diagnostics: {
    saveSummary(): Promise<Result<{ fileName: string }>>;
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
