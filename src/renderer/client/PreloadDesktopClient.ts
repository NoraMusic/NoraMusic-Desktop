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
    closeWindow: () => this.bridge.invoke<{ hiddenToTray: boolean }>('window:close'),
    toggleMiniMode: (open) => this.bridge.invoke<WindowStateSnapshot>('window:toggleMiniMode', { open }),
    showMainWindow: () => this.bridge.invoke<WindowStateSnapshot>('window:showMain'),
    toggleDesktopLyric: (open) =>
      this.bridge.invoke<WindowStateSnapshot>('window:toggleDesktopLyric', { open }),
    setDesktopLyricLocked: (locked) =>
      this.bridge.invoke<WindowStateSnapshot>('window:setDesktopLyricLocked', { locked }),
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

  queue: DesktopClient['queue'] = {
    list: () => this.bridge.invoke<QueueSnapshot>('queue:list'),
    enqueueNext: (input) => this.bridge.invoke<QueueSnapshot>('queue:enqueueNext', input),
    moveToTop: (input) => this.bridge.invoke<QueueSnapshot>('queue:moveToTop', input),
    remove: (input) => this.bridge.invoke<QueueSnapshot>('queue:remove', input),
    clearUpcoming: () => this.bridge.invoke<QueueSnapshot>('queue:clearUpcoming'),
    refillRecommended: () => this.bridge.invoke<QueueSnapshot>('queue:refillRecommended'),
  };

  library: DesktopClient['library'] = {
    setFavorite: (input) => this.bridge.invoke<LibrarySnapshot>('library:setFavorite', input),
    createPlaylist: (input) => this.bridge.invoke<PlaylistSummary>('library:createPlaylist', input),
    deletePlaylist: (input) => this.bridge.invoke<LibrarySnapshot>('library:deletePlaylist', input),
    addToPlaylist: (input) => this.bridge.invoke<PlaylistSummary>('library:addToPlaylist', input),
    removeFromPlaylist: (input) => this.bridge.invoke<PlaylistSummary>('library:removeFromPlaylist', input),
    getPlaylistDetail: (input) => this.bridge.invoke<PlaylistDetail>('library:getPlaylistDetail', input),
    importLocalFolder: (input) => this.bridge.invoke<LibrarySnapshot>('library:importLocalFolder', input),
    cancelLocalScan: () => this.bridge.invoke<void>('library:cancelLocalScan'),
    relocateLocalFile: (input) => this.bridge.invoke<LibrarySnapshot>('library:relocateLocalFile', input),
  };

  catalog: DesktopClient['catalog'] = {
    search: (input) => this.bridge.invoke<CatalogSearchState>('catalog:search', input),
    cancelSearch: (input) => this.bridge.invoke<void>('catalog:cancelSearch', input),
    getHome: (input) => this.bridge.invoke<HomePageDTO>('catalog:getHome', input),
    getDiscover: (input) => this.bridge.invoke<DiscoverSnapshot>('catalog:getDiscover', input),
    getPlaylist: (input) => this.bridge.invoke<PlaylistDetail>('catalog:getPlaylist', input),
    getLyricsTimeline: (input) => this.bridge.invoke<LyricTimeline>('lyrics:getTimeline', input),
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
    deactivate: () => this.bridge.invoke<SourcesSnapshot>('sources:deactivate'),
    testSource: (input) => this.bridge.invoke<MusicSourceDTO>('sources:testSource', input),
    testAllSources: () => this.bridge.invoke<SourcesSnapshot>('sources:testAllSources'),
    removeSource: (input) => this.bridge.invoke<SourcesSnapshot>('sources:removeSource', input),
  };

  settings: DesktopClient['settings'] = {
    read: () => this.bridge.invoke<DesktopSettings>('settings:read'),
    patch: (patch) => this.bridge.invoke<DesktopSettings>('settings:patch', patch),
    resetShortcuts: () => this.bridge.invoke<DesktopSettings>('settings:resetShortcuts'),
    resetLyrics: () => this.bridge.invoke<DesktopSettings>('settings:resetLyrics'),
  };

  diagnostics: DesktopClient['diagnostics'] = {
    exportSummary: () => this.bridge.invoke<{ fileName: string; content: string }>('diagnostics:exportSummary'),
  };
}
