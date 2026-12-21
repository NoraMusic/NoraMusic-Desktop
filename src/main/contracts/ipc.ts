import type { WindowRole } from '../../shared';
import type { DesktopError, Result, TopicName } from '../../shared';
import { QUALITY_ORDER } from '../../shared/storageSettings';
import { ROOM_TEXT_MAX, roomEntryError, utf8Length } from '../../shared/together';
import { isLibraryPlaylistId } from '../library/playlistId';

export const IPC_INVOKE = 'nora:invoke';
export const IPC_TOPIC = 'nora:topic';
export const IPC_FILE_SELECTED = 'nora:file-selected';
export const TOPICS = [
  'player.changed', 'player.position', 'queue.changed', 'lyrics.changed', 'library.changed',
  'catalog.searchChanged', 'plugins.changed', 'sources.changed', 'settings.changed', 'window.changed', 'audio.outputs', 'audio.spectrum', 'audio.dlna', 'storage.changed', 'cloud.changed',
  'together.changed', 'updates.changed', 'ai.stream',
] as const satisfies readonly TopicName[];

const topics = new Set<string>(TOPICS);

export function isTopicName(value: unknown): value is TopicName {
  return typeof value === 'string' && topics.has(value);
}

export function canReadTopic(role: WindowRole, topic: TopicName): boolean {
  if (role === 'main') return true;
  return topic === 'player.changed' || topic === 'player.position' || topic === 'lyrics.changed'
    || topic === 'settings.changed' || topic === 'window.changed'
    || (role === 'mini' && (topic === 'library.changed' || topic === 'queue.changed'));
}

export const IPC_CHANNELS = [
  'app:bootstrap',
  'updates:read',
  'updates:check',
  'updates:install',
  'updates:cancel',
  'updates:quit',
  'window:minimize',
  'window:toggleMaximize',
  'window:toggleFullscreen',
  'window:close',
  'window:toggleMiniMode',
  'window:setMiniExpanded',
  'window:setMiniAlwaysOnTop',
  'window:resizeMini',
  'window:dragMini',
  'window:showMain',
  'window:toggleDesktopLyric',
  'window:setDesktopLyricLocked',
  'window:setDesktopLyricInteractive',
  'window:dragDesktopLyric',
  'player:playTrack',
  'player:playPlaylist',
  'player:playTrackList',
  'player:pause',
  'player:resume',
  'player:togglePlay',
  'player:next',
  'player:previous',
  'player:seek',
  'player:setVolume',
  'player:toggleMute',
  'player:setMode',
  'player:retryCurrent',
  'audio:outputs', 'audio:setOutput', 'audio:assignOutput', 'audio:toggleAB', 'audio:testOutput', 'audio:setSpectrum',
  'audio:importEq', 'audio:exportEq', 'audio:dlna', 'audio:scanDlna', 'audio:cast',
  'queue:importPlaylist', 'queue:exportPlaylist',
  'queue:list',
  'queue:enqueueNext',
  'queue:enqueueBatch',
  'queue:moveToTop',
  'queue:remove',
  'queue:clearUpcoming',
  'queue:refillRecommended',
  'library:setFavorite',
  'library:createPlaylist',
  'library:importPlaylist',
  'library:deletePlaylist',
  'library:addToPlaylist',
  'library:removeFromPlaylist',
  'library:pickPlaylistCover', 'library:updatePlaylist', 'library:reorderPlaylist', 'library:reorderPlaylists',
  'library:addTracksToPlaylist', 'library:removeTracksFromPlaylist',
  'library:getPlaylistDetail',
  'library:importLocalFolder',
  'library:cancelLocalScan',
  'library:rescanRoot', 'library:removeRoot',
  'library:relocateLocalFile',
  'library:revealLocalFile',
  'library:removeRecent',
  'catalog:search',
  'catalog:cancelSearch',
  'catalog:getHome',
  'catalog:getDiscover',
  'catalog:getPlaylist',
  'catalog:resolveExternalPlaylist',
  'lyrics:getTimeline',
  'lyrics:setOffset',
  'lyrics:refresh',
  'plugins:list',
  'plugins:preflightImport',
  'plugins:installFromStore',
  'plugins:confirmLocalInstall',
  'plugins:setEnabled',
  'plugins:revokePermission',
  'plugins:updatePlugin',
  'plugins:updateAll',
  'plugins:rollbackPlugin',
  'plugins:uninstallPlugin',
  'plugins:addRepo',
  'plugins:removeRepo',
  'plugins:syncRepo',
  'sources:list',
  'sources:importFromUrl',
  'sources:importFromFile',
  'sources:approveOrigins',
  'sources:activate',
  'sources:deactivate',
  'sources:reorderActive',
  'sources:testSource',
  'sources:testAllSources',
  'sources:removeSource',
  'storage:read', 'storage:setDirectory', 'storage:clearCache', 'storage:download', 'storage:manageDownload', 'storage:revealDownload',
  'storage:clearCacheTracks', 'storage:deleteDownloads',
  'network:read', 'network:save', 'network:testProxy',
  'ai:read', 'ai:save', 'ai:test', 'ai:models', 'ai:chat', 'ai:cancel', 'ai:clearSession',
  'cloud:read', 'cloud:testServer', 'cloud:saveServer', 'cloud:signIn', 'cloud:register', 'cloud:signOut', 'cloud:account', 'cloud:sync',
  'together:read', 'together:create', 'together:join', 'together:dispatch', 'together:align', 'together:copyRoomId', 'together:leave',
  'settings:migrateLegacy',
  'settings:read',
  'settings:patch',
  'settings:resetShortcuts',
  'settings:resetLyrics',
  'settings:importBackground',
  'settings:useBackgroundPreset',
  'settings:clearBackground',
  'diagnostics:saveSummary',
  'diagnostics:exportSummary',
] as const;

