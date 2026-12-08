import type {
  CatalogScope,
  DesktopSettings,
  Result,
  WindowRole,
} from '../../shared';
import { trackKeyEquals } from '../../shared';
import type { IpcChannel, IpcSenderContext } from '../contracts/ipc';
import { DesktopRuntime } from '../runtime/desktopRuntime';
import { WindowManager } from '../windows/windowManager';
import { LibraryService } from '../library/libraryService';
import { PlaybackCoordinator } from '../playback/playbackCoordinator';
import { CatalogService } from '../catalog/catalogService';
import { SettingsService } from '../settings/settingsService';
import { HostError, enumValue, flag, integer, invalid, readTrackKey, record, text } from '../runtime/hostError';

export interface CommandDialog {
  pickFolder(): Promise<string | undefined>;
  pickFile(options?: { filters?: Array<{ name: string; extensions: string[] }> }): Promise<string | undefined>;
}

export interface PluginCommandService {
  list(): unknown;
  preflightImport(input: { fileName: string; filePath?: string; senderId: number }): Promise<unknown>;
  confirmLocalInstall(input: { operationId: string; senderId: number }): Promise<unknown>;
  takeLxDraft(senderId: number, fileName: string): Buffer | undefined;
  installFromStore(input: { pluginId: string }): Promise<unknown>;
  setEnabled(input: { pluginId: string; enabled: boolean; grantedPermissionKeys?: string[] }): Promise<unknown>;
  revokePermission(input: { pluginId: string; permissionKey: string }): Promise<unknown>;
  updatePlugin(input: { pluginId: string; approveNewPermissions?: boolean }): Promise<unknown>;
  updateAll(): Promise<unknown>;
  rollbackPlugin(input: { pluginId: string }): Promise<unknown>;
  uninstallPlugin(input: { pluginId: string; clearData?: boolean }): Promise<unknown>;
  addRepo(input: { name: string; url: string }): Promise<unknown>;
  removeRepo(input: { repoId: string }): Promise<unknown>;
  syncRepo(input: { repoId?: string }): Promise<unknown>;
}

export interface SourceCommandService {
  list(): unknown;
  importFromUrl(input: { url: string; name?: string }): Promise<unknown>;
  importFromFile(input: { fileName: string; filePath?: string }): Promise<unknown>;
  importVerified(fileName: string, bytes: Buffer): Promise<unknown>;
  approveOrigins(input: { sourceId: string; origins: string[] }): Promise<unknown>;
  activate(input: { sourceId: string }): Promise<unknown>;
  deactivate(): Promise<unknown>;
  testSource(input: { sourceId: string }): Promise<unknown>;
  testAllSources(): Promise<unknown>;
  removeSource(input: { sourceId: string }): Promise<unknown>;
}

export interface CommandRegistryOptions {
  runtime: DesktopRuntime;
  windows: WindowManager;
  roleForSender: (webContentsId: number) => WindowRole | null;
  playback: PlaybackCoordinator;
  library: LibraryService;
  catalog: CatalogService;
  settings: SettingsService;
  plugins?: PluginCommandService;
  sources?: SourceCommandService;
  dialog?: CommandDialog;
  selectImport?: (senderId: number, name: string, kind: 'nmp' | 'js' | 'any') => Promise<{ path: string; name: string } | undefined>;
  quit?: () => void;
  settingsChanged?: () => void;
  exportDiagnostics?: () => Promise<{ fileName: string; content: string }>;
}

function fail<T>(message: string): Result<T> {
  return {
    ok: false,
    error: {
      code: 'UNKNOWN',
      message,
      retryable: false,
    },
  };
}

type GenericCommand = (payload: unknown, context: IpcSenderContext) => Promise<Result<unknown>>;

/**
 * Registers the desktop-facing command surface. Domain services can add their
 * own handlers later without changing preload channel names.
 */
