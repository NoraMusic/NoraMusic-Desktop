import {
  app, BrowserWindow, clipboard, dialog, globalShortcut, ipcMain, Menu, nativeImage, powerMonitor, protocol, safeStorage, screen, session, shell, Tray,
  type IpcMainEvent, type IpcMainInvokeEvent, type OpenDialogOptions, type Rectangle,
} from 'electron';
import { writeFile } from 'node:fs/promises';
import { activeLyricIndex } from '../shared/lyrics';
import { normalizeAccelerator } from '../shared/shortcuts';
import { HostError } from './runtime/hostError';
import { AudioSettingsService } from './settings/audioSettingsService';
import { DlnaService } from './playback/dlnaService';
import { DEFAULT_AUDIO_SETTINGS, type AudioEffectsSettings } from '../shared/audioSettings';
import { CacheService } from './storage/cacheService';
import { DownloadService } from './storage/downloadService';
import { StorageManagerService } from './storage/storageManagerService';
import { BackgroundService } from './settings/backgroundService';
import { basename, extname, isAbsolute, join } from 'node:path';
import type { DesktopSettings, ShortcutBinding, WindowRole } from '../shared';
import type { HostBootstrapSnapshot as BootstrapSnapshot, HostTopicPayloadMap as TopicPayloadMap } from './contracts/plugin';
import { AUDIO_COMMAND, AUDIO_EVENT, isAudioEvent, type AudioCommand } from './contracts/audio';
import { canReadTopic, IPC_FILE_SELECTED, IPC_INVOKE, IPC_TOPIC, TOPICS } from './contracts/ipc';
import { CommandRegistry, type CommandDialog } from './commands/commandRegistry';
import { CatalogService } from './catalog/catalogService';
import { RemoteArtwork } from './catalog/remoteArtwork';
import { PluginService } from './plugin/pluginService';
import type { PublisherKey } from './plugin/artifact';
import { OFFICIAL_REPO_ID } from './plugin/repositories';
import { AppUpdateService } from './distribution/appUpdates';
import { ShipHubClient } from './distribution/shipHub';
import { LxService } from './plugin/lxService';
import { CloudApi } from './cloud/cloudApi';
import { CloudSyncService } from './cloud/cloudSyncService';
import { TogetherService } from './together/togetherService';
import { CredentialStore } from './security/credentialStore';
import { AiService } from './ai/aiService';
import { AiMusicTools } from './ai/aiTools';
import { NetworkSettingsService } from './settings/networkSettingsService';
import { NetworkBroker } from './plugin/network';
import { utilityTransport } from './plugin/utilityTransport';
import { LibraryService } from './library/libraryService';
import { SqliteStorage } from './library/storage';
import { MediaBroker } from './playback/mediaBroker';
import { PlaybackCoordinator } from './playback/playbackCoordinator';
import { PlaybackLyrics } from './playback/playbackLyrics';
import { createEmptyBootstrapSnapshot } from './runtime/defaultSnapshot';
import { DesktopRuntime } from './runtime/desktopRuntime';
import { SettingsService } from './settings/settingsService';
import { APP_ORIGIN, AUDIO_ORIGIN, AUDIO_PAGE, audioCoverUrl, createAudioProtocol, createRendererProtocol } from './windows/appResources';
import { WindowManager, type WindowAdapter } from './windows/windowManager';

const PRESERVE_BOUNDS = { main: { width: 1240, height: 820 }, mini: { width: 364, height: 138 }, lyric: { width: 820, height: 420 } };
const MINI_ARTWORK_BOUNDS = { width: 304, height: 304 };
const MINI_EXPANDED_BOUNDS = { width: 316, height: 460 };
const LYRIC_BOTTOM_GAP = 16;
const AUDIO_PARTITION = 'persist:nora-audio';
const FILE_SELECTION_TTL = 10 * 60_000;

export function registerDesktopSchemes(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
    { scheme: 'nora-media', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } },
  ]);
}

export class DesktopHost {
  private readonly runtime = new DesktopRuntime({ initialSnapshot: createEmptyBootstrapSnapshot(), appOrigin: APP_ORIGIN });
  private readonly storage: SqliteStorage;
  private readonly settings: SettingsService;
  private readonly credentials: CredentialStore;
  private readonly networkSettings: NetworkSettingsService;
  private readonly ai: AiService;
  private readonly cloud: CloudSyncService;
  private readonly together: TogetherService;
  private readonly background: BackgroundService;
  private readonly storageManager: StorageManagerService;
  private rendererResources?: ReturnType<typeof createRendererProtocol>;
  private cacheMaxGb?: number;
  private readonly audioSettings: AudioSettingsService;
  private readonly dlna: DlnaService;
  private spectrumRequested = false;
  private spectrumActive = false;
  private effectsKey = '';
  private trayLine = '';
  private trayPlayId: string | null = null;
  private trayUpdatedAt = 0;
  private currentCover?: string;
  private readonly library: LibraryService;
  private readonly catalog: CatalogService;
  private readonly artwork: RemoteArtwork;
  private readonly plugins: PluginService;
  private readonly updates: AppUpdateService;
  private readonly sources: LxService;
  private readonly media = new MediaBroker();
  private readonly playback: PlaybackCoordinator;
  private readonly lyrics: PlaybackLyrics;
  private readonly windows: WindowManager;
  private readonly roleWindows = new Map<WindowRole, BrowserWindow>();
  private readonly bounds = new Map<WindowRole, Rectangle>();
  private readonly selectedFiles = new Map<number, { path: string; name: string; expires: number }>();
  private readonly shortcutActions = new Map<string, () => void>();
  private shortcutSettingsKey = '';
  private shortcutConflicts = new Set<string>();
  private tray?: Tray;
  private audio?: BrowserWindow;
  private audioReady = false;
  private queuedLoad?: Extract<AudioCommand, { type: 'load' }>;
  private commands?: CommandRegistry;
  private stopping?: Promise<void>;
  private restoreTimers = new Map<WindowRole, ReturnType<typeof setTimeout>>();