export type IpcChannel = (typeof IPC_CHANNELS)[number];

const channelSet = new Set<string>(IPC_CHANNELS);

const lyricAllowedChannels = new Set<IpcChannel>([
  'app:bootstrap',
  'player:pause',
  'player:resume',
  'player:togglePlay',
  'player:next',
  'player:previous',
  'player:seek',
  'player:setVolume',
  'player:toggleMute',
  'lyrics:getTimeline',
  'settings:patch',
  'window:toggleDesktopLyric',
  'window:setDesktopLyricLocked',
  'window:setDesktopLyricInteractive',
  'window:dragDesktopLyric',
]);

const miniAllowedChannels = new Set<IpcChannel>([
  'app:bootstrap',
  'player:playTrack',
  'player:pause',
  'player:resume',
  'player:togglePlay',
  'player:next',
  'player:previous',
  'player:seek',
  'player:setMode',
  'player:setVolume',
  'player:toggleMute',
  'queue:list',
  'queue:moveToTop',
  'queue:remove',
  'queue:clearUpcoming',
  'window:showMain',
  'window:toggleMiniMode',
  'window:setMiniExpanded',
  'window:setMiniAlwaysOnTop',
  'window:resizeMini',
  'window:dragMini',
  'window:toggleDesktopLyric',
  'window:setDesktopLyricLocked',
  'library:setFavorite',
]);

export interface IpcSenderContext {
  role: WindowRole;
  senderId?: number;
  isMainFrame: boolean;
  origin: string;
  expectedOrigin: string;
}

function error(code: DesktopError['code'], message: string): Result<void> {
  return {
    ok: false,
    error: {
      code,
      message,
      retryable: false,
    },
  };
}

export function isIpcChannel(value: unknown): value is IpcChannel {
  return typeof value === 'string' && channelSet.has(value);
}