export class CommandRegistry {
  private readonly runtime: DesktopRuntime;
  private readonly windows: WindowManager;
  private readonly roleForSender: CommandRegistryOptions['roleForSender'];
  private readonly playback: PlaybackCoordinator;
  private readonly library: LibraryService;
  private readonly catalog: CatalogService;
  private readonly settings: SettingsService;
  private readonly plugins?: PluginCommandService;
  private readonly sources?: SourceCommandService;
  private readonly dialog?: CommandDialog;
  private readonly selectImport?: CommandRegistryOptions['selectImport'];
  private readonly quit?: CommandRegistryOptions['quit'];
  private readonly settingsChanged?: CommandRegistryOptions['settingsChanged'];
  private readonly exportDiagnostics?: CommandRegistryOptions['exportDiagnostics'];
  private readonly cleanups: Array<() => void> = [];

  constructor(options: CommandRegistryOptions) {
    this.runtime = options.runtime;
    this.windows = options.windows;
    this.roleForSender = options.roleForSender;
    this.playback = options.playback;
    this.library = options.library;
    this.catalog = options.catalog;
    this.settings = options.settings;
    this.plugins = options.plugins;
    this.sources = options.sources;
    this.dialog = options.dialog;
    this.selectImport = options.selectImport;
    this.quit = options.quit;
    this.settingsChanged = options.settingsChanged;
    this.exportDiagnostics = options.exportDiagnostics;
    this.registerWindowCommands();
    this.registerPlayerCommands();
    this.registerQueueCommands();
    this.registerLibraryCommands();
    this.registerCatalogCommands();
    this.registerPluginCommands();
    this.registerSourceCommands();
    this.registerSettingsCommands();
  }

  async invoke(
    senderId: number,
    channel: unknown,
    payload: unknown,
    origin: string,
    isMainFrame: boolean
  ): Promise<Result<unknown>> {
    const role = this.roleForSender(senderId);
    if (!role) return fail('The sender does not belong to a NoraMusic window');
    return this.runtime.invoke(channel, payload, {
      role,
      origin,
      isMainFrame,
      senderId,
    });
  }

  dispose(): void {
    for (const cleanup of this.cleanups.splice(0)) cleanup();
  }

  private registerWindowCommands(): void {
    this.register('window:minimize', async () => {
      this.windows.minimize();
      return { ok: true, data: undefined };
    });
    this.register('window:toggleMaximize', async () => {
      this.windows.toggleMaximize();
      return { ok: true, data: undefined };
    });
    this.register('window:close', async () => {
      const data = this.windows.closeMain();
      if (!data.hiddenToTray) this.quit?.();
      return { ok: true, data };
    });
    this.register('window:toggleMiniMode', async (payload, context) => {
      const open = isOptionalBoolean(payload, 'open');
      this.windows.toggleMiniMode(open);
      return { ok: true, data: this.windows.snapshot(context.role) };
    });
    this.register('window:showMain', async () => ({
      ok: true,
      data: this.windows.showMain(),
    }));
    this.register('window:toggleDesktopLyric', async (payload) => {
      const open = isOptionalBoolean(payload, 'open');
      return { ok: true, data: this.windows.toggleDesktopLyric(open) };
    });
    this.register('window:setDesktopLyricLocked', async (payload) => ({
      ok: true,
      data: this.windows.setDesktopLyricLocked(requiredBoolean(payload, 'locked')),
    }));
  }

