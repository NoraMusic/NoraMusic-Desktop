import { basename, extname } from 'node:path';
import { prepareLegacySettings } from '../settings/migrateLegacySettings';
import type { CloudSyncService } from '../cloud/cloudSyncService';
import type { TogetherService } from '../together/togetherService';
import type { AiService } from '../ai/aiService';
import type { NetworkSettingsService } from '../settings/networkSettingsService';
import type { AppUpdateService } from '../distribution/appUpdates';
import type {
  CatalogScope,
  DesktopSettings,
  CreateRoomInput,
  JoinRoomInput,
  RoomAction,
  PlaylistPatch,
  TrackKey,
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
import { QUALITY_ORDER } from '../../shared/storageSettings';
import type { StorageManagerService } from '../storage/storageManagerService';
import { PRO_EQ_FREQS } from '../../shared/audioSettings';
import { AudioSettingsService, readEqPreset } from '../settings/audioSettingsService';
import type { DlnaService } from '../playback/dlnaService';
import { matchQueue, readQueueImport } from '../playback/playlistImport';
import { BACKGROUND_TYPES, type BackgroundService } from '../settings/backgroundService';
import { normalizeAccelerator, RESERVED_SHORTCUTS } from '../../shared/shortcuts';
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
  deactivate(input?: { sourceId?: string }): Promise<unknown>;
  reorderActive(input: { sourceIds: string[] }): Promise<unknown>;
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
  updates?: Pick<AppUpdateService, 'read' | 'check' | 'install' | 'cancel'>;
  plugins?: PluginCommandService;
  sources?: SourceCommandService;
  dialog?: CommandDialog;
  selectImport?: (senderId: number, name: string | undefined, kind: 'nmp' | 'js' | 'any') => Promise<{ path: string; name: string } | undefined>;
  quit?: () => void;
  settingsChanged?: () => void;
  background?: BackgroundService;
  refreshLyrics?: () => Promise<import('../../shared').LyricTimeline>;
  saveDiagnostics?: () => Promise<{ fileName: string }>;
  storageManager?: StorageManagerService;
  showItemInFolder?: (path: string) => void;
  network?: NetworkSettingsService;
  ai?: AiService;
  cloud?: CloudSyncService;
  together?: TogetherService;
  copyText?: (text: string) => void;
  audio?: AudioSettingsService;
  dlna?: DlnaService;
  setSpectrum?: (active: boolean) => void;
  saveJson?: (prefix: string, data: unknown) => Promise<string>;
  checkShortcuts?: (bindings: DesktopSettings['globalShortcuts']) => void;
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

  constructor(private readonly options: CommandRegistryOptions) {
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
    this.registerUpdateCommands();
    this.registerPlayerCommands();
    this.registerQueueCommands();
    this.registerLibraryCommands();
    this.registerCatalogCommands();
    this.registerPluginCommands();
    this.registerSourceCommands();
    this.registerSettingsCommands();
    this.registerAudioCommands();
    this.registerStorageCommands();
    this.registerRemoteCommands();
    this.registerTogetherCommands();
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

  private registerUpdateCommands(): void {
    const { updates } = this.options;
    if (!updates) return;
    this.register('updates:read', async () => ({ ok: true, data: updates.read() }));
    this.register('updates:check', async () => ({ ok: true, data: await updates.check() }));
    this.register('updates:install', async (payload) => ({ ok: true, data: await updates.install(text(record(payload).id)) }));
    this.register('updates:cancel', async (payload) => {
      await updates.cancel(text(record(payload).id));
      return { ok: true, data: undefined };
    });
    this.register('updates:quit', async (payload) => {
      const release = updates.read().release;
      if (!release?.forceUpdate || release.id !== text(record(payload).id)) {
        throw new HostError('APP_UPDATE_FAILED', '更新信息已失效，请重新检查更新。');
      }
      this.quit?.();
      return { ok: true, data: undefined };
    });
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
    this.register('window:toggleFullscreen', async () => {
      this.windows.toggleFullscreen();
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
    this.register('window:setMiniExpanded', async (payload) => {
      const input = record(payload);
      const mode = input.mode === 'artwork' || input.mode === 'expanded' ? input.mode : 'compact';
      this.windows.setMiniExpanded(requiredBoolean(payload, 'expanded'), mode);
      return { ok: true, data: undefined };
    });
    this.register('window:setMiniAlwaysOnTop', async (payload) => ({
      ok: true,
      data: this.windows.setMiniAlwaysOnTop(requiredBoolean(payload, 'alwaysOnTop')),
    }));
    this.register('window:resizeMini', async (payload) => {
      const input = record(payload);
      const phase = input.phase;
      const edge = input.edge;
      const validPhases = new Set(['start', 'move', 'end']);
      const validEdges = new Set(['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw']);
      if (typeof phase !== 'string' || !validPhases.has(phase) || typeof edge !== 'string' || !validEdges.has(edge)) {
        return { ok: false, error: { code: 'UNKNOWN', message: '迷你窗口缩放参数无效', retryable: false } };
      }
      this.windows.resizeMini(
        phase as 'start' | 'move' | 'end',
        edge as 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw'
      );
      return { ok: true, data: undefined };
    });
    this.register('window:dragMini', async (payload) => {
      const input = record(payload);
      const phase = input.phase;
      if (phase !== 'start' && phase !== 'move' && phase !== 'end') {
        return { ok: false, error: { code: 'UNKNOWN', message: '迷你窗口拖动参数无效', retryable: false } };
      }
      this.windows.dragMini(phase);
      return { ok: true, data: undefined };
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
    this.register('window:setDesktopLyricInteractive', async (payload) => {
      const input = record(payload);
      this.windows.setDesktopLyricInteractive(
        requiredBoolean(payload, 'interactive'),
        input.allowWhenLocked === true
      );
      return { ok: true, data: undefined };
    });
    this.register('window:dragDesktopLyric', async (payload) => {
      const input = record(payload);
      const phase = input.phase;
      if (phase !== 'start' && phase !== 'move' && phase !== 'end' && phase !== 'center') {
        throw new HostError('UNKNOWN', 'Invalid lyric drag phase');
      }
      const dx = typeof input.dx === 'number' && Number.isFinite(input.dx) ? input.dx : 0;
      const dy = typeof input.dy === 'number' && Number.isFinite(input.dy) ? input.dy : 0;
      this.windows.dragDesktopLyric(phase, dx, dy);
      return { ok: true, data: undefined };
    });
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
    this.register('player:pause', async () => ({ ok: true, data: await this.playback.requestPause() }));
    this.register('player:resume', async () => ({ ok: true, data: await this.playback.resume() }));
    this.register('player:togglePlay', async () => ({ ok: true, data: await this.playback.toggle() }));
    this.register('player:next', async () => ({ ok: true, data: await this.playback.next() }));
    this.register('player:previous', async () => ({ ok: true, data: await this.playback.previous() }));
    this.register('player:seek', async (payload) => {
      const input = record(payload);
      return { ok: true, data: await this.playback.requestSeek(text(input.playId), number(input.positionMs, 0)) };
    });
    this.register('player:setMode', async (payload) => {
      const input = record(payload);
      return { ok: true, data: this.playback.setMode(enumValue(input.mode, ['sequential', 'shuffle', 'repeatOne'] as const)) };
    });
    this.register('player:retryCurrent', async () => ({ ok: true, data: await this.playback.retryCurrent() }));
  }

  private registerTogetherCommands(): void {
    const service = () => this.options.together ?? invalid('一起听服务不可用。');
    this.register('together:read', () => ({ ok: true, data: service().snapshot() }));
    this.register('together:create', async (input: CreateRoomInput) => ({ ok: true, data: await service().create(input) }));
    this.register('together:join', async (input: JoinRoomInput) => ({ ok: true, data: await service().join(input) }));
    this.register('together:dispatch', async (input: RoomAction) => ({ ok: true, data: await service().dispatch(input) }));
    this.register('together:align', async () => ({ ok: true, data: await service().align() }));
    this.register('together:copyRoomId', () => {
      const room = service().snapshot().snapshot?.room;
      if (!room) return fail('请先加入一起听房间。');
      if (!this.options.copyText) return fail('无法写入剪贴板，可以手动复制房间号。');
      this.options.copyText(room.roomId);
      return { ok: true, data: undefined };
    });
    this.register('together:leave', async () => ({ ok: true, data: await service().leave() }));
  }

  private registerQueueCommands(): void {
    this.register('queue:importPlaylist', async () => {
      const { matches, unmatched } = await this.pickPlaylist();
      const imported = this.playback.appendImported(matches);
      return { ok: true, data: { imported, unmatched, skipped: matches.length - imported } };
    });
    this.register('queue:exportPlaylist', async () => {
      if (!this.options.saveJson) throw new HostError('UNKNOWN', '保存服务不可用。');
      const { current, upcoming } = this.playback.queue();
      const tracks = [...(current ? [current] : []), ...upcoming].map(({ track }) => ({ id: track.id, title: track.title, artist: track.artistText, album: track.album }));
      await this.options.saveJson('noramusic-queue', { tracks });
      return { ok: true, data: { count: tracks.length } };
    });
    this.register('queue:list', () => ({ ok: true, data: this.playback.queue() }));
    this.register('queue:enqueueNext', async (payload) => {
      const input = record(payload);
      return { ok: true, data: this.playback.enqueue(readTrackKey(input.key), optionalText(input.commandId)) };
    });
    this.register('queue:enqueueBatch', (payload) => {
      const input = record(payload);
      return { ok: true, data: this.playback.enqueueBatch(batchKeys(input.keys), optionalText(input.commandId)) };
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
      const tracks = this.library.snapshot().local.tracks.filter((track) => !track.localFileMissing);
      return { ok: true, data: this.playback.refill(tracks) };
    });
  }

  private async pickPlaylist() {
    const path = await this.dialog?.pickFile({ filters: [{ name: '播放列表', extensions: ['json', 'm3u', 'm3u8'] }] });
    if (!path) throw new HostError('CANCELLED', '未选择播放列表。');
    const entries = await readQueueImport(path);
    const matches = matchQueue(entries, this.library.knownTracks());
    const name = basename(path, extname(path)).trim().slice(0, 120) || '导入的歌单';
    return { name, matches, unmatched: entries.length - matches.length };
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
      const input = record(payload);
      const keys = input.keys !== undefined ? batchKeys(input.keys) : input.initialTrackKey === undefined ? [] : [readTrackKey(input.initialTrackKey)];
      return { ok: true, data: await this.library.createPlaylist(input.name as string, keys) };
    });
    this.register('library:importPlaylist', async () => {
      const { name, matches, unmatched } = await this.pickPlaylist();
      if (!matches.length) throw new HostError('UNKNOWN', unmatched
        ? `未匹配 ${unmatched} 首曲目，请先将对应音频添加到本地库或收藏。`
        : '该文件没有可导入的曲目。');
      const playlist = await this.library.createPlaylist(name, matches.map((track) => track.key));
      return { ok: true, data: { playlist, unmatched } };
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
    this.register('library:addTracksToPlaylist', async (payload) => {
      const input = record(payload);
      return { ok: true, data: await this.library.addTracksToPlaylist(text(input.playlistId), batchKeys(input.keys)) };
    });
    this.register('library:removeTracksFromPlaylist', async (payload) => {
      const input = record(payload);
      return { ok: true, data: await this.library.removeTracksFromPlaylist(text(input.playlistId), batchKeys(input.keys)) };
    });
    this.register('library:pickPlaylistCover', async (payload) => {
      const id = text(record(payload).playlistId);
      if (!this.library.playlist(id)?.playlist.custom) invalid('只能编辑自建歌单的封面。');
      const path = await this.dialog?.pickFile({ filters: [{ name: '歌单封面', extensions: ['jpg', 'jpeg', 'png', 'webp'] }] });
      if (!path) throw new HostError('CANCELLED', '未选择封面。');
      return { ok: true, data: await this.library.stagePlaylistCover(id, path) };
    });
    this.register('library:updatePlaylist', async (payload) => {
      const input = record(payload);
      return { ok: true, data: await this.library.updatePlaylist(text(input.playlistId), record(input.patch) as PlaylistPatch) };
    });
    this.register('library:reorderPlaylist', async (payload) => {
      const input = record(payload);
      return { ok: true, data: await this.library.reorderPlaylist(text(input.playlistId), input.trackIds as string[]) };
    });
    this.register('library:reorderPlaylists', async (payload) => {
      const input = record(payload);
      return { ok: true, data: await this.library.reorderPlaylists(input.playlistIds as string[]) };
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
    this.register('library:rescanRoot', async (payload) => ({
      ok: true, data: await this.library.rescanRoot(payload === undefined ? undefined : text(record(payload).rootId)),
    }));
    this.register('library:removeRoot', async (payload) => ({
      ok: true, data: await this.library.removeRoot(text(record(payload).rootId)),
    }));
    this.register('library:relocateLocalFile', async (payload) => {
      const input = record(payload);
      const file = await this.dialog?.pickFile({ filters: [{ name: '音频', extensions: ['mp3', 'm4a', 'aac', 'flac', 'wav', 'ogg', 'opus'] }] });
      if (!file) throw new HostError('CANCELLED', '未选择音频文件。');
      const snapshot = await this.library.relocate(text(input.fileId), file);
      return { ok: true, data: snapshot };
    });
    this.register('library:revealLocalFile', async (payload) => {
      const key = readTrackKey(record(payload).key);
      if (key.kind !== 'local') invalid('请选择本地曲目。');
      const show = this.options.showItemInFolder ?? invalid('无法打开文件管理器。');
      const { path } = await this.library.mediaFor(key);
      show(path);
      return { ok: true, data: undefined };
    });
    this.register('library:removeRecent', async (payload) => ({
      ok: true, data: await this.library.removeRecent(text(record(payload).playId)),
    }));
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
    this.register('catalog:resolveExternalPlaylist', async (payload) => {
      const input = record(payload);
      return {
        ok: true,
        data: await this.catalog.resolveExternalPlaylist(
          text(input.input, 2048),
          input.pluginId == null ? undefined : optionalText(input.pluginId, 128) ?? invalid(),
        ),
      };
    });
    this.register('lyrics:getTimeline', async (payload) => {
      const playId = optionalText(record(payload).playId);
      const player = this.playback.snapshot();
      if (playId && playId !== player.playId) throw new HostError('STALE_REVISION', '当前歌曲已切换。', true);
      return { ok: true, data: this.runtime.snapshot().lyrics };
    });
    this.register('lyrics:refresh', async (payload) => {
      const playId = optionalText(record(payload).playId);
      if (playId && playId !== this.playback.snapshot().playId) throw new HostError('STALE_REVISION', '当前歌曲已切换。', true);
      return { ok: true, data: await this.options.refreshLyrics?.() ?? this.runtime.snapshot().lyrics };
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
      const input = record(payload ?? {});
      const kind = input.kindHint === 'js' || input.kindHint === 'nmp' ? input.kindHint : 'any';
      const senderId = context.senderId ?? -1;
      const file = await this.selectImport?.(senderId, optionalText(input.fileName, 260), kind);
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
      const name = optionalText(record(payload ?? {}).fileName, 260);
      const senderId = context.senderId ?? -1;
      if (name) {
        const draft = this.plugins?.takeLxDraft(senderId, name);
        if (draft) return { ok: true, data: await this.sources.importVerified(name, draft) };
      }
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
    this.register('sources:deactivate', async (payload) => {
      if (!this.sources) return fail('Source host is not available');
      const { sourceId } = record(payload ?? {});
      return { ok: true, data: await this.sources.deactivate({ sourceId: sourceId === undefined ? undefined : text(sourceId) }) };
    });
    this.register('sources:reorderActive', async (payload) => this.sources
      ? { ok: true, data: await this.sources.reorderActive({
        sourceIds: requiredStringArray(record(payload).sourceIds, 256),
      }) }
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

  private registerStorageCommands(): void {
    const service = () => this.options.storageManager ?? invalid('下载和缓存服务不可用。');
    this.register('storage:read', async () => ({ ok: true, data: await service().refresh() }));
    this.register('storage:setDirectory', async (payload) => {
      const input = record(payload);
      const kind = enumValue(input.kind, ['cache', 'download'] as const);
      const path = input.path === undefined ? await this.dialog?.pickFolder() : input.path;
      if (path === undefined) throw new HostError('CANCELLED', '未选择目录。');
      if (typeof path !== 'string' || path.length > 4096) invalid('目录路径无效。');
      return { ok: true, data: await service().setDirectory(kind, path.trim()) };
    });
    this.register('storage:clearCache', async (payload) => {
      const { key, scope } = record(payload);
      if (scope !== undefined) {
        if (key !== undefined) invalid('清理范围无效。');
        return { ok: true, data: await service().clearOther(enumValue(scope, ['artwork', 'inactive'] as const)) };
      }
      return { ok: true, data: await service().clear(key === undefined ? undefined : readTrackKey(key)) };
    });
    this.register('storage:clearCacheTracks', async (payload) => ({
      ok: true, data: await service().clearTracks(batchKeys(record(payload).keys)),
    }));
    this.register('storage:deleteDownloads', async (payload) => ({
      ok: true, data: await service().deleteDownloads(batchKeys(record(payload).keys)),
    }));
    this.register('storage:download', async (payload) => {
      const input = record(payload);
      const quality = input.quality === undefined ? this.settings.snapshot().prefQuality : enumValue(input.quality, QUALITY_ORDER);
      if (input.keys !== undefined) {
        const keys = batchKeys(input.keys);
        const tracks = keys.flatMap((key) => {
          if (key.kind !== 'remote') return [];
          return this.library.track(key) ?? invalid('有曲目的信息已失效，请刷新后重试。');
        });
        if (!tracks.length) return { ok: true, data: { added: 0, skipped: keys.length } };
        const result = await service().start(tracks, quality);
        return { ok: true, data: { ...result, skipped: result.skipped + keys.length - tracks.length } };
      }
      if (input.key && input.playlistId) invalid('请选择一个曲目或歌单。');
      if (input.key) {
        const track = this.library.track(readTrackKey(input.key));
        if (!track) invalid('找不到所选曲目。');
        return { ok: true, data: await service().start([track], quality) };
      }
      const id = text(input.playlistId, 512);
      const detail = this.library.playlist(id) ?? await this.catalog.playlist({ kind: 'all' }, id);
      return { ok: true, data: await service().start(detail.tracks, quality) };
    });
    this.register('storage:manageDownload', async (payload) => {
      const input = record(payload);
      return { ok: true, data: await service().manage(text(input.id), enumValue(input.action, ['cancel', 'retry', 'delete'] as const)) };
    });
    this.register('storage:revealDownload', async (payload) => {
      const show = this.options.showItemInFolder ?? invalid('无法打开文件管理器。');
      show(await service().downloads.pathForCompleted(text(record(payload).taskId)));
      return { ok: true, data: undefined };
    });
  }

  private registerAudioCommands(): void {
    const audio = () => this.options.audio ?? invalid('音频设备服务不可用。');
    const dlna = () => this.options.dlna ?? invalid('投屏服务不可用。');
    const device = (payload: unknown) => {
      const id = record(payload).deviceId;
      return typeof id === 'string' && id.length <= 256 ? id : invalid('音频输出标识无效。');
    };
    this.register('audio:outputs', () => ({ ok: true, data: audio().snapshot() }));
    this.register('audio:setOutput', async (payload) => ({ ok: true, data: await audio().setOutput(device(payload)) }));
    this.register('audio:assignOutput', async (payload) => ({ ok: true, data: await audio().assign(enumValue(record(payload).slot, ['A', 'B'] as const), device(payload)) }));
    this.register('audio:toggleAB', async () => ({ ok: true, data: await audio().toggle() }));
    this.register('audio:testOutput', async (payload) => ({ ok: true, data: await audio().test(device(payload)) }));
    this.register('audio:setSpectrum', (payload) => {
      this.options.setSpectrum?.(flag(record(payload).active));
      return { ok: true, data: undefined };
    });
    this.register('audio:importEq', async () => {
      const path = await this.dialog?.pickFile({ filters: [{ name: '均衡器配置', extensions: ['json'] }] });
      if (!path) throw new HostError('CANCELLED', '未选择均衡器配置。');
      const data = await this.settings.patch(await readEqPreset(path));
      this.settingsChanged?.();
      return { ok: true, data };
    });
    this.register('audio:exportEq', async () => {
      if (!this.options.saveJson) throw new HostError('UNKNOWN', '保存服务不可用。');
      const { proEqPreset, proEqVals } = this.settings.snapshot();
      await this.options.saveJson('noramusic-eq', { preset: proEqPreset, bands: PRO_EQ_FREQS, values: proEqVals });
      return { ok: true, data: undefined };
    });
    this.register('audio:dlna', () => ({ ok: true, data: dlna().snapshot() }));
    this.register('audio:scanDlna', async () => ({ ok: true, data: await dlna().scan() }));
    this.register('audio:cast', async (payload) => {
      const id = record(payload).id;
      return { ok: true, data: await dlna().connect(id === null ? null : text(id, 512), () => [this.playback.snapshot(), this.playback.mediaReference()]) };
    });
  }

  private registerRemoteCommands(): void {
    if (this.options.cloud) {
      const cloud = this.options.cloud;
      this.register('cloud:read', () => ({ ok: true, data: cloud.snapshot() }));
      this.register('cloud:testServer', async (input) => ({ ok: true, data: await cloud.testServer(input) }));
      this.register('cloud:saveServer', async (input) => {
        const data = await cloud.saveServer(input);
        this.settingsChanged?.();
        return { ok: true, data };
      });
      this.register('cloud:signIn', async (input) => ({ ok: true, data: await cloud.signIn(input) }));
      this.register('cloud:register', async (input) => ({ ok: true, data: await cloud.signIn(input, true) }));
      this.register('cloud:signOut', async () => ({ ok: true, data: await cloud.signOut() }));
      this.register('cloud:account', async () => ({ ok: true, data: await cloud.account() }));
      this.register('cloud:sync', async () => ({ ok: true, data: await cloud.syncNow() }));
    }
    if (this.options.network) {
      const network = this.options.network;
      this.register('network:read', () => ({ ok: true, data: network.state() }));
      this.register('network:testProxy', async (input) => ({ ok: true, data: await network.test(input) }));
      this.register('network:save', async (input) => {
        const data = await network.save(input);
        this.settingsChanged?.();
        return { ok: true, data };
      });
    }
    if (this.options.ai) {
      const ai = this.options.ai;
      this.register('ai:read', () => ({ ok: true, data: ai.state() }));
      this.register('ai:test', async (input) => ({ ok: true, data: await ai.test(input) }));
      this.register('ai:models', async (input) => ({ ok: true, data: await ai.listModels(input) }));
      this.register('ai:chat', async (input) => ({ ok: true, data: await ai.chat(input) }));
      this.register('ai:cancel', () => {
        ai.cancel();
        return { ok: true, data: undefined };
      });
      this.register('ai:clearSession', () => {
        ai.clearSession();
        return { ok: true, data: undefined };
      });
      this.register('ai:save', async (input) => {
        const data = await ai.save(input);
        this.settingsChanged?.();
        return { ok: true, data };
      });
    }
  }

  private registerSettingsCommands(): void {
    this.register('settings:migrateLegacy', async (input) => {
      const before = this.settings.snapshot();
      const data = await this.settings.migrateLegacy(() => prepareLegacySettings(input));
      if (data.cacheDir !== before.cacheDir || data.downloadDir !== before.downloadDir) await this.options.storageManager?.refreshDirectories();
      this.settingsChanged?.();
      return { ok: true, data };
    });
    this.register('settings:read', () => ({ ok: true, data: this.settings.snapshot() }));
    this.register('settings:patch', async (payload, context) => {
      const patch = record(payload) as Partial<DesktopSettings>;
      if (['proxyMode', 'proxyHost', 'proxyPort', 'proxyUser', 'trustSystemCert', 'aiProvider', 'aiBaseUrl', 'aiModel', 'cloudServerUrl'].some((key) => Object.hasOwn(patch, key))) invalid('请使用相应的服务配置命令。');
      if (['cacheDir', 'downloadDir'].some((key) => Object.hasOwn(patch, key))) invalid('请通过目录设置验证并保存。');
      if (['outputDevice', 'abActive', 'abDeviceA', 'abDeviceB'].some((key) => Object.hasOwn(patch, key))) invalid('请使用音频输出命令。');
      if (['bgSrc', 'bgIsVideo', 'bgFileName'].some((key) => Object.hasOwn(patch, key))) invalid('请通过文件选择器或背景预设来更换背景。');
      if (patch.globalShortcuts !== undefined) {
        if (!Array.isArray(patch.globalShortcuts) || patch.globalShortcuts.length > 32) invalid('快捷键列表无效。');
        const keys = new Set<string>();
        for (const row of patch.globalShortcuts) {
          const input = record(row);
          const shortcut = typeof input.keys === 'string' && normalizeAccelerator(input.keys, process.platform === 'darwin');
          if (shortcut === false || shortcut === null || (shortcut && (keys.has(shortcut) || RESERVED_SHORTCUTS.has(shortcut)))) {
            invalid('该组合键无效、已被使用或由应用保留。');
          }
          if (shortcut) keys.add(shortcut);
        }
        if (patch.globalKeysEnabled ?? this.settings.snapshot().globalKeysEnabled) this.options.checkShortcuts?.(patch.globalShortcuts);
      }
      const settings = await this.settings.patch(patch);
      this.settingsChanged?.();
      return { ok: true, data: this.runtime.settingsForRole(context.role, this.settingsChanged ? undefined : settings) };
    });
    this.register('settings:resetShortcuts', async (_payload, context) => {
      const settings = await this.settings.resetShortcuts();
      this.settingsChanged?.();
      return { ok: true, data: this.runtime.settingsForRole(context.role, this.settingsChanged ? undefined : settings) };
    });
    this.register('settings:resetLyrics', async () => {
      const settings = await this.settings.resetLyrics();
      this.settingsChanged?.();
      return { ok: true, data: settings };
    });
    const changeBackground = async (change: (service: BackgroundService) => Promise<DesktopSettings>) => {
      if (!this.options.background) throw new HostError('UNKNOWN', '背景文件服务不可用。');
      const data = await change(this.options.background);
      this.settingsChanged?.();
      return { ok: true as const, data };
    };
    this.register('settings:importBackground', async () => changeBackground(async (service) => {
      const path = await this.dialog?.pickFile({ filters: [{ name: '背景图片和视频', extensions: Object.keys(BACKGROUND_TYPES) }] });
      if (!path) throw new HostError('CANCELLED', '未选择背景文件。');
      return service.import(path);
    }));
    this.register('settings:useBackgroundPreset', async (payload) => changeBackground((service) => service.preset(text(record(payload).src, 256))));
    this.register('settings:clearBackground', async () => changeBackground((service) => service.clear()));
    this.register('diagnostics:saveSummary', async () => this.options.saveDiagnostics
      ? { ok: true, data: await this.options.saveDiagnostics() } : fail('Diagnostics are not available'));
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

function batchKeys(value: unknown): TrackKey[] {
  if (!Array.isArray(value) || !value.length || value.length > 20_000) invalid('曲目列表无效。');
  return value.map(readTrackKey);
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