export function validateIpcRequest(
  channel: unknown,
  payload: unknown,
  context: IpcSenderContext
): Result<void> {
  if (!isIpcChannel(channel)) {
    return error('UNKNOWN', 'IPC channel is not registered');
  }

  if (!context.isMainFrame || context.origin !== context.expectedOrigin) {
    return error('UNKNOWN', 'IPC request sender is not trusted');
  }

  if (context.role === 'main') {
    return validatePayload(channel, payload);
  }

  const allowed = context.role === 'mini' ? miniAllowedChannels : lyricAllowedChannels;
  if (!allowed.has(channel)) {
    return error('UNKNOWN', 'This window is not allowed to call the channel');
  }
  const lyricAllowedSettings = new Set([
    'dlStyle',
    'dlFontSize',
    'dlSubMode',
    'dlBgAlpha',
    'lrcSize',
    'lrcShowTrans',
    'lrcDoubleLine',
    'lrcWordByWord',
    'lyricOffsetMs',
  ]);
  if (context.role === 'lyric' && channel === 'settings:patch'
    && (!payload || typeof payload !== 'object'
      || Object.keys(payload).some((key) => !lyricAllowedSettings.has(key)))) {
    return error('UNKNOWN', 'The lyric window may edit only its appearance');
  }

  return validatePayload(channel, payload);
}