  private registerPlayerCommands(): void {
    this.register('player:playTrack', async (payload) => {
      const input = record(payload);
      const key = readTrackKey(input.key);
      return { ok: true, data: await this.playback.playTrack(key, input.keepQueue === true) };
    });
    this.register('player:playPlaylist', async (payload) => {
      const input = record(payload);
      const playlistId = text(input.playlistId, 512);
      const shuffle = input.shuffle === true;
      const detail = this.library.playlist(playlistId);
      const data = detail
        ? await this.playback.playList(detail.tracks.slice(0, 2000).map(({ key }) => key), 0, shuffle)
        : await this.playback.playPlaylist((signal) => this.catalog.playlist({ kind: 'all' }, playlistId, signal), shuffle);
      return { ok: true, data };
    });
    this.register('player:playTrackList', async (payload) => {
      const input = record(payload);
      const keys = Array.isArray(input.keys) && input.keys.length <= 20_000
        ? input.keys.map(readTrackKey)
        : invalid('曲目列表无效。');
      return {
        ok: true,
        data: await this.playback.playList(keys, integer(input.startIndex ?? 0, 0, Math.max(0, keys.length - 1)), input.shuffle === true),
      };
    });
    this.register('player:setVolume', async (payload) => {
      const volume = requiredNumber(payload, 'volume');
      return { ok: true, data: this.playback.setVolume(volume) };
    });
    this.register('player:toggleMute', () => ({ ok: true, data: this.playback.toggleMute() }));
    this.register('player:pause', () => ({ ok: true, data: this.playback.pause() }));
    this.register('player:resume', async () => ({ ok: true, data: await this.playback.resume() }));
    this.register('player:togglePlay', async () => ({ ok: true, data: await this.playback.toggle() }));
    this.register('player:next', async () => ({ ok: true, data: await this.playback.next() }));
    this.register('player:previous', async () => ({ ok: true, data: await this.playback.previous() }));
    this.register('player:seek', async (payload) => {
      const input = record(payload);
      return { ok: true, data: this.playback.seek(text(input.playId), number(input.positionMs, 0)) };
    });
    this.register('player:setMode', async (payload) => {
      const input = record(payload);
      return { ok: true, data: this.playback.setMode(enumValue(input.mode, ['sequential', 'shuffle', 'repeatOne'] as const)) };
    });
    this.register('player:retryCurrent', async () => ({ ok: true, data: await this.playback.retryCurrent() }));
  }

  private registerQueueCommands(): void {
    this.register('queue:list', () => ({ ok: true, data: this.playback.queue() }));
    this.register('queue:enqueueNext', async (payload) => {
      const input = record(payload);
      return { ok: true, data: this.playback.enqueue(readTrackKey(input.key), optionalText(input.commandId)) };
    });
    this.register('queue:moveToTop', async (payload) => {
      const input = record(payload);
      return { ok: true, data: this.playback.changeQueue(text(input.queueItemId), integer(input.queueRevision, 0), true) };
    });
    this.register('queue:remove', async (payload) => {
      const input = record(payload);
      return { ok: true, data: this.playback.changeQueue(text(input.queueItemId), integer(input.queueRevision, 0), false) };
    });
    this.register('queue:clearUpcoming', () => ({ ok: true, data: this.playback.clear() }));
    this.register('queue:refillRecommended', async () => {
      const tracks = this.library.snapshot().local.tracks;
      return { ok: true, data: this.playback.refill(tracks) };
    });
  }

  private registerLibraryCommands(): void {
    this.register('library:setFavorite', async (payload, context) => {
      const input = record(payload);
      const key = readTrackKey(input.key);
      const snapshot = await this.library.favorite(key, flag(input.favorite), context.role === 'mini'
        ? () => trackKeyEquals(key, this.playback.snapshot().track?.key)
        : undefined);
      return { ok: true, data: this.runtime.libraryForRole(context.role, snapshot) };
    });
    this.register('library:createPlaylist', async (payload) => {
      return { ok: true, data: await this.library.createPlaylist(text(record(payload).name, 120)) };
    });
    this.register('library:deletePlaylist', async (payload) => {
      const snapshot = await this.library.deletePlaylist(text(record(payload).playlistId));
      return { ok: true, data: snapshot };
    });
    this.register('library:addToPlaylist', async (payload) => {
      const input = record(payload);
      return {
        ok: true,
        data: await this.library.editPlaylist(text(input.playlistId), readTrackKey(input.key), true),
      };
    });
    this.register('library:removeFromPlaylist', async (payload) => {
      const input = record(payload);
      return {
        ok: true,
        data: await this.library.editPlaylist(text(input.playlistId), readTrackKey(input.key), false),
      };
    });
    this.register('library:getPlaylistDetail', async (payload) => {
      const id = text(record(payload).playlistId, 512);
      const detail = this.library.playlist(id) ?? await this.catalog.playlist({ kind: 'all' }, id);
      return { ok: true, data: detail };
    });
    this.register('library:importLocalFolder', async () => {
      const folder = await this.dialog?.pickFolder();
      if (!folder) throw new HostError('CANCELLED', '未选择音乐目录。');
      const snapshot = await this.library.importFolder(folder);
      return { ok: true, data: snapshot };
    });
    this.register('library:cancelLocalScan', async () => {
      this.library.cancelScan();
      return { ok: true, data: undefined };
    });
    this.register('library:relocateLocalFile', async (payload) => {
      const input = record(payload);
      const file = await this.dialog?.pickFile({ filters: [{ name: '音频', extensions: ['mp3', 'm4a', 'aac', 'flac', 'wav', 'ogg', 'opus'] }] });
      if (!file) throw new HostError('CANCELLED', '未选择音频文件。');
      const snapshot = await this.library.relocate(text(input.fileId), file);
      return { ok: true, data: snapshot };
    });
  }