  constructor(
    private readonly desktop: string,
    private readonly dataDir: string,
    private readonly pick?: CommandDialog,
    private readonly showWindows = true,
    private readonly network = new NetworkBroker(),
    officialPublishers: readonly PublisherKey[] = [],
    storageDirectories = {
      cache: join(systemCachePath(), 'NoraMusic', 'music-cache'),
      download: join(app.getPath('music'), 'NoraMusic', 'songs'),
    },
  ) {
    this.storage = new SqliteStorage(join(desktop, 'storage-worker.cjs'), join(dataDir, 'library.sqlite'));
    this.settings = new SettingsService(this.storage);
    this.credentials = new CredentialStore(this.storage, {
      available: async () => {
        if (!await safeStorage.isAsyncEncryptionAvailable()) return false;
        if (process.platform !== 'linux') return true;
        const backend = safeStorage.getSelectedStorageBackend();
        return backend !== 'basic_text' && backend !== 'unknown';
      },
      encrypt: (value) => safeStorage.encryptStringAsync(value),
      decrypt: (value) => safeStorage.decryptStringAsync(value),
    });
    this.networkSettings = new NetworkSettingsService(this.settings, this.credentials, this.network,
      (url) => session.defaultSession.resolveProxy(url));
    this.background = new BackgroundService(join(dataDir, 'backgrounds'), this.settings);
    this.audioSettings = new AudioSettingsService(this.settings, (command) => { this.createAudio(); this.sendAudio(command); },
      (state) => this.runtime.publish('audio.outputs', state), () => this.applySettings());
    this.dlna = new DlnaService(this.media, (state) => this.runtime.publish('audio.dlna', state), (muted) => this.playback.setCastMuted(muted));
    this.library = new LibraryService(this.storage, join(dataDir, 'artwork'), (library) => this.runtime.updateSnapshot({ library }),
      () => this.cloud.collectionsChanged());
    this.artwork = new RemoteArtwork(this.network, join(dataDir, 'catalog-artwork-cache'), () => this.storageManager.artworkChanged());
    this.catalog = new CatalogService(this.library, (state) => this.runtime.publish('catalog.searchChanged', state), this.artwork);
    this.lyrics = new PlaybackLyrics(this.library, this.catalog, (lyrics) => { this.runtime.updateSnapshot({ lyrics }); this.updateTrayLyrics(); });
    this.windows = new WindowManager({
      createWindow: (role) => this.createWindow(role),
      onStateChanged: (state) => {
        this.runtime.updateWindow(state);
        this.syncTray();
      },
      minimizeToTray: () => this.settings.snapshot().minimizeToTray && this.ensureTray(),
    });
    this.playback = new PlaybackCoordinator({
      initial: this.runtime.snapshot().player,
      storage: this.storage,
      library: this.library,
      media: this.media,
      send: (command) => this.sendAudio(command),
      preferred: () => this.settings.snapshot().prefQuality,
      crossfade: () => this.settings.snapshot().crossfade,
      offline: track => this.storageManager.lookup(track),
      cache: (track, result) => this.storageManager.cache.capture(track, result),
      castSeek: (positionMs) => this.dlna.seek(positionMs),
      changed: (player, queue, trackChanged) => {
        const patch: Partial<BootstrapSnapshot> = { player, ...(queue && { queue }) };
        if (trackChanged) patch.lyrics = this.lyrics.select(player.track, player.playId, this.settings.snapshot().lyricOffsetMs);
        this.runtime.updateSnapshot(patch);
        this.updateTrayLyrics();
        this.updateEffects();
        void this.dlna.follow(player, this.playback.mediaReference());
        if (trackChanged) this.broadcast('library.changed', this.runtime.libraryForRole('mini'), 'mini');
      },
      position: (position) => { this.runtime.updatePosition(position); this.updateTrayLyrics(); },
    });
    const shipHub = new ShipHubClient(this.network);
    const version = app.getVersion();
    this.updates = new AppUpdateService({
      shipHub, currentVersion: version, platform: process.platform, arch: process.arch,
      changed: (state) => this.runtime.publish('updates.changed', state),
      openInstaller: (path) => shell.openPath(path),
      quit: () => { setImmediate(() => app.quit()); },
    });
    const transport = utilityTransport(join(desktop, 'plugin-runner.cjs'));
    this.plugins = new PluginService({
      root: join(dataDir, 'plugins'), storage: this.storage, version, transport,
      catalog: this.catalog, network: this.network, officialPublishers, shipHub,
      changed: (plugins) => {
        this.runtime.updateSnapshot({ plugins, sources: this.sources.pluginsChanged() });
        this.lyrics.refresh();
        this.cloud?.subscriptionsChanged();
      },
      sourceInvalidated: (id, ready) => this.sources.pluginInvalidated(id, ready),
    });
    this.sources = new LxService({
      root: join(dataDir, 'sources'), storage: this.storage, library: this.library, catalog: this.catalog, transport, network: this.network, plugins: this.plugins,
      changed: (sources) => { this.runtime.updateSnapshot({ sources }); this.cloud?.subscriptionsChanged(); },
      activeChanged: (change) => {
        for (const id of change.revokedSourceIds ?? []) {
          this.media.revokeSource(id);
          this.storageManager?.cache.revokeSource(id);
          this.storageManager?.downloads.revokeSource(id);
        }
        this.playback.sourceChanged(change);
      },
    });
    this.cloud = new CloudSyncService(new CloudApi(this.network), this.settings, this.credentials, this.storage, this.library,
      () => [...this.plugins.list().repos.flatMap((repo) => repo.official ? [] : [{ kind: 'repository' as const, name: repo.name, url: repo.url }]),
        ...this.sources.cloudSubscriptions()], (state) => {
        this.runtime.publish('cloud.changed', state);
        this.together?.cloudChanged(this.cloud.identity());
      });
    this.together = new TogetherService({
      cloud: this.cloud, network: this.network, storage: this.storage, library: this.library, playback: this.playback,
      publish: (state) => this.runtime.publish('together.changed', state),
    });
    this.cloud.setRecentRoomsBridge({
      read: () => this.together.localRecentRooms(),
      apply: (rooms) => this.together.setCloudRecentRooms(rooms),
    });
    this.playback.setRoomControls({ active: () => this.together.active(), submit: (intent) => this.together.control(intent) });
    this.playback.setResolver(this.sources.resolve);
    const updateStorage = () => this.storageManager.publish();
    const cache = new CacheService(this.storage, this.settings, () => this.storageManager.path('cache'), updateStorage,
      path => this.media.inUse(path));
    const downloads = new DownloadService(this.storage, this.library, this.settings, () => this.storageManager.path('download'), this.sources.resolve,
      async (track, signal) => {
        const known = this.library.lyrics(track.key, null, 0).lines;
        return known.length ? known : await this.catalog.getLyrics(track, signal);
      },
      async (track, signal) => {
        const cover = audioCoverUrl(track.artwork.url);
        if (!cover || !this.rendererResources) return;
        const response = await this.rendererResources(new Request(APP_ORIGIN + new URL(cover).pathname.slice('/cover'.length), { signal }));
        const mime = response.headers.get('content-type') ?? '';
        if (!response.ok || !['image/jpeg', 'image/png', 'image/webp'].includes(mime)) return;
        const bytes = Buffer.from(await response.arrayBuffer());
        if (bytes.length <= 4 * 1024 * 1024) return { mime, bytes };
      }, updateStorage, this.sources.preflightDownload);
    this.storageManager = new StorageManagerService(this.settings, storageDirectories, cache, downloads,
      (state) => this.runtime.publish('storage.changed', state), () => this.applySettings(), this.artwork);
    const aiTools = new AiMusicTools({
      playback: this.playback,
      library: this.library,
      catalog: this.catalog,
      plugins: this.plugins,
      settings: this.settings,
      onSettingsChanged: () => this.applySettings(),
      storage: this.storageManager,
      windows: this.windows,
      lyrics: {
        setOffset: (offsetMs) => this.lyrics.setOffset(offsetMs),
        updateOffset: async (offsetMs) => {
          await this.settings.patch({ lyricOffsetMs: offsetMs });
          const timeline = this.lyrics.setOffset(offsetMs);
          this.runtime.updateSnapshot({ lyrics: timeline });
          this.applySettings();
          return timeline;
        },
      },
      audio: this.audioSettings,
      dlna: this.dlna,
      sources: this.sources,
      together: this.together,
    });
    this.ai = new AiService(
      this.network,
      this.settings,
      this.credentials,
      () => this.playback.snapshot().track,
      aiTools,
      (event) => this.runtime.publish('ai.stream', event),
    );
  }

