import type {
  BootstrapSnapshot,
  CatalogSearchState,
  DesktopClient,
  DesktopSettings,
  DiscoverSnapshot,
  HomePageDTO,
  LibrarySnapshot,
  LyricTimeline,
  MusicSourceDTO,
  NoraPreloadBridge,
  PlayerSnapshot,
  PlaylistDetail,
  PlaylistSummary,
  PluginImportPreflight,
  PluginsSnapshot,
  QueueSnapshot,
  SourcesSnapshot,
  TopicListener,
  TopicName,
  WindowStateSnapshot,
} from '../../shared';

/**
 * Adapter that binds the React renderer directly to the Electron preload IPC bridge
 * (`window.noraDesktop`). Every method forwards strictly typed DTO commands and
 * subscribes to projected topics without exposing Node or raw filesystem APIs.
 */
export class PreloadDesktopClient implements DesktopClient {
  readonly isElectron = true;
  private bridge: NoraPreloadBridge;

  constructor(bridge: NoraPreloadBridge) {
    this.bridge = bridge;
  }

  subscribe<K extends TopicName>(topic: K, listener: TopicListener<K>): () => void {
    return this.bridge.subscribe(topic, listener);
  }

  app: DesktopClient['app'] = {
    bootstrap: () => this.bridge.invoke<BootstrapSnapshot>('app:bootstrap'),
    minimize: () => this.bridge.invoke<void>('window:minimize'),
    toggleMaximize: () => this.bridge.invoke<void>('window:toggleMaximize'),
    toggleFullscreen: () => this.bridge.invoke<void>('window:toggleFullscreen'),
    closeWindow: () => this.bridge.invoke<{ hiddenToTray: boolean }>('window:close'),
    toggleMiniMode: (open) => this.bridge.invoke<WindowStateSnapshot>('window:toggleMiniMode', { open }),
    setMiniExpanded: (expanded, mode) =>
      this.bridge.invoke<void>('window:setMiniExpanded', { expanded, ...(mode ? { mode } : {}) }),
    setMiniAlwaysOnTop: (alwaysOnTop) =>
      this.bridge.invoke<WindowStateSnapshot>('window:setMiniAlwaysOnTop', { alwaysOnTop }),
    resizeMiniWindow: (input) =>
      this.bridge.invoke<void>('window:resizeMini', input),
    dragMiniWindow: (input) =>
      this.bridge.invoke<void>('window:dragMini', input),
    showMainWindow: () => this.bridge.invoke<WindowStateSnapshot>('window:showMain'),
    toggleDesktopLyric: (open) =>
      this.bridge.invoke<WindowStateSnapshot>('window:toggleDesktopLyric', { open }),
    setDesktopLyricLocked: (locked) =>
      this.bridge.invoke<WindowStateSnapshot>('window:setDesktopLyricLocked', { locked }),
    setDesktopLyricInteractive: (interactive, allowWhenLocked = false) =>
      this.bridge.invoke<void>('window:setDesktopLyricInteractive', { interactive, allowWhenLocked }),
    dragDesktopLyric: (input) =>
      this.bridge.invoke<void>('window:dragDesktopLyric', input),
  };

  updates: NonNullable<DesktopClient['updates']> = {
    read: () => this.bridge.invoke('updates:read'),
    check: () => this.bridge.invoke('updates:check'),
    install: (input) => this.bridge.invoke('updates:install', input),
    cancel: (input) => this.bridge.invoke('updates:cancel', input),
    quit: (input) => this.bridge.invoke('updates:quit', input),
  };