  private registerCatalogCommands(): void {
    this.register('catalog:search', async (payload) => {
      const input = record(payload);
      const state = await this.catalog.search(
        typeof input.query === 'string' && input.query.length <= 256 ? input.query.trim() : invalid(),
        readScope(input.scope),
        input.cursor === null ? null : optionalText(input.cursor, 2048) ?? null,
        text(input.requestId),
        optionalText(input.retryPluginId),
      );
      return { ok: true, data: state };
    });
    this.register('catalog:cancelSearch', async (payload) => {
      this.catalog?.cancelSearch(text(record(payload).requestId));
      return { ok: true, data: undefined };
    });
    this.register('catalog:getHome', async (payload) => {
      const input = record(payload);
      return { ok: true, data: await this.catalog.home({
        pluginId: text(input.pluginId),
        providerKey: text(input.providerKey),
        pageId: text(input.pageId),
        selection: input.selection == null ? undefined : text(input.selection, 256),
      }, input.cursor == null ? null : text(input.cursor, 2048)) };
    });
    this.register('catalog:getDiscover', async (payload) => {
      const input = record(payload);
      return { ok: true, data: await this.catalog.discover(
        enumValue(input.section, ['recommend', 'ranks', 'playlists'] as const),
        readScope(input.scope),
        input.categoryId == null ? undefined : text(input.categoryId, 512),
      ) };
    });
    this.register('catalog:getPlaylist', async (payload) => {
      const input = record(payload);
      return {
        ok: true,
        data: await this.catalog.playlistPage(
          { kind: 'all' },
          text(input.playlistId, 512),
          input.cursor == null ? null : optionalText(input.cursor, 2048) ?? invalid(),
        ),
      };
    });
    this.register('lyrics:getTimeline', async (payload) => {
      const playId = optionalText(record(payload).playId);
      const player = this.playback.snapshot();
      if (playId && playId !== player.playId) throw new HostError('STALE_REVISION', '当前歌曲已切换。', true);
      return { ok: true, data: this.runtime.snapshot().lyrics };
    });
    this.register('lyrics:setOffset', async (payload) => {
      const offsetMs = integer(record(payload).offsetMs, -120_000, 120_000);
      await this.settings.patch({ lyricOffsetMs: offsetMs });
      this.settingsChanged?.();
      return { ok: true, data: this.runtime.snapshot().lyrics };
    });
  }