  async start(): Promise<void> {
    const [, , bounds] = await Promise.all([
      this.settings.restore(), this.library.restore(),
      this.storage.read<{ role: WindowRole; bounds: Rectangle }>('window'),
    ]);
    await this.credentials.restore();
    const remote = this.settings.snapshot();
    await Promise.all([
      remote.proxyUser ? this.credentials.unlock('proxy') : undefined,
      this.credentials.unlock('ai'),
    ]);
    await this.background.prune();
    for (const row of bounds) this.bounds.set(row.role, row.bounds);
    this.applySettings();
    await this.playback.restore();
    await this.plugins.restore();
    await this.sources.restore();
    await Promise.all([this.cloud.restore(), this.together.restore()]);

    const ui = session.defaultSession;
    const audio = session.fromPartition(AUDIO_PARTITION);
    ui.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    ui.setPermissionCheckHandler(() => false);
    audio.setPermissionRequestHandler((contents, permission, callback, details) => {
      callback(contents === this.audio?.webContents && permission === 'speaker-selection' && details.isMainFrame && details.requestingUrl === AUDIO_PAGE);
    });
    audio.setPermissionCheckHandler((contents, permission, origin, details) => contents === this.audio?.webContents
      && origin === AUDIO_ORIGIN && details.isMainFrame
      && (permission === 'speaker-selection' || (permission === 'media' && details.mediaType === 'audio')));
    const renderer = createRendererProtocol(join(this.desktop, '..', 'renderer'), join(this.dataDir, 'artwork'), this.artwork, {
      directory: this.background.directory, current: () => this.settings.snapshot().bgSrc,
    }, (id) => this.catalog.readTrackArtwork(id), (id) => this.cloud.readAccountAvatar(id),
    (id) => this.catalog.readCloudPlaylistArtwork(id), (id) => this.plugins.readStoreIcon(id));
    this.rendererResources = renderer;
    await this.storageManager.restore();
    await this.library.limitBrowsedTracks(() => [
      ...this.playback.trackIds(), ...this.storageManager.cache.trackIds(),
      ...this.storageManager.downloads.list().map(task => task.track.id),
      ...this.catalog.activeTrackIds(),
    ]);
    ui.protocol.handle('app', renderer);
    audio.protocol.handle('app', createAudioProtocol(this.desktop, { current: () => this.currentCover, read: renderer }));
    audio.protocol.handle('nora-media', (request) => this.media.handle(request));
    for (const topic of TOPICS) this.runtime.subscribe(topic, (payload) => this.broadcast(topic, payload));
    this.commands = new CommandRegistry({
      runtime: this.runtime, windows: this.windows, roleForSender: (id) => this.roleForSender(id),
      playback: this.playback, library: this.library, catalog: this.catalog, settings: this.settings,
      plugins: this.plugins, sources: this.sources, updates: this.updates,
      dialog: this.pick ?? {
        pickFolder: () => this.openDialog({ title: '选择音乐目录', properties: ['openDirectory'] }),
        pickFile: (options) => this.openDialog({ properties: ['openFile'], ...options }),
      },
      selectImport: (id, name, kind) => this.selectImport(id, name, kind),
      quit: () => setImmediate(() => app.quit()),
      settingsChanged: () => this.applySettings(),
      exportDiagnostics: async () => this.diagnostics(),
      background: this.background,
      refreshLyrics: () => this.lyrics.reload(),
      saveDiagnostics: () => this.saveDiagnostics(),
      storageManager: this.storageManager, network: this.networkSettings, ai: this.ai, cloud: this.cloud, together: this.together,
      copyText: (text) => clipboard.writeText(text),
      showItemInFolder: (path) => shell.showItemInFolder(path),
      audio: this.audioSettings, dlna: this.dlna, setSpectrum: (value) => { this.spectrumRequested = value; this.updateSpectrum(); },
      saveJson: async (prefix, data) => this.saveJson(`${prefix}-${Date.now()}.json`, JSON.stringify(data, null, 2)),
      checkShortcuts: (bindings) => this.checkShortcuts(bindings),
    });
    ipcMain.handle(IPC_INVOKE, this.onInvoke);
    ipcMain.on(IPC_FILE_SELECTED, this.onSelectedFile);
    ipcMain.on(AUDIO_EVENT, this.onAudioEvent);
    screen.on('display-removed', this.onDisplayChange);
    screen.on('display-metrics-changed', this.onDisplayChange);
    powerMonitor.on('suspend', this.onPowerChange);
    powerMonitor.on('resume', this.onPowerChange);
    powerMonitor.on('resume', this.onCloudResume);
    this.createAudio();
    this.windows.showMain();
    void this.updates.check().catch(() => {});
    void this.plugins.syncRepo({ repoId: OFFICIAL_REPO_ID }).catch(() => {});
  }

  showMain(): void { this.windows.showMain(); }

  stop(): Promise<void> {
    this.stopping ??= this.stopHost();
    return this.stopping;
  }

  private async stopHost(): Promise<void> {
    ipcMain.removeHandler(IPC_INVOKE);
    ipcMain.removeListener(IPC_FILE_SELECTED, this.onSelectedFile);
    ipcMain.removeListener(AUDIO_EVENT, this.onAudioEvent);
    screen.removeListener('display-removed', this.onDisplayChange);
    screen.removeListener('display-metrics-changed', this.onDisplayChange);
    powerMonitor.removeListener('suspend', this.onPowerChange);
    powerMonitor.removeListener('resume', this.onPowerChange);
    powerMonitor.removeListener('resume', this.onCloudResume);
    this.commands?.dispose();
    this.ai.dispose();
    const closingUpdates = this.updates.close();
    this.library.cancelScan();
    this.lyrics.close();
    this.tray?.destroy();
    globalShortcut.unregisterAll();
    const windowEntries = [...this.roleWindows].flatMap(([role, win]) => win.isDestroyed() || win.isMaximized()
      ? [] : [{ namespace: 'window', id: role, value: { role, bounds: win.getBounds() } }]);
    for (const timer of this.restoreTimers.values()) clearTimeout(timer);
    this.restoreTimers.clear();
    try {
      await this.together.close();
      await Promise.all([this.dlna.close(), this.playback.close(), this.cloud.close()]);
      await Promise.all([this.storageManager.close(), this.storage.write(windowEntries), this.plugins.close(), this.sources.close(), closingUpdates]);
    } finally {
      if (!this.audio?.isDestroyed()) this.audio?.destroy();
      this.runtime.close();
      this.windows.dispose();
      await this.storage.close();
    }
  }

