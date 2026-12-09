import type { RoomChatMessage, RoomMember, RoomPlayback, RoomQueueItem, RoomRequest, RoomSnapshot } from '../../shared/together';
import { ROOM_ID, ROOM_TEXT_MAX, roomCanManage, utf8Length } from '../../shared/together';
import { badCloudResponse, CloudHttpError, object } from '../cloud/cloudApi';
import { isVersion, libraryTrack, parseTrack } from '../cloud/cloudEntities';
import { HostError } from '../runtime/hostError';

export const ROOMS = '/api/v1/rooms';
export function roomPath(roomId: string): string {
  return `${ROOMS}/${roomId}`;
}

export type CommandType = 'room.queue.add' | 'room.queue.remove' | 'room.queue.move' | 'room.request-song'
  | 'room.request-review' | 'room.play' | 'room.pause' | 'room.seek' | 'room.owner.transfer' | 'room.chat.send' | 'room.leave';
export interface WireCommand {
  type: CommandType | 'room.join';
  roomId: string;
  requestId: string;
  operationId: string;
  version: number;
  payload: Record<string, unknown>;
}
export interface WireEvent {
  type: string;
  roomId: string;
  requestId?: string;
  operationId?: string;
  version: number;
  payload?: Record<string, unknown>;
  error?: Record<string, unknown>;
}

export function parseEvent(raw: unknown): WireEvent {
  const row = object(raw);
  if (!row || typeof row.type !== 'string' || !id(row.roomId) || !isVersion(row.version)) throw badCloudResponse();
  return {
    type: row.type, roomId: row.roomId, version: row.version, payload: object(row.payload), error: object(row.error),
    requestId: id(row.requestId) ? row.requestId : undefined, operationId: id(row.operationId) ? row.operationId : undefined,
  };
}

export function parseRoomSnapshot(raw: unknown, expectedRoom: string, selfId: string): RoomSnapshot {
  const row = object(raw);
  const info = object(row?.room);
  if (!row || !info || info.roomId !== expectedRoom || typeof info.name !== 'string' || !info.name.trim() || utf8Length(info.name) > 128
    || (info.type !== 'duo' && info.type !== 'multi') || !id(info.ownerId) || !isVersion(info.version) || !isVersion(row.serverTimeMs)
    || (info.joinPolicy !== 'open' && info.joinPolicy !== 'code_required')
    || (info.playbackPermission !== 'owner_admin' && info.playbackPermission !== 'all_members')
    || (info.songRequestPolicy !== 'direct' && info.songRequestPolicy !== 'approval')) throw badCloudResponse();
  const members = array(row.members, 32, parseMember);
  const self = members.find(({ userId }) => userId === selfId);
  if (!self) throw new RoomFailure('ROOM_FORBIDDEN');
  if (info.status !== 'active') throw new RoomFailure('ROOM_CLOSED');
  return {
    room: { roomId: expectedRoom, name: info.name, type: info.type, joinPolicy: info.joinPolicy, ownerId: info.ownerId,
      version: info.version, playbackPermission: info.playbackPermission, songRequestPolicy: info.songRequestPolicy },
    members,
    queue: array(row.queue, 500, parseQueueItem),
    requests: roomCanManage(self.role) ? array(row.requests, 100, parseRequest) : [],
    messages: array(row.messages, 100, parseChat),
    playback: parsePlayback(row.playback),
    serverTimeMs: row.serverTimeMs,
  };
}

/** Undefined means the event needs an authoritative REST snapshot. */
export function reduceRoomEvent(snapshot: RoomSnapshot, event: WireEvent, selfId: string): RoomSnapshot | undefined {
  const row = event.payload;
  if (!row) throw badCloudResponse();
  const next = { ...snapshot, room: { ...snapshot.room, version: event.version } };
  switch (event.type) {
    case 'room.members.changed':
    case 'room.owner.transfer':
    case 'room.leave': {
      if (row.status === 'closed') throw new RoomFailure('ROOM_CLOSED');
      if (!id(row.ownerId)) throw badCloudResponse();
      next.members = array(row.members, 32, parseMember);
      const role = next.members.find((member) => member.userId === selfId)?.role;
      if (!role) throw new RoomFailure('ROOM_FORBIDDEN');
      if (!roomCanManage(role)) next.requests = [];
      else if (!roomCanManage(snapshot.members.find((member) => member.userId === selfId)?.role)) return;
      next.room.ownerId = row.ownerId;
      break;
    }
    case 'room.queue.add': {
      if (!isVersion(row.position) || row.position > next.queue.length) return;
      next.queue = [...snapshot.queue];
      next.queue.splice(row.position, 0, parseQueueItem(row));
      break;
    }
    case 'room.queue.remove':
      next.queue = snapshot.queue.filter(({ roomItemId }) => roomItemId !== row.roomItemId);
      if (next.queue.length === snapshot.queue.length) return;
      if (snapshot.playback.currentItemId === row.roomItemId) next.playback = parsePlayback({});
      break;
    case 'room.queue.move': {
      const item = snapshot.queue.find(({ roomItemId }) => roomItemId === row.roomItemId);
      if (!item) return;
      next.queue = snapshot.queue.filter((entry) => entry !== item);
      const after = next.queue.findIndex(({ roomItemId }) => roomItemId === row.afterItemId);
      if (row.afterItemId !== null && after < 0) return;
      next.queue.splice(after + 1, 0, item);
      break;
    }
    case 'room.request-song':
      if (roomCanManage(next.members.find((member) => member.userId === selfId)?.role)) {
        next.requests = [...snapshot.requests, parseRequest(row)];
      }
      break;
    case 'room.request-review': {
      const request = snapshot.requests.find(({ requestId }) => requestId === row.requestId);
      next.requests = snapshot.requests.filter((entry) => entry !== request);
      if (row.status === 'approved') {
        // Go returns the new item ID here, while regular members never get the pending track.
        if (!request || !id(row.roomItemId)) return;
        next.queue = [...snapshot.queue, { track: request.track, requestedBy: request.requestedBy, roomItemId: row.roomItemId }];
      }
      break;
    }
    case 'room.play':
    case 'room.pause':
    case 'room.seek':
      next.playback = parsePlayback(row);
      if (!next.queue.some(({ roomItemId }) => roomItemId === next.playback.currentItemId)) return;
      break;
    case 'room.chat.send':
      next.messages = [...next.messages, parseChat(row)].slice(-100);
      break;
    default:
      return;
  }
  return next;
}