  private registerPluginCommands(): void {
    this.register('plugins:list', async () => this.plugins
      ? { ok: true, data: await Promise.resolve(this.plugins.list()) }
      : { ok: true, data: this.runtime.snapshot().plugins });
    this.register('plugins:preflightImport', async (payload, context) => {
      if (!this.plugins) return fail('Plugin host is not available');
      const input = record(payload);
      const kind = input.kindHint === 'js' || input.kindHint === 'nmp' ? input.kindHint : 'any';
      const senderId = context.senderId ?? -1;
      const file = await this.selectImport?.(senderId, text(input.fileName, 260), kind);
      if (!file) throw new HostError('CANCELLED', '未选择插件文件。');
      return { ok: true, data: await this.plugins.preflightImport({
        fileName: file.name, filePath: file.path, senderId,
      }) };
    });
    this.register('plugins:confirmLocalInstall', async (payload, context) => this.plugins
      ? { ok: true, data: await this.plugins.confirmLocalInstall({
        operationId: text(record(payload).operationId), senderId: context.senderId ?? -1,
      }) }
      : fail('Plugin host is not available'));
    this.register('plugins:installFromStore', async (payload) => this.plugins
      ? { ok: true, data: await this.plugins.installFromStore({ pluginId: text(record(payload).pluginId) }) }
      : fail('Plugin host is not available'));
    this.register('plugins:setEnabled', async (payload) => this.plugins
      ? { ok: true, data: await this.plugins.setEnabled({
        pluginId: text(record(payload).pluginId),
        enabled: flag(record(payload).enabled),
        grantedPermissionKeys: optionalStringArray(record(payload).grantedPermissionKeys),
      }) }
      : fail('Plugin host is not available'));
    this.register('plugins:revokePermission', async (payload) => this.plugins
      ? { ok: true, data: await this.plugins.revokePermission({
        pluginId: text(record(payload).pluginId),
        permissionKey: text(record(payload).permissionKey),
      }) }
      : fail('Plugin host is not available'));
    this.register('plugins:updatePlugin', async (payload) => this.plugins
      ? { ok: true, data: await this.plugins.updatePlugin({
        pluginId: text(record(payload).pluginId),
        approveNewPermissions: record(payload).approveNewPermissions === true,
      }) }
      : fail('Plugin host is not available'));
    this.register('plugins:updateAll', async () => this.plugins
      ? { ok: true, data: await this.plugins.updateAll() }
      : fail('Plugin host is not available'));
    this.register('plugins:rollbackPlugin', async (payload) => this.plugins
      ? { ok: true, data: await this.plugins.rollbackPlugin({ pluginId: text(record(payload).pluginId) }) }
      : fail('Plugin host is not available'));
    this.register('plugins:uninstallPlugin', async (payload) => this.plugins
      ? { ok: true, data: await this.plugins.uninstallPlugin({
        pluginId: text(record(payload).pluginId),
        clearData: record(payload).clearData === true,
      }) }
      : fail('Plugin host is not available'));
    this.register('plugins:addRepo', async (payload) => this.plugins
      ? { ok: true, data: await this.plugins.addRepo({ name: text(record(payload).name), url: text(record(payload).url, 2048) }) }
      : fail('Plugin host is not available'));
    this.register('plugins:removeRepo', async (payload) => this.plugins
      ? { ok: true, data: await this.plugins.removeRepo({ repoId: text(record(payload).repoId) }) }
      : fail('Plugin host is not available'));
    this.register('plugins:syncRepo', async (payload) => this.plugins
      ? { ok: true, data: await this.plugins.syncRepo({ repoId: optionalText(record(payload).repoId) }) }
      : fail('Plugin host is not available'));
  }

  private registerSourceCommands(): void {
    this.register('sources:list', async () => this.sources
      ? { ok: true, data: await Promise.resolve(this.sources.list()) }
      : { ok: true, data: this.runtime.snapshot().sources });
    this.register('sources:importFromUrl', async (payload) => this.sources
      ? { ok: true, data: await this.sources.importFromUrl({
        url: text(record(payload).url, 2048),
        name: optionalText(record(payload).name, 120),
      }) }
      : fail('Source host is not available'));
    this.register('sources:importFromFile', async (payload, context) => {
      if (!this.sources) return fail('Source host is not available');
      const name = text(record(payload).fileName, 260);
      const senderId = context.senderId ?? -1;
      const draft = this.plugins?.takeLxDraft(senderId, name);
      if (draft) return { ok: true, data: await this.sources.importVerified(name, draft) };
      const file = await this.selectImport?.(senderId, name, 'js');
      if (!file) throw new HostError('CANCELLED', '未选择 LX 文件。');
      return { ok: true, data: await this.sources.importFromFile({ fileName: file.name, filePath: file.path }) };
    });
    this.register('sources:approveOrigins', async (payload) => this.sources
      ? { ok: true, data: await this.sources.approveOrigins({
        sourceId: text(record(payload).sourceId),
        origins: requiredStringArray(record(payload).origins, 32),
      }) }
      : fail('Source host is not available'));
    this.register('sources:activate', async (payload) => this.sources
      ? { ok: true, data: await this.sources.activate({ sourceId: text(record(payload).sourceId) }) }
      : fail('Source host is not available'));
    this.register('sources:deactivate', async () => this.sources
      ? { ok: true, data: await this.sources.deactivate() }
      : fail('Source host is not available'));
    this.register('sources:testSource', async (payload) => this.sources
      ? { ok: true, data: await this.sources.testSource({ sourceId: text(record(payload).sourceId) }) }
      : fail('Source host is not available'));
    this.register('sources:testAllSources', async () => this.sources
      ? { ok: true, data: await this.sources.testAllSources() }
      : fail('Source host is not available'));
    this.register('sources:removeSource', async (payload) => this.sources
      ? { ok: true, data: await this.sources.removeSource({ sourceId: text(record(payload).sourceId) }) }
      : fail('Source host is not available'));
  }