  private createWindow(role: WindowRole): WindowAdapter {
    const desired = PRESERVE_BOUNDS[role];
    const saved = this.bounds.get(role);
    const useSaved = saved && !(role === 'lyric' && (saved.height !== desired.height || saved.width !== desired.width));
    const bounds = useSaved
      ? clamp(role === 'mini' ? { ...saved, width: desired.width, height: desired.height } : saved, desired)
      : role === 'lyric'
        ? this.defaultLyricBounds()
        : desired;
    const isMini = role === 'mini';
    const isMac = process.platform === 'darwin';
    const isWin = process.platform === 'win32';
    const miniPlatformOptions: Partial<Electron.BrowserWindowConstructorOptions> = isMini
      ? isMac
        ? {
            transparent: true,
            vibrancy: 'hud',
            visualEffectState: 'active',
            hasShadow: true,
            roundedCorners: true,
            backgroundColor: '#00000000',
          }
        : isWin
          ? {
              transparent: false,
              backgroundMaterial: 'acrylic',
              hasShadow: true,
              roundedCorners: true,
              backgroundColor: '#00000000',
            }
          : {
              transparent: true,
              hasShadow: false,
              backgroundColor: '#00000000',
            }
      : {
          transparent: role !== 'main',
          hasShadow: role === 'main',
          backgroundColor: role === 'main' ? '#18212e' : '#00000000',
        };
    const win = new BrowserWindow({
      ...bounds,
      show: false, frame: false, title: 'NoraMusic',
      ...(role !== 'lyric' ? { icon: loadBrandIcon(this.desktop) } : {}),
      minWidth: role === 'main' ? 720 : isMini ? 280 : 480,
      minHeight: role === 'main' ? 480 : isMini ? 132 : 420,
      ...(isMini ? { maxWidth: 460, maxHeight: 560 } : {}),
      resizable: role !== 'lyric', maximizable: role === 'main', fullscreenable: role === 'main',
      skipTaskbar: role !== 'main', alwaysOnTop: role !== 'main',
      acceptFirstMouse: role !== 'main',
      ...miniPlatformOptions,
      webPreferences: {
        preload: join(this.desktop, 'preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false,
        spellcheck: false, devTools: !app.isPackaged,
      },
    });
    this.roleWindows.set(role, win);
    if (role === 'lyric' && isMac) {
      win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    }
    const page = uiPage(role);
    hardenWindow(win, page);
    const move = () => this.saveBounds(role, win);
    if (role === 'main') {
      const refreshSpectrum = () => this.updateSpectrum();
      win.on('hide', refreshSpectrum);
      win.on('show', refreshSpectrum);
      win.on('minimize', refreshSpectrum);
      win.on('restore', refreshSpectrum);
    }
    win.on('move', move);
    let miniAnimTimer: ReturnType<typeof setInterval> | null = null;
    let miniProgrammaticResize = false;
    let miniResizeOrigin: Rectangle | null = null;
    let miniResizeCursorOrigin: { x: number; y: number } | null = null;
    let miniDragOrigin: Rectangle | null = null;
    let miniDragCursorOrigin: { x: number; y: number } | null = null;

    const cancelMiniAnim = () => {
      if (miniAnimTimer) {
        clearInterval(miniAnimTimer);
        miniAnimTimer = null;
      }
    };

    const animateMiniBounds = (target: Rectangle) => {
      if (win.isDestroyed()) return;
      cancelMiniAnim();
      if (process.platform === 'darwin') {
        miniProgrammaticResize = true;
        win.setBounds(target, true);
        setTimeout(() => { miniProgrammaticResize = false; }, 220);
        return;
      }
      const start = win.getBounds();
      if (
        start.x === target.x
        && start.y === target.y
        && start.width === target.width
        && start.height === target.height
      ) {
        return;
      }
      miniProgrammaticResize = true;
      const totalSteps = 10;
      let step = 0;
      miniAnimTimer = setInterval(() => {
        if (win.isDestroyed()) {
          cancelMiniAnim();
          miniProgrammaticResize = false;
          return;
        }
        step += 1;
        const t = Math.min(1, step / totalSteps);
        const eased = 1 - Math.pow(1 - t, 3);
        win.setBounds({
          x: Math.round(start.x + (target.x - start.x) * eased),
          y: Math.round(start.y + (target.y - start.y) * eased),
          width: Math.round(start.width + (target.width - start.width) * eased),
          height: Math.round(start.height + (target.height - start.height) * eased),
        });
        if (t >= 1) {
          cancelMiniAnim();
          setTimeout(() => { miniProgrammaticResize = false; }, 60);
        }
      }, 16);
    };

    const snapMiniDeadzone = () => {
      if (!isMini || win.isDestroyed() || miniProgrammaticResize || miniResizeOrigin) return;
      const current = win.getBounds();
      let targetWidth = current.width;
      let targetHeight = current.height;
      let shouldSnap = false;

      if (current.height > 155 && current.height < 195) {
        // Snap deadzone back to Compact (364 x 138)
        targetWidth = PRESERVE_BOUNDS.mini.width;
        targetHeight = PRESERVE_BOUNDS.mini.height;
        shouldSnap = true;
      } else if (current.height >= 195 && current.height < 255) {
        // Snap deadzone up to 1:1 square Artwork (304 x 304)
        targetWidth = MINI_ARTWORK_BOUNDS.width;
        targetHeight = MINI_ARTWORK_BOUNDS.height;
        shouldSnap = true;
      } else if (current.height >= 255 && current.height < 375) {
        // Keep Artwork mode a clean 1:1 square (like Apple Music)
        const square = Math.max(280, Math.min(460, current.height));
        if (Math.abs(current.width - square) > 8) {
          targetWidth = square;
          targetHeight = square;
          shouldSnap = true;
        }
      }

      if (!shouldSnap) return;
      const work = screen.getDisplayMatching(current).workArea;
      const clampedWidth = Math.min(targetWidth, work.width);
      const clampedHeight = Math.min(targetHeight, work.height);
      const centeredX = current.x + Math.round((current.width - clampedWidth) / 2);
      const clampedX = Math.max(work.x, Math.min(centeredX, work.x + work.width - clampedWidth));
      const clampedY = Math.max(work.y, Math.min(current.y, work.y + work.height - clampedHeight));
      animateMiniBounds({
        x: clampedX,
        y: clampedY,
        width: clampedWidth,
        height: clampedHeight,
      });
    };

    win.on('resize', move);
    if (isMini) {
      win.on('resized', snapMiniDeadzone);
    }
    win.on('close', (event) => {
      if (this.stopping) return;
      event.preventDefault();
      if (role === 'main') {
        if (!this.windows.closeMain().hiddenToTray) app.quit();
      } else if (role === 'mini') this.windows.showMain();
      else this.windows.toggleDesktopLyric(false);
    });
    win.on('closed', () => {
      cancelMiniAnim();
      miniResizeOrigin = null;
      miniResizeCursorOrigin = null;
      miniDragOrigin = null;
      miniDragCursorOrigin = null;
      this.roleWindows.delete(role);
      if (!this.stopping) this.windows.windowClosed(role);
    });
    let loaded = false;
    let requested = false;
    let focus = false;
    const show = () => {
      requested = true;
      if (this.showWindows && loaded && !win.isDestroyed()) {
        if (win.isMinimized()) win.restore();
        if (role === 'lyric') {
          if (!this.bounds.has('lyric')) win.setBounds(this.defaultLyricBounds());
          win.showInactive();
        } else win.show();
      }
    };
    win.once('ready-to-show', () => {
      loaded = true;
      if (requested) {
        show();
        if (focus && this.showWindows) win.focus();
      }
    });
    void win.loadURL(page).catch((error) => {
      if (!this.stopping) console.error('NoraMusic renderer load failed', role, (error as Error).message);
    });
    let lyricDragOrigin: Rectangle | null = null;
    let lyricDragCursorOrigin: { x: number; y: number } | null = null;
    return {
      show,
      hide: () => {
        requested = false;
        focus = false;
        lyricDragOrigin = null;
        lyricDragCursorOrigin = null;
        if (role === 'mini' && !win.isDestroyed()) {
          const b = win.getBounds();
          if (b.width !== PRESERVE_BOUNDS.mini.width || b.height !== PRESERVE_BOUNDS.mini.height) {
            win.setBounds({ x: b.x, y: b.y, width: PRESERVE_BOUNDS.mini.width, height: PRESERVE_BOUNDS.mini.height });
          }
        }
        win.hide();
      },
      focus: () => { focus = true; if (loaded && this.showWindows) win.focus(); },
      minimize: () => win.minimize(),
      toggleMaximize: () => win.isMaximized() ? win.unmaximize() : win.maximize(),
      toggleFullscreen: () => win.setFullScreen(!win.isFullScreen()),
      setAlwaysOnTop: (value) => win.setAlwaysOnTop(value),
      setIgnoreMouseEvents: (value, options) => win.setIgnoreMouseEvents(value, options),
      dragDesktopLyric: (phase, dx = 0, dy = 0) => {
        if (role !== 'lyric' || win.isDestroyed()) return;
        if (phase === 'center') {
          lyricDragOrigin = null;
          lyricDragCursorOrigin = null;
          const centered = this.defaultLyricBounds(win);
          win.setBounds(centered);
          this.saveBounds('lyric', win);
          return;
        }
        if (phase === 'start') {
          lyricDragOrigin = win.getBounds();
          lyricDragCursorOrigin = screen.getCursorScreenPoint();
        } else if (phase === 'move' && lyricDragOrigin) {
          const cursor = lyricDragCursorOrigin ? screen.getCursorScreenPoint() : null;
          const moveX = cursor && lyricDragCursorOrigin ? cursor.x - lyricDragCursorOrigin.x : dx;
          const moveY = cursor && lyricDragCursorOrigin ? cursor.y - lyricDragCursorOrigin.y : dy;
          win.setPosition(
            Math.round(lyricDragOrigin.x + moveX),
            Math.round(lyricDragOrigin.y + moveY),
          );
        } else if (phase === 'end') {
          lyricDragOrigin = null;
          lyricDragCursorOrigin = null;
          this.saveBounds('lyric', win);
        }
      },
      setMiniExpanded: (expanded, mode = 'compact') => {
        if (role !== 'mini' || win.isDestroyed()) return;
        const resolvedMode = expanded ? 'expanded' : mode;
        const current = win.getBounds();
        const base =
          resolvedMode === 'expanded'
            ? MINI_EXPANDED_BOUNDS
            : resolvedMode === 'artwork'
              ? MINI_ARTWORK_BOUNDS
              : PRESERVE_BOUNDS.mini;
        const work = screen.getDisplayMatching(current).workArea;
        const clampedWidth = Math.min(base.width, work.width);
        const clampedHeight = Math.min(base.height, work.height);
        const centeredX = current.x + Math.round((current.width - clampedWidth) / 2);
        const clampedX = Math.max(work.x, Math.min(centeredX, work.x + work.width - clampedWidth));
        const clampedY = Math.max(work.y, Math.min(current.y, work.y + work.height - clampedHeight));
        animateMiniBounds({
          x: clampedX,
          y: clampedY,
          width: clampedWidth,
          height: clampedHeight,
        });
      },
      resizeMini: (phase, edge) => {
        if (role !== 'mini' || win.isDestroyed()) return;
        if (phase === 'start') {
          cancelMiniAnim();
          miniProgrammaticResize = false;
          miniResizeOrigin = win.getBounds();
          miniResizeCursorOrigin = screen.getCursorScreenPoint();
          return;
        }
        if (phase === 'move' && miniResizeOrigin && miniResizeCursorOrigin) {
          const cursor = screen.getCursorScreenPoint();
          const dx = cursor.x - miniResizeCursorOrigin.x;
          const dy = cursor.y - miniResizeCursorOrigin.y;
          const minW = 280;
          const maxW = 460;
          const minH = 132;
          const maxH = 560;
          let { x, y, width, height } = miniResizeOrigin;
          if (edge.includes('e')) {
            width = Math.max(minW, Math.min(maxW, miniResizeOrigin.width + dx));
          }
          if (edge.includes('w')) {
            const nextW = Math.max(minW, Math.min(maxW, miniResizeOrigin.width - dx));
            x = miniResizeOrigin.x + (miniResizeOrigin.width - nextW);
            width = nextW;
          }
          if (edge.includes('s')) {
            height = Math.max(minH, Math.min(maxH, miniResizeOrigin.height + dy));
          }
          if (edge.includes('n')) {
            const nextH = Math.max(minH, Math.min(maxH, miniResizeOrigin.height - dy));
            y = miniResizeOrigin.y + (miniResizeOrigin.height - nextH);
            height = nextH;
          }
          win.setBounds({
            x: Math.round(x),
            y: Math.round(y),
            width: Math.round(width),
            height: Math.round(height),
          });
          return;
        }
        if (phase === 'end') {
          miniResizeOrigin = null;
          miniResizeCursorOrigin = null;
          snapMiniDeadzone();
          this.saveBounds('mini', win);
        }
      },
      dragMini: (phase) => {
        if (role !== 'mini' || win.isDestroyed()) return;
        if (phase === 'start') {
          cancelMiniAnim();
          miniDragOrigin = win.getBounds();
          miniDragCursorOrigin = screen.getCursorScreenPoint();
          return;
        }
        if (phase === 'move' && miniDragOrigin && miniDragCursorOrigin) {
          const cursor = screen.getCursorScreenPoint();
          const dx = cursor.x - miniDragCursorOrigin.x;
          const dy = cursor.y - miniDragCursorOrigin.y;
          win.setPosition(
            Math.round(miniDragOrigin.x + dx),
            Math.round(miniDragOrigin.y + dy),
          );
          return;
        }
        if (phase === 'end') {
          miniDragOrigin = null;
          miniDragCursorOrigin = null;
          this.saveBounds('mini', win);
        }
      },
    };
  }

  private defaultLyricBounds(anchorWin?: BrowserWindow): Rectangle {
    const refWin = anchorWin && !anchorWin.isDestroyed() ? anchorWin : this.roleWindows.get('main');
    const display = refWin && !refWin.isDestroyed()
      ? screen.getDisplayMatching(refWin.getBounds())
      : screen.getPrimaryDisplay();
    const work = display.workArea;
    const width = Math.min(PRESERVE_BOUNDS.lyric.width, work.width);
    const height = Math.min(PRESERVE_BOUNDS.lyric.height, work.height);
    return {
      width, height,
      x: work.x + Math.round((work.width - width) / 2),
      y: work.y + Math.max(0, work.height - height - LYRIC_BOTTOM_GAP),
    };
  }

  private createAudio(): void {
    if (this.stopping || this.audio) return;
    const win = new BrowserWindow({
      width: 1, height: 1, show: false, skipTaskbar: true,
      webPreferences: {
        partition: AUDIO_PARTITION, preload: join(this.desktop, 'audio-preload.cjs'),
        sandbox: true, contextIsolation: true, nodeIntegration: false,
        backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required', devTools: false,
      },
    });
    this.audio = win;
    hardenWindow(win, AUDIO_PAGE);
    win.webContents.on('render-process-gone', () => { if (!win.isDestroyed()) win.destroy(); });
    win.on('closed', () => {
      if (this.audio !== win) return;
      this.audio = undefined;
      this.audioReady = false;
      this.queuedLoad = undefined;
      this.audioSettings.reset();
      this.spectrumActive = false;
      if (!this.stopping) this.playback.interrupt();
    });
    void win.loadURL(AUDIO_PAGE).catch(() => {
      if (!win.isDestroyed()) win.destroy();
    });
  }

  private sendAudio(command: AudioCommand): void {
    if (command.type === 'load') {
      this.currentCover = this.settings.snapshot().hdMediaCover ? audioCoverUrl(this.playback.snapshot().track?.artwork.url) : undefined;
      command = { ...command, artwork: this.currentCover };
    } else if (command.type === 'unload') this.currentCover = undefined;
    if (this.audioReady && this.audio && !this.audio.isDestroyed()) {
      this.audio.webContents.send(AUDIO_COMMAND, command);
    } else if (command.type === 'load') {
      this.queuedLoad = command;
      this.createAudio();
    } else if (command.type === 'unload' && command.generation === this.queuedLoad?.generation) {
      this.queuedLoad = undefined;
    }
  }

  private readonly onAudioEvent = (event: IpcMainEvent, data: unknown): void => {
    const audio = this.audio;
    if (!audio || audio.isDestroyed() || !trustedFrame(event, audio, AUDIO_PAGE) || !isAudioEvent(data)) return;
    if (this.audioSettings.event(data)) return;
    if (data.type === 'spectrum') {
      if (this.spectrumActive) this.runtime.publish('audio.spectrum', data.bins);
      return;
    }
    if (data.type === 'ready') {
      this.audioReady = true;
      this.effectsKey = '';
      this.updateEffects();
      this.updateSpectrum();
      const load = this.queuedLoad;
      this.queuedLoad = undefined;
      if (load) this.sendAudio(load);
    }
    this.playback.audioEvent(data);
  };

  private readonly onCloudResume = (): void => { this.cloud.resume(); };

  private readonly onPowerChange = (): void => {
    this.playback.interrupt();
    void this.dlna.connect(null, () => [this.playback.snapshot(), undefined]);
    this.sources.interruptPlayback();
  };

  private readonly onInvoke = (event: IpcMainInvokeEvent, channel: unknown, data: unknown) => {
    const role = this.roleForSender(event.sender.id);
    const win = role && this.roleWindows.get(role);
    const trusted = Boolean(role && win && trustedFrame(event, win, uiPage(role)));
    return this.commands?.invoke(event.sender.id, channel, data, trusted ? APP_ORIGIN : '', trusted);
  };

  private readonly onSelectedFile = (event: IpcMainEvent, name: unknown, path: unknown): void => {
    const win = this.roleWindows.get('main');
    if (!win || !trustedFrame(event, win, uiPage('main'))) return;
    if (typeof name !== 'string' || name.length > 260 || typeof path !== 'string' || path.length > 4096
      || !isAbsolute(path) || basename(path) !== name || !/\.(nmp|js)$/i.test(name)) return;
    this.selectedFiles.set(event.sender.id, { name, path, expires: Date.now() + FILE_SELECTION_TTL });
  };

  private async selectImport(id: number, name: string | undefined, kind: 'nmp' | 'js' | 'any') {
    const file = this.selectedFiles.get(id);
    if (name && file && file.expires > Date.now() && file.name === name &&
      (kind === 'any' || extname(name).toLowerCase() === `.${kind}`)) {
      this.selectedFiles.delete(id);
      return { path: file.path, name: file.name };
    }
    const filter = { filters: [{ name: 'NoraMusic', extensions: kind === 'any' ? ['nmp', 'js'] : [kind] }] };
    const path = this.pick ? await this.pick.pickFile(filter) : await this.openDialog({ properties: ['openFile'], ...filter });
    if (!path) return;
    return { path, name: basename(path) };
  }

  private roleForSender(id: number): WindowRole | null {
    for (const [role, win] of this.roleWindows) {
      if (!win.isDestroyed() && win.webContents.id === id) return role;
    }
    return null;
  }

  private broadcast<K extends (typeof TOPICS)[number]>(
    topic: K, payload: TopicPayloadMap[K], only?: WindowRole,
  ): void {
    for (const [role, win] of this.roleWindows) {
      if ((!only || role === only) && !win.isDestroyed() && canReadTopic(role, topic)
        && win.webContents.getURL() === uiPage(role)) {
        win.webContents.send(IPC_TOPIC, topic, this.runtime.topicForRole(role, topic, payload));
      }
    }
  }

  private async openDialog(options: OpenDialogOptions): Promise<string | undefined> {
    const parent = this.roleWindows.get('main');
    const result = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options);
    return result.canceled ? undefined : result.filePaths[0];
  }