function id(value: unknown): value is string {
  return typeof value === 'string' && ROOM_ID.test(value);
}

function array<T>(value: unknown, cap: number, parse: (input: unknown) => T): T[] {
  if (!Array.isArray(value) || value.length > cap) throw badCloudResponse();
  return value.map(parse);
}

function parseMember(value: unknown): RoomMember {
  const row = object(value);
  const role = row?.role;
  if (!row || !id(row.userId) || (role !== 'owner' && role !== 'admin' && role !== 'member' && role !== 'guest')) throw badCloudResponse();
  return { role, userId: row.userId, nickname: typeof row.nickname === 'string' ? row.nickname.slice(0, 128) : undefined };
}

function parseQueueItem(value: unknown): RoomQueueItem {
  const row = object(value);
  const track = parseTrack(row?.track);
  if (!row || !id(row.roomItemId) || !id(row.requestedBy) || !track) throw badCloudResponse();
  return { roomItemId: row.roomItemId, requestedBy: row.requestedBy, track: libraryTrack(track) };
}

function parseRequest(value: unknown): RoomRequest {
  const row = object(value);
  const track = parseTrack(row?.track);
  if (!row || !id(row.requestId) || !id(row.requestedBy) || !track) throw badCloudResponse();
  return { requestId: row.requestId, requestedBy: row.requestedBy, track: libraryTrack(track) };
}

function parseChat(value: unknown): RoomChatMessage {
  const row = object(value);
  if (!row || !id(row.messageId) || !id(row.senderId) || typeof row.text !== 'string'
    || row.text.length > ROOM_TEXT_MAX || utf8Length(row.text) > ROOM_TEXT_MAX) throw badCloudResponse();
  return { messageId: row.messageId, senderId: row.senderId, text: row.text,
    createdAt: isVersion(row.createdAt) ? row.createdAt : undefined };
}

function parsePlayback(value: unknown): RoomPlayback {
  const row = object(value);
  if (!row || (row.currentItemId != null && row.currentItemId !== '' && !id(row.currentItemId))) throw badCloudResponse();
  return { currentItemId: id(row.currentItemId) ? row.currentItemId : null, positionMs: isVersion(row.positionMs) ? row.positionMs : 0,
    serverTimeMs: isVersion(row.serverTimeMs) ? row.serverTimeMs : 0, isPlaying: row.isPlaying === true };
}

const MESSAGES: Readonly<Record<string, string>> = {
  AUTH_EXPIRED: '云账号登录已过期，请重新登录。',
  ROOM_FORBIDDEN: '你已不在房间内，或无权执行该房间操作。',
  ROOM_CLOSED: '房间已关闭。',
  ROOM_ACCESS_DENIED: '房间访问码不正确。',
  ROOM_FULL: '房间人数已满。',
  NOT_FOUND: '房间或条目已不存在。',
  VERSION_CONFLICT: '房间刚刚更新，已刷新状态。请重试操作。',
  ROOM_CHAT_RATE_LIMITED: '发送消息太快，请稍后再试。',
  ROOM_CHAT_FULL: '房间的聊天消息已达到上限。',
  ROOM_QUEUE_FULL: '房间队列已达到上限。',
  ROOM_REQUESTS_FULL: '待审批点歌已达到上限。',
  REQUEST_ALREADY_REVIEWED: '这首点歌已处理。',
  RATE_LIMITED: '连接请求过多，请稍后重试。',
};

export class RoomFailure extends HostError {
  constructor(readonly serverCode: string, retryable = false) {
    super(serverCode === 'VERSION_CONFLICT' ? 'STALE_REVISION' : 'UNKNOWN',
      Object.hasOwn(MESSAGES, serverCode) ? MESSAGES[serverCode] : '房间操作失败，请检查房间状态。',
      retryable || serverCode === 'VERSION_CONFLICT' || serverCode === 'ROOM_CHAT_RATE_LIMITED');
  }
}

export function roomProblem(error: unknown): HostError {
  if (error instanceof CloudHttpError) return new RoomFailure(error.serverCode || (
    error.status === 401 ? 'AUTH_EXPIRED' : error.status === 403 ? 'ROOM_FORBIDDEN' : error.status === 410 ? 'ROOM_CLOSED' : error.status === 404 ? 'NOT_FOUND' : ''
  ), error.retryable);
  return error instanceof HostError ? error : new HostError('UNKNOWN', '一起听连接中断，请检查网络。', true);
}