  private registerSettingsCommands(): void {
    this.register('settings:read', () => ({ ok: true, data: this.settings.snapshot() }));
    this.register('settings:patch', async (payload, context) => {
      const settings = await this.settings.patch(record(payload) as Partial<DesktopSettings>);
      this.settingsChanged?.();
      return { ok: true, data: this.runtime.settingsForRole(context.role, settings) };
    });
    this.register('settings:resetShortcuts', async () => {
      const settings = await this.settings.resetShortcuts();
      this.settingsChanged?.();
      return { ok: true, data: settings };
    });
    this.register('settings:resetLyrics', async () => {
      const settings = await this.settings.resetLyrics();
      this.settingsChanged?.();
      return { ok: true, data: settings };
    });
    this.register('diagnostics:exportSummary', async () => this.exportDiagnostics
      ? { ok: true, data: await this.exportDiagnostics() }
      : fail('Diagnostics are not available'));
  }

  private register<TPayload = unknown, TResult = unknown>(
    channel: IpcChannel,
    handler: (payload: TPayload, context: IpcSenderContext) => Promise<Result<TResult>> | Result<TResult>
  ): void {
    this.cleanups.push(this.runtime.registerHandler(channel, handler as GenericCommand));
  }
}

function isOptionalBoolean(payload: unknown, key: string): boolean | undefined {
  if (!payload || typeof payload !== 'object') return undefined;
  const value = (payload as Record<string, unknown>)[key];
  if (value === undefined) return undefined;
  return requiredBoolean(payload, key);
}

function requiredBoolean(payload: unknown, key: string): boolean {
  if (!payload || typeof payload !== 'object' || typeof (payload as Record<string, unknown>)[key] !== 'boolean') {
    throw new Error(`${key} must be boolean`);
  }
  return (payload as Record<string, unknown>)[key] as boolean;
}

function requiredNumber(payload: unknown, key: string): number {
  if (!payload || typeof payload !== 'object' || typeof (payload as Record<string, unknown>)[key] !== 'number') {
    throw new Error(`${key} must be a number`);
  }
  const value = (payload as Record<string, unknown>)[key] as number;
  if (!Number.isFinite(value) || value < 0 || value > 100) throw new Error(`${key} is out of range`);
  return value;
}

function optionalText(value: unknown, max = 128): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  return text(value, max);
}

function number(value: unknown, min = 0, max = Number.MAX_SAFE_INTEGER): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new HostError('UNKNOWN', '数字参数无效。');
  }
  return value;
}

function readScope(value: unknown): CatalogScope {
  const input = record(value);
  if (input.kind === 'all') return { kind: 'all' };
  if (input.kind === 'plugin') return { kind: 'plugin', pluginId: text(input.pluginId) };
  throw new HostError('UNKNOWN', '曲库范围无效。');
}

function requiredStringArray(value: unknown, max: number): string[] {
  if (!Array.isArray(value) || value.length > max) throw new HostError('UNKNOWN', '字符串列表无效。');
  return value.map((item) => text(item, 256));
}

function optionalStringArray(value: unknown): string[] | undefined {
  if (value === undefined) return undefined;
  return requiredStringArray(value, 64);
}