  private needsTray(settings = this.settings.snapshot()): boolean {
    return settings.minimizeToTray || settings.lrcStatusBar || this.windows.snapshot().desktopLyricVisible;
  }

  private syncTray(settings = this.settings.snapshot()): void {
    if (this.needsTray(settings)) {
      this.ensureTray();
      this.updateTrayMenu();
    } else if (this.tray) {
      this.tray.destroy();
      this.tray = undefined;
      this.trayLine = '';
    }
  }

  private ensureTray(): boolean {
    if (this.tray) return true;
    if (!this.needsTray() || this.stopping) return false;
    try {
      this.tray = new Tray(trayIcon(this.desktop));
      this.tray.setToolTip('NoraMusic');
      this.tray.on('click', () => this.windows.showMain());
      this.updateTrayMenu();
      return true;
    } catch {
      this.tray?.destroy();
      this.tray = undefined;
      return false;
    }
  }

  private updateTrayMenu(): void {
    const winState = this.windows.snapshot();
    this.tray?.setContextMenu(Menu.buildFromTemplate([
      { label: '打开 NoraMusic', click: () => this.windows.showMain() },
      { label: '播放 / 暂停', click: () => void this.playback.toggle().catch(() => {}) },
      { label: '桌面歌词', type: 'checkbox', checked: winState.desktopLyricVisible, click: () => this.windows.toggleDesktopLyric() },
      {
        label: '锁定桌面歌词（鼠标穿透）',
        type: 'checkbox',
        checked: winState.desktopLyricLocked,
        enabled: winState.desktopLyricVisible,
        click: () => this.windows.setDesktopLyricLocked(!winState.desktopLyricLocked),
      },
      {
        label: '桌面歌词恢复底部居中',
        enabled: winState.desktopLyricVisible && !winState.desktopLyricLocked,
        click: () => this.windows.dragDesktopLyric('center'),
      },
      { type: 'separator' },
      { label: '退出', click: () => app.quit() },
    ]));
  }

