import type { WindowRole } from '../../shared';
import type { DesktopError, Result, TopicName } from '../../shared';

export const IPC_INVOKE = 'nora:invoke';
export const IPC_TOPIC = 'nora:topic';
export const IPC_FILE_SELECTED = 'nora:file-selected';
export const TOPICS = [
  'player.changed', 'player.position', 'queue.changed', 'lyrics.changed', 'library.changed',
  'catalog.searchChanged', 'plugins.changed', 'sources.changed', 'settings.changed', 'window.changed',
] as const satisfies readonly TopicName[];

const topics = new Set<string>(TOPICS);

export function isTopicName(value: unknown): value is TopicName {
  return typeof value === 'string' && topics.has(value);
}

export function canReadTopic(role: WindowRole, topic: TopicName): boolean {
  if (role === 'main') return true;
  return topic === 'player.changed' || topic === 'player.position' || topic === 'lyrics.changed'
    || topic === 'settings.changed' || topic === 'window.changed'
    || (role === 'mini' && topic === 'library.changed');
}

export const IPC_CHANNELS = [
  'app:bootstrap',
  'window:minimize',
  'window:toggleMaximize',
  'window:close',
  'window:toggleMiniMode',
  'window:showMain',
  'window:toggleDesktopLyric',
  'window:setDesktopLyricLocked',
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
  'queue:list',
  'queue:enqueueNext',
  'queue:moveToTop',
  'queue:remove',
  'queue:clearUpcoming',
  'queue:refillRecommended',
  'library:setFavorite',
  'library:createPlaylist',
  'library:deletePlaylist',
  'library:addToPlaylist',
  'library:removeFromPlaylist',
  'library:getPlaylistDetail',
  'library:importLocalFolder',
  'library:cancelLocalScan',
  'library:relocateLocalFile',
  'catalog:search',
  'catalog:cancelSearch',
  'catalog:getHome',
  'catalog:getDiscover',
  'catalog:getPlaylist',
  'lyrics:getTimeline',
  'lyrics:setOffset',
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
  'sources:testSource',
  'sources:testAllSources',
  'sources:removeSource',
  'settings:read',
  'settings:patch',
  'settings:resetShortcuts',
  'settings:resetLyrics',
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
]);

const miniAllowedChannels = new Set<IpcChannel>([
  'app:bootstrap',
  'player:pause',
  'player:resume',
  'player:togglePlay',
  'player:next',
  'player:previous',
  'player:seek',
  'player:setVolume',
  'player:toggleMute',
  'window:showMain',
  'window:toggleMiniMode',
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
  if (context.role === 'lyric' && channel === 'settings:patch'
    && (!payload || typeof payload !== 'object'
      || Object.keys(payload).some((key) => key !== 'dlStyle' && key !== 'dlFontSize'))) {
    return error('UNKNOWN', 'The lyric window may edit only its appearance');
  }

  return validatePayload(channel, payload);
}

function validatePayload(channel: IpcChannel, payload: unknown): Result<void> {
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

function isBoundedString(value: unknown, maximumLength: number): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= maximumLength;
}

function isFiniteNonNegativeNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}