function validatePayload(channel: IpcChannel, payload: unknown): Result<void> {
  const badLibraryInput = () => error('UNKNOWN', '曲库操作的参数无效。');
  switch (channel) {
    case 'updates:read': case 'updates:check':
      if (payload !== undefined) return error('UNKNOWN', '应用更新参数无效。');
      break;
    case 'updates:install': case 'updates:cancel': case 'updates:quit':
      if (!hasOnlyFields(payload, ['id'], (v) => isOpaqueId(v.id))) return error('UNKNOWN', '应用更新标识无效。');
      break;
    case 'together:read': case 'together:align': case 'together:copyRoomId': case 'together:leave':
      if (payload !== undefined) return error('UNKNOWN', '房间操作的参数无效。');
      break;
    case 'together:create': case 'together:join': {
      const kind = channel === 'together:create' ? 'create' : 'join';
      const allowed = kind === 'create' ? ['type', 'name', 'joinPolicy', 'accessCode', 'playbackPermission', 'songRequestPolicy'] : ['roomId', 'accessCode'];
      if (!fields(payload, allowed, () => true)) return error('UNKNOWN', '房间设置无效。');
      const issue = roomEntryError(payload as Record<string, unknown>, kind);
      if (issue) return error('UNKNOWN', issue);
      break;
    }
    case 'together:dispatch':
      if (!roomAction(payload)) return error('UNKNOWN', '房间操作的参数无效。');
      break;
    case 'sources:deactivate':
      if (payload !== undefined && !fields(payload, ['sourceId'], (v) => v.sourceId === undefined || isBoundedString(v.sourceId, 128))) {
        return error('UNKNOWN', '音乐源标识无效。');
      }
      break;
    case 'sources:reorderActive':
      if (!hasOnlyFields(payload, ['sourceIds'], (v) => Array.isArray(v.sourceIds) && v.sourceIds.length <= 256
        && v.sourceIds.every((id) => isBoundedString(id, 128)) && new Set(v.sourceIds).size === v.sourceIds.length)) {
        return error('UNKNOWN', '音乐源优先级列表无效。');
      }
      break;
    case 'queue:enqueueBatch':
      if (!fields(payload, ['keys', 'commandId'], (v) => keyBatch(v.keys) && (v.commandId === undefined || isOpaqueId(v.commandId)))) return badLibraryInput();
      break;
    case 'library:addTracksToPlaylist': case 'library:removeTracksFromPlaylist':
      if (!hasOnlyFields(payload, ['playlistId', 'keys'], (v) => isLibraryPlaylistId(v.playlistId) && keyBatch(v.keys))) return badLibraryInput();
      break;
    case 'library:pickPlaylistCover':
      if (!hasOnlyFields(payload, ['playlistId'], (v) => isLibraryPlaylistId(v.playlistId))) return badLibraryInput();
      break;
    case 'library:reorderPlaylist':
      if (!hasOnlyFields(payload, ['playlistId', 'trackIds'], (v) => isLibraryPlaylistId(v.playlistId) && Array.isArray(v.trackIds)
        && v.trackIds.length <= 100_000 && v.trackIds.every((id) => isBoundedString(id, 720) && /^(?:local|remote):[^\\\0]+$/.test(id))
        && new Set(v.trackIds).size === v.trackIds.length)) return badLibraryInput();
      break;
    case 'library:reorderPlaylists':
      if (!hasOnlyFields(payload, ['playlistIds'], (v) => Array.isArray(v.playlistIds) && v.playlistIds.length <= 2000
        && v.playlistIds.every((id) => isLibraryPlaylistId(id) || (typeof id === 'string' && id.startsWith('cloud-v1-') && /^[\w-]{1,128}$/.test(id.slice('cloud-v1-'.length))))
        && new Set(v.playlistIds).size === v.playlistIds.length)) return badLibraryInput();
      break;
    case 'library:updatePlaylist':
      if (!hasOnlyFields(payload, ['playlistId', 'patch'], (v) => isLibraryPlaylistId(v.playlistId) && fields(v.patch, ['name', 'description', 'coverToken'], (p) =>
        Object.values(p).some((value) => value !== undefined)
        && (p.name === undefined || typeof p.name === 'string' && Boolean(p.name.trim()) && Array.from(p.name).length <= 120 && !p.name.includes('\0'))
        && (p.description === undefined || typeof p.description === 'string' && Array.from(p.description).length <= 2048 && !p.description.includes('\0'))
        && (p.coverToken === undefined || p.coverToken === null || isOpaqueId(p.coverToken))))) return badLibraryInput();
      break;
    case 'library:createPlaylist':
      if (!fields(payload, ['name', 'initialTrackKey', 'keys'], (v) => typeof v.name === 'string' && Boolean(v.name.trim())
        && Array.from(v.name).length <= 120 && !v.name.includes('\0')
        && (v.initialTrackKey === undefined || trackKey(v.initialTrackKey))
        && (v.keys === undefined || v.initialTrackKey === undefined && keyBatch(v.keys)))) return badLibraryInput();
      break;
    case 'library:rescanRoot':
      if (payload !== undefined && !hasOnlyFields(payload, ['rootId'], (v) => isOpaqueId(v.rootId))) return badLibraryInput();
      break;
    case 'library:removeRoot':
      if (!hasOnlyFields(payload, ['rootId'], (v) => isOpaqueId(v.rootId))) return badLibraryInput();
      break;
    case 'library:removeRecent':
      if (!hasOnlyFields(payload, ['playId'], (v) => isBoundedString(v.playId, 128))) return badLibraryInput();
      break;
    case 'storage:clearCacheTracks': case 'storage:deleteDownloads':
      if (!hasOnlyFields(payload, ['keys'], (v) => keyBatch(v.keys))) return badLibraryInput();
      break;
    case 'storage:download':
      if (!fields(payload, ['key', 'keys', 'playlistId', 'quality'], (v) =>
        [v.key, v.keys, v.playlistId].filter((item) => item !== undefined).length === 1
        && (v.key === undefined || trackKey(v.key)) && (v.keys === undefined || keyBatch(v.keys))
        && (v.playlistId === undefined || isBoundedString(v.playlistId, 512))
        && (v.quality === undefined || QUALITY_ORDER.some((quality) => quality === v.quality)))) return badLibraryInput();
      break;
  }
  if (channel === 'storage:revealDownload' && !hasOnlyFields(payload, ['taskId'], (value) => isOpaqueId(value.taskId))) {
    return error('UNKNOWN', '下载任务标识无效。');
  }
  if (channel === 'library:revealLocalFile' && !hasOnlyFields(payload, ['key'], (value) =>
    hasOnlyFields(value.key, ['kind', 'fileId'], (key) => key.kind === 'local' && isOpaqueId(key.fileId)))) {
    return error('UNKNOWN', '本地曲目标识无效。');
  }
  if (payload === undefined || payload === null) return { ok: true, data: undefined };
  if (typeof payload !== 'object' || Array.isArray(payload)) {
    return error('UNKNOWN', `Payload for ${channel} must be an object`);
  }

  const value = payload as Record<string, unknown>;
  if (value.requestId !== undefined && !isBoundedString(value.requestId, 128)) {
    return error('UNKNOWN', 'requestId is invalid');
  }
  if (value.commandId !== undefined && !isBoundedString(value.commandId, 128)) {
    return error('UNKNOWN', 'commandId is invalid');
  }
  if (value.playId !== undefined && value.playId !== null && !isBoundedString(value.playId, 128)) {
    return error('UNKNOWN', 'playId is invalid');
  }
  if ('positionMs' in value && !isFiniteNonNegativeNumber(value.positionMs)) {
    return error('UNKNOWN', 'positionMs is invalid');
  }
  if ('volume' in value && (!isFiniteNonNegativeNumber(value.volume) || Number(value.volume) > 100)) {
    return error('UNKNOWN', 'volume must be between 0 and 100');
  }
  return { ok: true, data: undefined };
}