  private updateTrayLyrics(): void {
    if (!this.tray || this.stopping) return;
    const enabled = this.settings.snapshot().lrcStatusBar;
    const { player, lyrics } = this.runtime.lyricPlayback();
    if (player.playId !== this.trayPlayId || !enabled || player.status !== 'playing') {
      this.writeTrayLyric('');
      this.trayPlayId = player.playId;
      if (!enabled || player.status !== 'playing' || player.playId !== lyrics.playId) return;
      this.trayUpdatedAt = 0;
    }
    if (Date.now() - this.trayUpdatedAt < 250) return;
    const line = lyrics.lines[activeLyricIndex(lyrics.lines, player.positionMs + lyrics.offsetMs)];
    this.writeTrayLyric(line ? Array.from(line.text.replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim()).slice(0, 72).join('') : '');
  }

  private writeTrayLyric(text: string): void {
    if (this.trayLine === text) return;
    this.trayLine = text;
    this.trayUpdatedAt = Date.now();
    if (process.platform === 'darwin') this.tray?.setTitle(text);
    else this.tray?.setToolTip(text || 'NoraMusic');
  }

  private checkShortcuts(bindings: ShortcutBinding[]): void {
    const owned = new Set(this.shortcutActions.keys());
    for (const binding of bindings) {
      const accelerator = normalizeAccelerator(binding.keys, process.platform === 'darwin');
      if (!accelerator || owned.has(accelerator)) continue;
      let available = false;
      try { available = globalShortcut.register(accelerator, () => {}); } catch { /* Unsupported accelerator. */ }
      if (!available) throw new HostError('UNKNOWN', `系统无法注册快捷键 ${accelerator}，请尝试其他组合。`);
      globalShortcut.unregister(accelerator);
    }
  }