  player: DesktopClient['player'] = {
    playTrack: (input) => this.bridge.invoke<PlayerSnapshot>('player:playTrack', input),
    playPlaylist: (input) => this.bridge.invoke<PlayerSnapshot>('player:playPlaylist', input),
    playTrackList: (input) => this.bridge.invoke<PlayerSnapshot>('player:playTrackList', input),
    pause: () => this.bridge.invoke<PlayerSnapshot>('player:pause'),
    resume: () => this.bridge.invoke<PlayerSnapshot>('player:resume'),
    togglePlay: () => this.bridge.invoke<PlayerSnapshot>('player:togglePlay'),
    next: () => this.bridge.invoke<PlayerSnapshot>('player:next'),
    previous: () => this.bridge.invoke<PlayerSnapshot>('player:previous'),
    seek: (input) => this.bridge.invoke<PlayerSnapshot>('player:seek', input),
    setVolume: (input) => this.bridge.invoke<PlayerSnapshot>('player:setVolume', input),
    toggleMute: () => this.bridge.invoke<PlayerSnapshot>('player:toggleMute'),
    setMode: (input) => this.bridge.invoke<PlayerSnapshot>('player:setMode', input),
    retryCurrent: () => this.bridge.invoke<PlayerSnapshot>('player:retryCurrent'),
  };

  audio: DesktopClient['audio'] = {
    outputs: () => this.bridge.invoke('audio:outputs'),
    setOutput: (deviceId) => this.bridge.invoke('audio:setOutput', { deviceId }),
    assignOutput: (slot, deviceId) => this.bridge.invoke('audio:assignOutput', { slot, deviceId }),
    toggleAB: () => this.bridge.invoke('audio:toggleAB'),
    testOutput: (deviceId) => this.bridge.invoke('audio:testOutput', { deviceId }),
    setSpectrum: (active) => this.bridge.invoke('audio:setSpectrum', { active }),
    importEq: () => this.bridge.invoke('audio:importEq'),
    exportEq: () => this.bridge.invoke('audio:exportEq'),
    dlna: () => this.bridge.invoke('audio:dlna'),
    scanDlna: () => this.bridge.invoke('audio:scanDlna'),
    cast: (id) => this.bridge.invoke('audio:cast', { id }),
  };

  queue: DesktopClient['queue'] = {
    importPlaylist: () => this.bridge.invoke('queue:importPlaylist'),
    exportPlaylist: () => this.bridge.invoke('queue:exportPlaylist'),
    list: () => this.bridge.invoke<QueueSnapshot>('queue:list'),
    enqueueNext: (input) => this.bridge.invoke<QueueSnapshot>('queue:enqueueNext', input),
    enqueueBatch: (input) => this.bridge.invoke('queue:enqueueBatch', input),
    moveToTop: (input) => this.bridge.invoke<QueueSnapshot>('queue:moveToTop', input),
    remove: (input) => this.bridge.invoke<QueueSnapshot>('queue:remove', input),
    clearUpcoming: () => this.bridge.invoke<QueueSnapshot>('queue:clearUpcoming'),
    refillRecommended: () => this.bridge.invoke<QueueSnapshot>('queue:refillRecommended'),
  };

  library: DesktopClient['library'] = {
    setFavorite: (input) => this.bridge.invoke<LibrarySnapshot>('library:setFavorite', input),
    createPlaylist: (input) => this.bridge.invoke<PlaylistSummary>('library:createPlaylist', input),
    importPlaylist: () => this.bridge.invoke('library:importPlaylist'),
    deletePlaylist: (input) => this.bridge.invoke<LibrarySnapshot>('library:deletePlaylist', input),
    addToPlaylist: (input) => this.bridge.invoke<PlaylistSummary>('library:addToPlaylist', input),
    removeFromPlaylist: (input) => this.bridge.invoke<PlaylistSummary>('library:removeFromPlaylist', input),
    pickPlaylistCover: (input) => this.bridge.invoke('library:pickPlaylistCover', input),
    updatePlaylist: (input) => this.bridge.invoke('library:updatePlaylist', input),
    reorderPlaylist: (input) => this.bridge.invoke('library:reorderPlaylist', input),
    reorderPlaylists: (input) => this.bridge.invoke<LibrarySnapshot>('library:reorderPlaylists', input),
    addTracksToPlaylist: (input) => this.bridge.invoke('library:addTracksToPlaylist', input),
    removeTracksFromPlaylist: (input) => this.bridge.invoke('library:removeTracksFromPlaylist', input),
    getPlaylistDetail: (input) => this.bridge.invoke<PlaylistDetail>('library:getPlaylistDetail', input),
    importLocalFolder: (input) => this.bridge.invoke<LibrarySnapshot>('library:importLocalFolder', input),
    cancelLocalScan: () => this.bridge.invoke<void>('library:cancelLocalScan'),
    rescanRoot: (input) => this.bridge.invoke('library:rescanRoot', input),
    removeRoot: (input) => this.bridge.invoke('library:removeRoot', input),
    relocateLocalFile: (input) => this.bridge.invoke<LibrarySnapshot>('library:relocateLocalFile', input),
    revealLocalFile: (key) => this.bridge.invoke('library:revealLocalFile', { key }),
    removeRecent: (input) => this.bridge.invoke<LibrarySnapshot>('library:removeRecent', input),
  };