function hasOnlyFields(value: unknown, fields: string[], validate: (value: Record<string, unknown>) => boolean): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  if (Object.keys(value).length !== fields.length || !fields.every((field) => Object.hasOwn(value, field))) return false;
  return validate(value as Record<string, unknown>);
}

function fields(value: unknown, allowed: string[], validate: (value: Record<string, unknown>) => boolean): boolean {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).every((field) => allowed.includes(field)) && validate(value as Record<string, unknown>));
}

function trackKey(value: unknown): boolean {
  return hasOnlyFields(value, ['kind', 'fileId'], (key) => key.kind === 'local' && isOpaqueId(key.fileId))
    || hasOnlyFields(value, ['kind', 'platform', 'trackId'], (key) => key.kind === 'remote'
      && typeof key.platform === 'string' && /^[a-z0-9._-]{1,128}$/.test(key.platform)
      && isBoundedString(key.trackId, 512) && Boolean(key.trackId.trim()) && !key.trackId.includes('\0'));
}

function keyBatch(value: unknown): value is unknown[] {
  return Array.isArray(value) && value.length >= 1 && value.length <= 20_000 && value.every(trackKey);
}

function roomAction(payload: unknown): boolean {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return false;
  const input = payload as Record<string, unknown>;
  switch (input.kind) {
    case 'add':
      return fields(input, ['kind', 'key', 'afterItemId'], (v) => trackKey(v.key) && (v.afterItemId === undefined || isOpaqueId(v.afterItemId)));
    case 'play': case 'pause': case 'seek':
      return hasOnlyFields(input, ['kind', 'roomItemId', 'positionMs'], (v) => isOpaqueId(v.roomItemId)
        && isFiniteNonNegativeNumber(v.positionMs) && Number.isSafeInteger(v.positionMs));
    case 'remove':
      return hasOnlyFields(input, ['kind', 'roomItemId'], (v) => isOpaqueId(v.roomItemId));
    case 'move':
      return hasOnlyFields(input, ['kind', 'roomItemId', 'afterItemId'], (v) =>
        isOpaqueId(v.roomItemId) && (v.afterItemId === null || isOpaqueId(v.afterItemId)) && v.afterItemId !== v.roomItemId);
    case 'review':
      return hasOnlyFields(input, ['kind', 'requestId', 'approve'], (v) => isOpaqueId(v.requestId) && typeof v.approve === 'boolean');
    case 'transfer':
      return hasOnlyFields(input, ['kind', 'targetUserId'], (v) => isOpaqueId(v.targetUserId));
    case 'chat':
      return hasOnlyFields(input, ['kind', 'text'], (v) => isBoundedString(v.text, ROOM_TEXT_MAX) && Boolean(v.text.trim()) && utf8Length(v.text) <= ROOM_TEXT_MAX);
    default:
      return false;
  }
}

function isOpaqueId(value: unknown): boolean {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value);
}

function isBoundedString(value: unknown, maximumLength: number): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= maximumLength;
}

function isFiniteNonNegativeNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}
