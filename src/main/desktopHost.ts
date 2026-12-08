import {
  app, BrowserWindow, dialog, globalShortcut, ipcMain, Menu, nativeImage, powerMonitor, protocol, screen, session, Tray,
  type IpcMainEvent, type IpcMainInvokeEvent, type OpenDialogOptions, type Rectangle,
} from 'electron';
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
import { LxService } from './plugin/lxService';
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
import { APP_ORIGIN, AUDIO_PAGE, createAudioProtocol, createRendererProtocol } from './windows/appResources';
import { WindowManager, type WindowAdapter } from './windows/windowManager';

const PRESERVE_BOUNDS = { main: { width: 1240, height: 820 }, mini: { width: 410, height: 156 }, lyric: { width: 680, height: 190 } };
const LYRIC_BOTTOM_GAP = 80;
const FILE_SELECTION_TTL = 10 * 60_000;

export function registerDesktopSchemes(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
    { scheme: 'nora-media', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
  ]);
}

export class DesktopHost {
  private readonly runtime = new DesktopRuntime({ initialSnapshot: createEmptyBootstrapSnapshot(), appOrigin: APP_ORIGIN });
  private readonly storage: SqliteStorage;
  private readonly settings: SettingsService;
  private readonly library: LibraryService;
  private readonly catalog: CatalogService;
  private readonly artwork: RemoteArtwork;
  private readonly plugins: PluginService;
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
  ) {
    this.storage = new SqliteStorage(join(desktop, 'storage-worker.cjs'), join(dataDir, 'library.sqlite'));
    this.settings = new SettingsService(this.storage);
    this.library = new LibraryService(this.storage, join(dataDir, 'artwork'), (library) => this.runtime.updateSnapshot({ library }));
    this.artwork = new RemoteArtwork(this.network, join(dataDir, 'catalog-artwork-cache'));
    this.catalog = new CatalogService(this.library, (state) => this.runtime.publish('catalog.searchChanged', state), this.artwork);
    this.lyrics = new PlaybackLyrics(this.library, this.catalog, (lyrics) => this.runtime.updateSnapshot({ lyrics }));
    this.windows = new WindowManager({
      createWindow: (role) => this.createWindow(role),
      onStateChanged: (state) => { this.runtime.updateWindow(state); this.updateTrayMenu(); },
      minimizeToTray: () => this.ensureTray() && this.settings.snapshot().minimizeToTray,
    });
    this.playback = new PlaybackCoordinator({
      initial: this.runtime.snapshot().player,
      storage: this.storage,
      library: this.library,
      media: this.media,
      send: (command) => this.sendAudio(command),
      preferred: () => this.settings.snapshot().prefQuality,
      changed: (player, queue, trackChanged) => {
        const patch: Partial<BootstrapSnapshot> = { player, ...(queue && { queue }) };
        if (trackChanged) patch.lyrics = this.lyrics.select(player.track, player.playId, this.settings.snapshot().lyricOffsetMs);
        this.runtime.updateSnapshot(patch);
        if (trackChanged) this.broadcast('library.changed', this.runtime.libraryForRole('mini'), 'mini');
      },
      position: (position) => this.runtime.updatePosition(position),
    });
    const transport = utilityTransport(join(desktop, 'plugin-runner.cjs'));
    this.plugins = new PluginService({
      root: join(dataDir, 'plugins'), storage: this.storage, version: app.getVersion(), transport,
      catalog: this.catalog, network: this.network, officialPublishers,
      changed: (plugins) => {
        this.runtime.updateSnapshot({ plugins, sources: this.sources.pluginsChanged() });
        this.lyrics.refresh();
      },
      sourceInvalidated: (id, ready) => this.sources.pluginInvalidated(id, ready),
    });
    this.sources = new LxService({
      root: join(dataDir, 'sources'), storage: this.storage, library: this.library, transport, network: this.network, plugins: this.plugins,
      changed: (sources) => this.runtime.updateSnapshot({ sources }),
      activeChanged: (change) => {
        if (change.revokedSourceId) this.media.revokeSource(change.revokedSourceId);
        this.playback.sourceChanged(change);
      },
    });
    this.playback.setResolver(this.sources.resolve);
  }

  async start(): Promise<void> {
    const [, , bounds] = await Promise.all([
      this.settings.restore(), this.library.restore(),
      this.storage.read<{ role: WindowRole; bounds: Rectangle }>('window'),
    ]);
    for (const row of bounds) this.bounds.set(row.role, row.bounds);
    this.applySettings();
    await this.playback.restore();
    await this.plugins.restore();
    await this.sources.restore();

    const ui = session.defaultSession;
    const audio = session.fromPartition('nora-audio');
    for (const partition of [ui, audio]) {
      partition.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
      partition.setPermissionCheckHandler(() => false);
    }
    ui.protocol.handle('app', createRendererProtocol(join(this.desktop, '..', 'renderer'), join(this.dataDir, 'artwork'), this.artwork));
    audio.protocol.handle('app', createAudioProtocol(this.desktop));
    audio.protocol.handle('nora-media', (request) => this.media.handle(request));
    for (const topic of TOPICS) this.runtime.subscribe(topic, (payload) => this.broadcast(topic, payload));
    this.commands = new CommandRegistry({
      runtime: this.runtime, windows: this.windows, roleForSender: (id) => this.roleForSender(id),
      playback: this.playback, library: this.library, catalog: this.catalog, settings: this.settings,
      plugins: this.plugins, sources: this.sources,
      dialog: this.pick ?? {
        pickFolder: () => this.openDialog({ title: '选择音乐目录', properties: ['openDirectory'] }),
        pickFile: (options) => this.openDialog({ properties: ['openFile'], ...options }),
      },
      selectImport: (id, name, kind) => this.selectImport(id, name, kind),
      quit: () => setImmediate(() => app.quit()),
      settingsChanged: () => this.applySettings(),
      exportDiagnostics: async () => this.diagnostics(),
    });
    ipcMain.handle(IPC_INVOKE, this.onInvoke);
    ipcMain.on(IPC_FILE_SELECTED, this.onSelectedFile);
    ipcMain.on(AUDIO_EVENT, this.onAudioEvent);
    screen.on('display-removed', this.onDisplayChange);
    screen.on('display-metrics-changed', this.onDisplayChange);
    powerMonitor.on('suspend', this.onPowerChange);
    powerMonitor.on('resume', this.onPowerChange);
    this.createAudio();
    this.windows.showMain();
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
    this.commands?.dispose();
    this.library.cancelScan();
    this.lyrics.close();
    this.tray?.destroy();
    globalShortcut.unregisterAll();
    const windowEntries = [...this.roleWindows].flatMap(([role, win]) => win.isDestroyed() || win.isMaximized()
      ? [] : [{ namespace: 'window', id: role, value: { role, bounds: win.getBounds() } }]);
    for (const timer of this.restoreTimers.values()) clearTimeout(timer);
    this.restoreTimers.clear();
    try {
      await Promise.all([this.playback.close(), this.storage.write(windowEntries), this.plugins.close(), this.sources.close()]);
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
    const bounds = saved ? clamp(saved, desired) : role === 'lyric' ? this.defaultLyricBounds() : desired;
    const win = new BrowserWindow({
      ...bounds,
      show: false, frame: false, title: 'NoraMusic',
      ...(role !== 'lyric' ? { icon: loadBrandIcon(this.desktop) } : {}),
      minWidth: role === 'main' ? 720 : role === 'mini' ? 380 : 240,
      minHeight: role === 'main' ? 480 : role === 'mini' ? 126 : 90,
      resizable: role !== 'mini', maximizable: role === 'main', fullscreenable: role === 'main',
      skipTaskbar: role !== 'main', alwaysOnTop: role !== 'main', transparent: role === 'lyric',
      backgroundColor: role === 'lyric' ? '#00000000' : '#18212e',
      webPreferences: {
        preload: join(this.desktop, 'preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false,
        spellcheck: false, devTools: !app.isPackaged,
      },
    });
    this.roleWindows.set(role, win);
    const page = uiPage(role);
    hardenWindow(win, page);
    const move = () => this.saveBounds(role, win);
    win.on('move', move);
    win.on('resize', move);
    win.on('close', (event) => {
      if (this.stopping) return;
      event.preventDefault();
      if (role === 'main') {
        if (!this.windows.closeMain().hiddenToTray) app.quit();
      } else if (role === 'mini') this.windows.showMain();
      else this.windows.toggleDesktopLyric(false);
    });
    win.on('closed', () => {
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
        if (role === 'lyric') win.showInactive();
        else win.show();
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
    return {
      show,
      hide: () => { requested = false; focus = false; win.hide(); },
      focus: () => { focus = true; if (loaded && this.showWindows) win.focus(); },
      minimize: () => win.minimize(),
      toggleMaximize: () => win.isMaximized() ? win.unmaximize() : win.maximize(),
      setAlwaysOnTop: (value) => win.setAlwaysOnTop(value),
      setIgnoreMouseEvents: (value, options) => win.setIgnoreMouseEvents(value, options),
    };
  }

  private defaultLyricBounds(): Rectangle {
    const main = this.roleWindows.get('main');
    const display = main && !main.isDestroyed()
      ? screen.getDisplayMatching(main.getBounds())
      : screen.getPrimaryDisplay();
    const work = display.workArea;
    const width = Math.min(PRESERVE_BOUNDS.lyric.width, work.width);
    const height = Math.min(PRESERVE_BOUNDS.lyric.height, work.height);
    return {
      width, height,
      x: work.x + Math.round((work.width - width) / 2),
      // Leave room for the playback dock when the main window is maximized.
      y: work.y + Math.max(0, work.height - height - LYRIC_BOTTOM_GAP),
    };
  }

  private createAudio(): void {
    if (this.stopping || this.audio) return;
    const win = new BrowserWindow({
      width: 1, height: 1, show: false, skipTaskbar: true,
      webPreferences: {
        partition: 'nora-audio', preload: join(this.desktop, 'audio-preload.cjs'),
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
      if (!this.stopping) this.playback.interrupt();
    });
    void win.loadURL(AUDIO_PAGE).catch(() => {
      if (!win.isDestroyed()) win.destroy();
    });
  }

  private sendAudio(command: AudioCommand): void {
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
    if (data.type === 'ready') {
      this.audioReady = true;
      const load = this.queuedLoad;
      this.queuedLoad = undefined;
      if (load) this.sendAudio(load);
    }
    this.playback.audioEvent(data);
  };

  private readonly onPowerChange = (): void => {
    this.playback.interrupt();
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

  private async selectImport(id: number, name: string, kind: 'nmp' | 'js' | 'any') {
    const file = this.selectedFiles.get(id);
    if (file && file.expires > Date.now() && file.name === name &&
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

  private ensureTray(): boolean {
    if (this.tray) return true;
    if (!this.settings.snapshot().minimizeToTray || this.stopping) return false;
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
    this.tray?.setContextMenu(Menu.buildFromTemplate([
      { label: '打开 NoraMusic', click: () => this.windows.showMain() },
      { label: '播放 / 暂停', click: () => void this.playback.toggle().catch(() => {}) },
      { label: '桌面歌词', click: () => this.windows.toggleDesktopLyric() },
      { label: '解锁桌面歌词', enabled: this.windows.snapshot().desktopLyricLocked, click: () => this.windows.setDesktopLyricLocked(false) },
      { type: 'separator' },
      { label: '退出', click: () => app.quit() },
    ]));
  }

  private applySettings(): void {
    const settings = this.settings.snapshot();
    if (settings.minimizeToTray) this.ensureTray();
    else if (this.tray) { this.tray.destroy(); this.tray = undefined; }
    settings.globalShortcuts = this.applyShortcuts(settings);
    this.runtime.updateSnapshot({ settings, lyrics: this.lyrics.setOffset(settings.lyricOffsetMs) });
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
      register('Ctrl+Alt+U', () => { if (this.windows.snapshot().desktopLyricLocked) this.windows.setDesktopLyricLocked(false); });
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
        if (player.playId && player.seekable) this.playback.seek(player.playId, Math.max(0, player.positionMs + (id === 'seek_back' ? -5000 : 5000)));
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

  private diagnostics() {
    const { player, library, plugins, sources } = this.runtime.snapshot();
    const exportedAt = new Date().toISOString();
    return {
      fileName: `noramusic-diagnostics-${Date.now()}.json`,
      content: JSON.stringify({
        exportedAt, appVersion: app.getVersion(), electron: process.versions.electron,
        platform: process.platform, arch: process.arch, playerStatus: player.status,
        playerError: player.error?.code, localRoots: library.local.roots.length,
        localTracks: library.local.tracks.length, activeSourceId: sources.activeSourceId, sourceEpoch: sources.sourceEpoch,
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