  together: DesktopClient['together'] = {
    read: () => this.bridge.invoke('together:read'),
    create: (input) => this.bridge.invoke('together:create', input),
    join: (input) => this.bridge.invoke('together:join', input),
    dispatch: (action) => this.bridge.invoke('together:dispatch', action),
    align: () => this.bridge.invoke('together:align'),
    copyRoomId: () => this.bridge.invoke('together:copyRoomId'),
    leave: () => this.bridge.invoke('together:leave'),
  };

  catalog: DesktopClient['catalog'] = {
    search: (input) => this.bridge.invoke<CatalogSearchState>('catalog:search', input),
    cancelSearch: (input) => this.bridge.invoke<void>('catalog:cancelSearch', input),
    getHome: (input) => this.bridge.invoke<HomePageDTO>('catalog:getHome', input),
    getDiscover: (input) => this.bridge.invoke<DiscoverSnapshot>('catalog:getDiscover', input),
    getPlaylist: (input) => this.bridge.invoke<PlaylistDetail>('catalog:getPlaylist', input),
    resolveExternalPlaylist: (input) => this.bridge.invoke<PlaylistDetail>('catalog:resolveExternalPlaylist', input),
    getLyricsTimeline: (input) => this.bridge.invoke<LyricTimeline>('lyrics:getTimeline', input),
    refreshLyrics: (input) => this.bridge.invoke<LyricTimeline>('lyrics:refresh', input),
    setLyricOffset: (input) => this.bridge.invoke<LyricTimeline>('lyrics:setOffset', input),
  };

  plugins: DesktopClient['plugins'] = {
    list: () => this.bridge.invoke<PluginsSnapshot>('plugins:list'),
    preflightImport: (input) => this.bridge.invoke<PluginImportPreflight>('plugins:preflightImport', input),
    installFromStore: (input) => this.bridge.invoke<PluginsSnapshot>('plugins:installFromStore', input),
    confirmLocalInstall: (input) => this.bridge.invoke<PluginsSnapshot>('plugins:confirmLocalInstall', input),
    setEnabled: (input) => this.bridge.invoke<PluginsSnapshot>('plugins:setEnabled', input),
    revokePermission: (input) => this.bridge.invoke<PluginsSnapshot>('plugins:revokePermission', input),
    updatePlugin: (input) => this.bridge.invoke<PluginsSnapshot>('plugins:updatePlugin', input),
    updateAllPlugins: () =>
      this.bridge.invoke<{ updated: string[]; failed: Array<{ pluginId: string; error: string }> }>(
        'plugins:updateAll'
      ),
    rollbackPlugin: (input) => this.bridge.invoke<PluginsSnapshot>('plugins:rollbackPlugin', input),
    uninstallPlugin: (input) => this.bridge.invoke<PluginsSnapshot>('plugins:uninstallPlugin', input),
    addRepo: (input) => this.bridge.invoke<PluginsSnapshot>('plugins:addRepo', input),
    removeRepo: (input) => this.bridge.invoke<PluginsSnapshot>('plugins:removeRepo', input),
    syncRepo: (input) => this.bridge.invoke<PluginsSnapshot>('plugins:syncRepo', input),
  };