  private updateEffects(): void {
    const settings = this.settings.snapshot();
    const effects = Object.fromEntries(Object.keys(DEFAULT_AUDIO_SETTINGS).filter((key) => !['outputDevice', 'abDeviceA', 'abDeviceB', 'abActive', 'customEqPresets'].includes(key))
      .map((key) => [key, settings[key as keyof AudioEffectsSettings]])) as unknown as AudioEffectsSettings;
    const hasNext = this.playback.snapshot().mode === 'repeatOne' || this.playback.queue().upcoming.length > 0;
    const command = { type: 'effects', settings: effects, crossfade: settings.crossfade, hasNext } as const;
    const key = JSON.stringify(command);
    if (key !== this.effectsKey) { this.effectsKey = key; this.sendAudio(command); }
  }

  private updateSpectrum(): void {
    const win = this.roleWindows.get('main');
    const active = this.spectrumRequested && this.settings.snapshot().visAudioSpectrum && !!win?.isVisible() && !win.isMinimized();
    if (active === this.spectrumActive || !this.audioReady) return;
    this.spectrumActive = active;
    this.sendAudio({ type: 'spectrum', active });
  }

  private applySettings(): void {
    const settings = this.settings.snapshot();
    this.cloud.settingsChanged();
    this.storageManager.cache.settingsChanged();
    if (this.cacheMaxGb !== settings.cacheMaxGb) {
      this.cacheMaxGb = settings.cacheMaxGb;
      void this.storageManager.cache.trim().catch(error => this.storageManager.cache.report(error));
    }
    this.syncTray(settings);
    const cover = settings.hdMediaCover ? audioCoverUrl(this.playback.snapshot().track?.artwork.url) : undefined;
    if (cover !== this.currentCover) {
      this.currentCover = cover;
      this.sendAudio({ type: 'artwork', artwork: cover });
    }
    this.updateEffects();
    this.updateSpectrum();
    settings.globalShortcuts = this.applyShortcuts(settings);
    this.runtime.updateSnapshot({ settings, lyrics: this.lyrics.setOffset(settings.lyricOffsetMs) });
    this.updateTrayLyrics();
  }

  private applyShortcuts(settings: DesktopSettings): ShortcutBinding[] {
    const key = JSON.stringify([settings.globalKeysEnabled, settings.globalShortcuts.map(({ id, keys }) => [id, keys])]);
    if (key !== this.shortcutSettingsKey) {
      this.shortcutSettingsKey = key;
      this.shortcutConflicts.clear();
      for (const keys of this.shortcutActions.keys()) globalShortcut.unregister(keys);
      this.shortcutActions.clear();
      const register = (keys: string, action: () => void): boolean => {
        try {
          if (!globalShortcut.register(keys, action)) return false;
          this.shortcutActions.set(keys, action);
          return true;
        } catch { return false; }
      };
      register('Control+Alt+U', () => { if (this.windows.snapshot().desktopLyricLocked) this.windows.setDesktopLyricLocked(false); });
      if (settings.globalKeysEnabled) {
        for (const binding of settings.globalShortcuts) {
          if (!binding.keys) continue;
          if (!register(binding.keys, () => { void this.shortcut(binding.id).catch(() => {}); })) this.shortcutConflicts.add(binding.id);
        }
      }
    }
    return settings.globalShortcuts.map((binding) => ({ ...binding, conflict: this.shortcutConflicts.has(binding.id) }));
  }

