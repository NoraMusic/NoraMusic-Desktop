import type { DesktopError, TrackKey, TrackSummary } from './dto';

export type RoomRole = 'owner' | 'admin' | 'member' | 'guest';
export type RoomType = 'multi' | 'duo';
export type RoomJoinPolicy = 'open' | 'code_required';
export type RoomPlaybackPermission = 'owner_admin' | 'all_members';
export type RoomSongRequestPolicy = 'approval' | 'direct';

export interface CreateRoomInput {
  name: string;
  type: RoomType;
  joinPolicy: RoomJoinPolicy;
  accessCode?: string;
  playbackPermission: RoomPlaybackPermission;
  songRequestPolicy: RoomSongRequestPolicy;
}

export interface JoinRoomInput { roomId: string; accessCode?: string }
export interface RoomMember { userId: string; role: RoomRole; nickname?: string }
export interface RoomQueueItem { roomItemId: string; track: TrackSummary; requestedBy: string }
export interface RoomRequest { requestId: string; track: TrackSummary; requestedBy: string }
export interface RoomChatMessage { messageId: string; senderId: string; text: string; createdAt?: number }
export interface RoomPlayback {
  currentItemId: string | null;
  positionMs: number;
  isPlaying: boolean;
  serverTimeMs: number;
}

export interface RecentRoom {
  roomId: string;
  name: string;
  type: RoomType;
  joinedAtMs: number;
}

export interface RoomInfo extends Omit<CreateRoomInput, 'accessCode'> {
  roomId: string;
  version: number;
  ownerId: string;
}

export interface RoomSnapshot {
  room: RoomInfo;
  members: RoomMember[];
  queue: RoomQueueItem[];
  requests: RoomRequest[];
  messages: RoomChatMessage[];
  playback: RoomPlayback;
  serverTimeMs: number;
}

export interface TogetherState {
  connection: 'idle' | 'connecting' | 'connected' | 'reconnecting';
  roomId: string | null;
  selfId: string | null;
  snapshot: RoomSnapshot | null;
  recent: RecentRoom[];
  latencyMs: number | null;
  clockOffsetMs: number;
  error: string | null;
  playbackError: DesktopError | null;
}

export const EMPTY_TOGETHER_STATE: TogetherState = {
  connection: 'idle', roomId: null, selfId: null, snapshot: null, recent: [], latencyMs: null,
  clockOffsetMs: 0, error: null, playbackError: null,
};

export type RoomAction =
  | { kind: 'add'; key: TrackKey; afterItemId?: string }
  | { kind: 'remove'; roomItemId: string }
  | { kind: 'move'; roomItemId: string; afterItemId: string | null }
  | { kind: 'review'; requestId: string; approve: boolean }
  | { kind: 'play' | 'pause' | 'seek'; roomItemId: string; positionMs: number }
  | { kind: 'transfer'; targetUserId: string }
  | { kind: 'chat'; text: string };

export function roomCanManage(role: RoomRole | undefined): boolean {
  return role === 'owner' || role === 'admin';
}

export function roomCanPlay(room: RoomInfo, role: RoomRole | undefined): boolean {
  return Boolean(role && (roomCanManage(role) || room.playbackPermission === 'all_members'));
}

export function roomPosition(playback: RoomPlayback, offset: number, now = Date.now()): number {
  return playback.positionMs + (playback.isPlaying && playback.serverTimeMs > 0 ? Math.max(0, Math.round(now + offset - playback.serverTimeMs)) : 0);
}

export const ROOM_ID = /^[a-zA-Z0-9_-]{1,128}$/;
export const ROOM_CODE_MIN = 6;
export const ROOM_CODE_MAX = 64;
export const ROOM_NAME_MAX = 128;
export const ROOM_TEXT_MAX = 2048;
export const utf8Length = (value: string) => new TextEncoder().encode(value).length;

function roomCodeIsValid(value: unknown, required: boolean): boolean {
  if (value === undefined) return !required;
  if (typeof value !== 'string' || value.length > ROOM_CODE_MAX || /[\x00-\x1f\x7f]/.test(value)) return false;
  const code = value.trim();
  if (!code) return !required;
  const bytes = utf8Length(code);
  return bytes >= ROOM_CODE_MIN && bytes <= ROOM_CODE_MAX;
}

export function roomEntryError(value: Record<string, unknown>, kind: 'create' | 'join'): string | undefined {
  const code = value.accessCode;
  if (kind === 'join') {
    if (typeof value.roomId !== 'string' || !ROOM_ID.test(value.roomId.trim())) return '请输入有效的房间号。';
    if (!roomCodeIsValid(code, false)) return '访问码须为 6–64 字节。';
    return;
  }
  if (typeof value.name !== 'string' || !value.name.trim() || value.name.length > ROOM_NAME_MAX
    || utf8Length(value.name.trim()) > ROOM_NAME_MAX || /[\x00-\x1f\x7f]/.test(value.name)) return '房间名须为 1–128 字节。';
  if (value.type !== 'multi' && value.type !== 'duo' || value.joinPolicy !== 'open' && value.joinPolicy !== 'code_required'
    || value.playbackPermission !== 'owner_admin' && value.playbackPermission !== 'all_members'
    || value.songRequestPolicy !== 'approval' && value.songRequestPolicy !== 'direct') return '房间设置无效。';
  if (value.joinPolicy === 'code_required' && !roomCodeIsValid(code, true)) return '访问码须为 6–64 字节。';
  if (value.joinPolicy === 'open' && code !== undefined && code !== '') return '公开房间无需访问码。';
}