  sources: DesktopClient['sources'] = {
    list: () => this.bridge.invoke<SourcesSnapshot>('sources:list'),
    importFromUrl: (input) => this.bridge.invoke<MusicSourceDTO>('sources:importFromUrl', input),
    importFromFile: (input) => this.bridge.invoke<MusicSourceDTO>('sources:importFromFile', input),
    approveOrigins: (input) => this.bridge.invoke<SourcesSnapshot>('sources:approveOrigins', input),
    activate: (input) => this.bridge.invoke<SourcesSnapshot>('sources:activate', input),
    deactivate: (input) => this.bridge.invoke<SourcesSnapshot>('sources:deactivate', input),
    reorderActive: (input) => this.bridge.invoke<SourcesSnapshot>('sources:reorderActive', input),
    testSource: (input) => this.bridge.invoke<MusicSourceDTO>('sources:testSource', input),
    testAllSources: () => this.bridge.invoke<SourcesSnapshot>('sources:testAllSources'),
    removeSource: (input) => this.bridge.invoke<SourcesSnapshot>('sources:removeSource', input),
  };

  storage: DesktopClient['storage'] = {
    read: () => this.bridge.invoke('storage:read'),
    setDirectory: (kind, path) => this.bridge.invoke('storage:setDirectory', { kind, path }),
    clearCache: (key) => this.bridge.invoke('storage:clearCache', { key }),
    clearOtherCache: (scope) => this.bridge.invoke('storage:clearCache', { scope }),
    clearCacheTracks: (keys) => this.bridge.invoke('storage:clearCacheTracks', { keys }),
    deleteDownloads: (keys) => this.bridge.invoke('storage:deleteDownloads', { keys }),
    download: (input) => this.bridge.invoke('storage:download', input),
    manageDownload: (id, action) => this.bridge.invoke('storage:manageDownload', { id, action }),
    revealDownload: (taskId) => this.bridge.invoke('storage:revealDownload', { taskId }),
  };

  network: DesktopClient['network'] = {
    read: () => this.bridge.invoke('network:read'),
    save: (draft) => this.bridge.invoke('network:save', draft),
    test: (draft) => this.bridge.invoke('network:testProxy', draft),
  };

  ai: DesktopClient['ai'] = {
    read: () => this.bridge.invoke('ai:read'),
    save: (draft) => this.bridge.invoke('ai:save', draft),
    test: (draft) => this.bridge.invoke('ai:test', draft),
    listModels: (draft) => this.bridge.invoke('ai:models', draft),
    chat: (messages, options) => this.bridge.invoke('ai:chat', options?.turnId ? { messages, turnId: options.turnId } : { messages }),
    cancel: () => this.bridge.invoke('ai:cancel'),
    clearSession: () => this.bridge.invoke('ai:clearSession'),
  };

  cloud: DesktopClient['cloud'] = {
    read: () => this.bridge.invoke('cloud:read'),
    testServer: (url) => this.bridge.invoke('cloud:testServer', url === undefined ? undefined : { url }),
    saveServer: (url) => this.bridge.invoke('cloud:saveServer', { url }),
    signIn: (input) => this.bridge.invoke('cloud:signIn', input),
    register: (input) => this.bridge.invoke('cloud:register', input),
    signOut: () => this.bridge.invoke('cloud:signOut'),
    account: () => this.bridge.invoke('cloud:account'),
    sync: () => this.bridge.invoke('cloud:sync'),
  };

  settings: DesktopClient['settings'] = {
    migrateLegacy: (patch) => this.bridge.invoke('settings:migrateLegacy', patch),
    read: () => this.bridge.invoke<DesktopSettings>('settings:read'),
    patch: (patch) => this.bridge.invoke<DesktopSettings>('settings:patch', patch),
    resetShortcuts: () => this.bridge.invoke<DesktopSettings>('settings:resetShortcuts'),
    resetLyrics: () => this.bridge.invoke<DesktopSettings>('settings:resetLyrics'),
    importBackground: () => this.bridge.invoke<DesktopSettings>('settings:importBackground'),
    useBackgroundPreset: (input) => this.bridge.invoke<DesktopSettings>('settings:useBackgroundPreset', input),
    clearBackground: () => this.bridge.invoke<DesktopSettings>('settings:clearBackground'),
  };

  diagnostics: DesktopClient['diagnostics'] = {
    saveSummary: () => this.bridge.invoke<{ fileName: string }>('diagnostics:saveSummary'),
    exportSummary: () => this.bridge.invoke<{ fileName: string; content: string }>('diagnostics:exportSummary'),
  };
}