  private async shortcut(id: string): Promise<void> {
    const player = this.playback.snapshot();
    switch (id) {
      case 'play_pause': await this.playback.toggle(); break;
      case 'prev': await this.playback.previous(); break;
      case 'next': await this.playback.next(); break;
      case 'vol_down': this.playback.setVolume(Math.max(0, player.volume - 5)); break;
      case 'vol_up': this.playback.setVolume(Math.min(100, player.volume + 5)); break;
      case 'seek_back':
      case 'seek_fwd':
        if (player.playId && player.seekable) await this.playback.requestSeek(player.playId, Math.max(0, player.positionMs + (id === 'seek_back' ? -5000 : 5000)));
        break;
      case 'mode_seq': this.playback.setMode('sequential'); break;
      case 'mode_shuf': this.playback.setMode('shuffle'); break;
      case 'mode_loop': this.playback.setMode(player.mode === 'repeatOne' ? 'sequential' : 'repeatOne'); break;
      case 'dlyric': this.windows.toggleDesktopLyric(); break;
      case 'fav':
        if (player.track) {
          const favorite = this.library.snapshot().favoriteTrackIds.includes(player.track.id);
          await this.library.favorite(player.track.key, !favorite, () => player.playId === this.playback.snapshot().playId);
        }
        break;
    }
  }

  private saveBounds(role: WindowRole, win: BrowserWindow): void {
    if (this.stopping || win.isMaximized() || win.isMinimized() || win.isFullScreen()) return;
    clearTimeout(this.restoreTimers.get(role));
    this.restoreTimers.set(role, setTimeout(() => {
      this.restoreTimers.delete(role);
      if (win.isDestroyed() || win.isMaximized() || win.isMinimized() || win.isFullScreen()) return;
      const bounds = win.getBounds();
      this.bounds.set(role, bounds);
      void this.storage.write([{ namespace: 'window', id: role, value: { role, bounds } }]).catch(() => {});
    }, 300));
  }

  private readonly onDisplayChange = () => {
    for (const [role, win] of this.roleWindows) {
      if (!win.isDestroyed() && !win.isMaximized() && !win.isFullScreen() && !win.isMinimized()) {
        const before = win.getBounds();
        const after = clamp(before, PRESERVE_BOUNDS[role]);
        if (Object.keys(after).some((key) => before[key as keyof Rectangle] !== after[key as keyof Rectangle])) win.setBounds(after);
      }
    }
  };

  private async saveDiagnostics(): Promise<{ fileName: string }> {
    const report = this.diagnostics();
    return { fileName: await this.saveJson(report.fileName, report.content) };
  }

  private async saveJson(fileName: string, content: string): Promise<string> {
    const options = { defaultPath: fileName, filters: [{ name: 'JSON', extensions: ['json'] }] };
    const parent = this.roleWindows.get('main');
    const result = parent ? await dialog.showSaveDialog(parent, options) : await dialog.showSaveDialog(options);
    if (result.canceled || !result.filePath) throw new HostError('CANCELLED', '未保存文件。');
    await writeFile(result.filePath, content, { mode: 0o600 });
    return basename(result.filePath);
  }

  private diagnostics() {
    const { player, library, plugins, sources } = this.runtime.snapshot();
    const exportedAt = new Date().toISOString();
    return {
      fileName: `noramusic-diagnostics-${Date.now()}.json`,
      content: JSON.stringify({
        exportedAt, appVersion: app.getVersion(), electron: process.versions.electron,
        platform: process.platform, arch: process.arch, playerStatus: player.status,
        playerError: player.error?.code, localRoots: library.local.roots.length,
        localTracks: library.local.tracks.length, activeSourceIds: sources.activeSourceIds,
        activeSourceId: sources.activeSourceId, sourceEpoch: sources.sourceEpoch,
        installedPlugins: plugins.plugins.filter((plugin) => plugin.installed)
          .map(({ id, version, state, lastError }) => ({ id, version, state, error: lastError?.code, traceId: lastError?.traceId })),
      }, null, 2),
    };
  }
}

function uiPage(role: WindowRole): string {
  return `${APP_ORIGIN}/index.html${role === 'main' ? '' : `?role=${role}`}`;
}

function trustedFrame(event: IpcMainInvokeEvent | IpcMainEvent, win: BrowserWindow, page: string): boolean {
  return !win.isDestroyed() && event.sender === win.webContents && event.senderFrame === event.sender.mainFrame
    && event.senderFrame?.url === page;
}

function hardenWindow(win: BrowserWindow, page: string): void {
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event) => { if (event.url !== page) event.preventDefault(); });
  win.webContents.on('will-frame-navigate', (event) => { if (!event.isMainFrame || event.url !== page) event.preventDefault(); });
  win.webContents.on('will-attach-webview', (event) => event.preventDefault());
}

function clamp(bounds: Rectangle, desired: { width: number; height: number }): Rectangle {
  const valid = Object.values(bounds).every(Number.isSafeInteger) && bounds.width > 0 && bounds.height > 0;
  const work = valid ? screen.getDisplayMatching(bounds).workArea : screen.getPrimaryDisplay().workArea;
  const width = Math.min(Math.max(valid ? bounds.width : desired.width, 120), work.width);
  const height = Math.min(Math.max(valid ? bounds.height : desired.height, 80), work.height);
  return {
    width, height,
    x: Math.max(work.x, Math.min(valid ? bounds.x : work.x, work.x + work.width - width)),
    y: Math.max(work.y, Math.min(valid ? bounds.y : work.y, work.y + work.height - height)),
  };
}

function loadBrandIcon(desktop: string): ReturnType<typeof nativeImage.createFromPath> | undefined {
  const iconPath = join(desktop, '..', 'renderer', 'assets', 'brand', 'app-icon.png');
  const loaded = nativeImage.createFromPath(iconPath);
  return loaded.isEmpty() ? undefined : loaded;
}

function trayIcon(desktop: string): ReturnType<typeof nativeImage.createFromBitmap> {
  const brand = loadBrandIcon(desktop);
  if (brand) {
    const icon = brand.resize({ width: 24, height: 24, quality: 'best' });
    return icon;
  }
  const size = 24;
  const bitmap = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const offset = (y * size + x) * 4;
      const note = (x >= 10 && x <= 12 && y >= 5 && y <= 17)
        || (x >= 10 && x <= 17 && y >= 5 && y <= 8) || ((x - 8) ** 2 + (y - 17) ** 2 <= 16);
      if (note) bitmap.fill(255, offset, offset + 4);
    }
  }
  const icon = nativeImage.createFromBitmap(bitmap, { width: size, height: size });
  if (process.platform === 'darwin') icon.setTemplateImage(true);
  return icon;
}

function systemCachePath(): string {
  if (process.platform === 'darwin') return join(app.getPath('home'), 'Library', 'Caches');
  if (process.platform === 'win32') return process.env.LOCALAPPDATA || app.getPath('sessionData');
  return process.env.XDG_CACHE_HOME || join(app.getPath('home'), '.cache');
}
