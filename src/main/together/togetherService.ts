import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import WebSocket, { type RawData } from 'ws';
import { trackKeyEquals, type PlayerSnapshot } from '../../shared';
import {
  EMPTY_TOGETHER_STATE, ROOM_ID, ROOM_TEXT_MAX, roomCanManage, roomCanPlay, roomEntryError, roomPosition, utf8Length,
  type CreateRoomInput, type JoinRoomInput, type RecentRoom, type RoomAction, type RoomSnapshot, type TogetherState,
} from '../../shared/together';
import { badCloudResponse, object } from '../cloud/cloudApi';
import { projectTrack } from '../cloud/cloudEntities';
import type { CloudSyncService } from '../cloud/cloudSyncService';
import type { LibraryService } from '../library/libraryService';
import type { DesktopStorage } from '../library/storage';
import type { PlaybackCoordinator, RoomPlaybackIntent } from '../playback/playbackCoordinator';
import type { NetworkBroker } from '../plugin/network';
import { HostError } from '../runtime/hostError';
import {
  parseEvent, parseRoomSnapshot, reduceRoomEvent, RoomFailure, roomPath, roomProblem, ROOMS,
  type CommandType, type WireCommand, type WireEvent,
} from './roomProtocol';
import { connectRoomSocket } from './roomSocket';

const RECENT_ROOMS = 'together-recent';
const END_ROOM = new Set(['ROOM_CLOSED', 'ROOM_FORBIDDEN', 'ROOM_ACCESS_DENIED', 'NOT_FOUND', 'AUTH_EXPIRED']);
const EMPTY_ERROR = '一起听已断开，请重试。';
const aborted = () => new HostError('CANCELLED', '已退出一起听。');

interface Pending {
  id: string;
  type: CommandType;
  payload: Record<string, unknown>;
  sent?: WireCommand;
  replayed?: boolean;
  rebased?: boolean;
  resolve(): void;
  reject(error: unknown): void;
}

interface Connection {
  socket: WebSocket;
  join: WireCommand;
  joinSentAt: number;
  incoming: Promise<void>;
  ready: boolean;
  deadline?: ReturnType<typeof setTimeout>;
  ack?: ReturnType<typeof setTimeout>;
  ping?: ReturnType<typeof setInterval>;
  pingSentAt?: number;
}

interface Session {
  roomId: string;
  accessCode: string;
  selfId: string;
  lifetime: AbortController;
  snapshot: RoomSnapshot | null;
  attempts: number;
  reconnect?: ReturnType<typeof setTimeout>;
  connection?: Connection;
  outbox: Pending[];
  sentOnConnection?: Pending;
  leaving: boolean;
  followRevision: number;
  refresh?: { forcePlayback: boolean; pending: Promise<void> };
}

type Playback = Pick<PlaybackCoordinator, 'snapshot' | 'pauseForRoom' | 'clearRoomPlayback' | 'followRoom'>;

interface Options {
  cloud: CloudSyncService;
  network: NetworkBroker;
  storage: DesktopStorage;
  library: LibraryService;
  playback: Playback;
  publish(state: TogetherState): void;
  retryBaseMs?: number;
}

export class TogetherService {
  private state: TogetherState = EMPTY_TOGETHER_STATE;
  private session?: Session;
  private entry?: AbortController;
  private leaveWork?: Promise<TogetherState>;
  private cloudIdentity: string | null = null;
  private closed = false;
  private recent: RecentRoom[] = [];
  private cloudRecent: RecentRoom[] = [];
  private recentWrites: Promise<void> = Promise.resolve();

  constructor(private readonly options: Options) {}

  snapshot(): TogetherState { return this.state; }
  active(): boolean { return Boolean(this.session || this.entry); }

  async restore(): Promise<void> {
    const rows = await this.options.storage.read<RecentRoom>(RECENT_ROOMS);
    this.recent = rows.filter((row) => row && typeof row.roomId === 'string' && ROOM_ID.test(row.roomId) && typeof row.name === 'string'
      && Number.isSafeInteger(row.joinedAtMs) && (row.type === 'multi' || row.type === 'duo'))
      .map(({ roomId, name, joinedAtMs, type }) => ({ roomId, name, joinedAtMs, type }))
      .sort((a, b) => b.joinedAtMs - a.joinedAtMs).slice(0, 20);
    this.update({ recent: this.mergedRecent() });
  }

  localRecentRooms(): Array<{ roomId: string; name: string; lastSeenAtMs: number }> {
    return this.recent.map(({ roomId, name, joinedAtMs }) => ({ roomId, name, lastSeenAtMs: joinedAtMs }));
  }

  setCloudRecentRooms(rooms: readonly { roomId: string; name: string; lastSeenAtMs: number }[]): void {
    const next: RecentRoom[] = rooms
      .filter((row) => ROOM_ID.test(row.roomId) && row.name.trim() && Number.isFinite(row.lastSeenAtMs) && row.lastSeenAtMs > 0)
      .map(({ roomId, name, lastSeenAtMs }) => ({ roomId, name, type: 'multi', joinedAtMs: lastSeenAtMs }));
    if (next.length === this.cloudRecent.length
      && next.every((item, idx) => item.roomId === this.cloudRecent[idx].roomId && item.joinedAtMs === this.cloudRecent[idx].joinedAtMs && item.name === this.cloudRecent[idx].name)) {
      return;
    }
    this.cloudRecent = next;
    this.update({ recent: this.mergedRecent() });
  }

  private mergedRecent(): RecentRoom[] {
    const byId = new Map<string, RecentRoom>();
    for (const row of [...this.recent, ...this.cloudRecent]) {
      const existing = byId.get(row.roomId);
      if (!existing || row.joinedAtMs > existing.joinedAtMs) {
        byId.set(row.roomId, existing ? { ...row, type: existing.type } : row);
      }
    }
    return [...byId.values()].sort((a, b) => b.joinedAtMs - a.joinedAtMs).slice(0, 20);
  }

  cloudChanged(identity: string | null): void {
    if (this.cloudIdentity === identity) return;
    this.cloudIdentity = identity;
    if (!this.active()) return;
    this.entry?.abort();
    if (this.session) this.finish(this.session, '云账号已切换，请重新加入房间。');
    else this.reset('云账号已切换，请重新加入房间。');
  }

  create(input: CreateRoomInput): Promise<TogetherState> {
    this.validateEntry(input, 'create');
    const accessCode = input.joinPolicy === 'code_required' ? input.accessCode!.trim() : '';
    const { name, type, joinPolicy, playbackPermission, songRequestPolicy } = input;
    return this.enter(ROOMS, { name: name.trim(), type, joinPolicy, playbackPermission, songRequestPolicy,
      ...(accessCode && { accessCode }), operationId: randomUUID() }, accessCode);
  }

  join(input: JoinRoomInput): Promise<TogetherState> {
    this.validateEntry(input, 'join');
    const accessCode = input.accessCode?.trim() ?? '';
    return this.enter(`${ROOMS}/join`, { roomId: input.roomId.trim(), ...(accessCode && { accessCode }), operationId: randomUUID() },
      accessCode, input.roomId.trim());
  }

  async dispatch(action: RoomAction): Promise<TogetherState> {
    const session = this.requireConnected();
    const { type, payload } = this.command(session, action);
    await this.submit(session, type, payload);
    return this.snapshot();
  }

  async align(): Promise<TogetherState> {
    const session = this.requireConnected();
    try {
      await this.refresh(session, session.connection!, true);
      return this.snapshot();
    } catch (error) {
      const problem = roomProblem(error);
      if (problem instanceof RoomFailure && END_ROOM.has(problem.serverCode)) this.finish(session, problem.message);
      throw problem;
    }
  }

  async control(intent: RoomPlaybackIntent): Promise<PlayerSnapshot> {
    const session = this.requireConnected();
    const snapshot = session.snapshot!;
    const current = snapshot.playback.currentItemId;
    const index = snapshot.queue.findIndex(({ roomItemId }) => roomItemId === current);
    const player = this.options.playback.snapshot();
    const count = snapshot.queue.length;
    if (intent.kind === 'ended' && (snapshot.room.ownerId !== session.selfId || current !== intent.roomItemId || !snapshot.playback.isPlaying)) return player;
    if (!roomCanPlay(snapshot.room, this.role(session))) throw new HostError('UNKNOWN', '当前房间仅房主和管理员可控制播放。');
    if (!count) throw new HostError('UNKNOWN', '请先添加一首歌到房间队列。');

    if (intent.kind === 'select') {
      const target = snapshot.queue.find(({ track }) => trackKeyEquals(track.key, intent.key));
      if (!target) throw new HostError('UNKNOWN', '请先通过曲目菜单点歌或加入房间队列。');
      await this.dispatch({ kind: 'play', roomItemId: target.roomItemId, positionMs: 0 });
    } else if (intent.kind === 'next' || intent.kind === 'previous' || intent.kind === 'ended') {
      const direction = intent.kind === 'previous' ? -1 : 1;
      const target = snapshot.queue[index < 0 ? 0 : (index + count + direction) % count];
      await this.dispatch({ kind: 'play', roomItemId: target.roomItemId, positionMs: 0 });
    } else if (intent.kind === 'seek') {
      if (!current || player.playId !== intent.playId || !trackKeyEquals(snapshot.queue[index]?.track.key, player.track?.key)) {
        throw new HostError('STALE_REVISION', '房间曲目已切换，请重试。', true);
      }
      await this.dispatch({ kind: 'seek', roomItemId: current, positionMs: Math.round(intent.positionMs) });
    } else {
      const pause = intent.kind === 'pause' || intent.kind === 'toggle' && snapshot.playback.isPlaying;
      if (pause && !current) return player;
      const target = snapshot.queue[index < 0 ? 0 : index];
      await this.dispatch({ kind: pause ? 'pause' : 'play', roomItemId: target.roomItemId,
        positionMs: current ? this.position(snapshot) : 0 });
    }
    return this.options.playback.snapshot();
  }

  leave(): Promise<TogetherState> {
    return this.leaveWork ??= this.leaveRoom().finally(() => { this.leaveWork = undefined; });
  }

  private async leaveRoom(): Promise<TogetherState> {
    if (this.entry) {
      this.entry.abort();
      this.entry = undefined;
    }
    const session = this.session;
    if (!session) { this.reset(); return this.snapshot(); }
    session.leaving = true;
    clearTimeout(session.reconnect);
    if (session.connection?.ready && session.snapshot) {
      // Allow the in-flight operation to settle, then send leave against the resulting version.
      for (const pending of [...session.outbox]) {
        if (pending !== session.sentOnConnection) this.settle(session, pending, aborted());
      }
      let timeout: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          this.submit(session, 'room.leave', {}),
          new Promise<void>((resolve) => { timeout = setTimeout(resolve, 1500); }),
        ]);
      } catch { /* Closing the last socket also removes membership in the Go service. */ }
      finally { clearTimeout(timeout); }
    }
    this.finish(session);
    return this.snapshot();
  }

  async close(): Promise<void> {
    this.closed = true;
    await this.leave();
    await this.recentWrites;
  }

  private validateEntry(input: CreateRoomInput | JoinRoomInput, kind: 'create' | 'join'): void {
    const issue = roomEntryError({ ...input }, kind);
    if (issue) throw new HostError('UNKNOWN', issue);
  }

  private async enter(path: string, payload: object, accessCode: string, expectedRoom?: string): Promise<TogetherState> {
    if (this.active() || this.closed) throw new HostError('UNKNOWN', '请先离开当前房间。');
    const account = this.options.cloud.snapshot().account;
    const identity = this.options.cloud.identity();
    if (!account || !identity) throw new HostError('UNKNOWN', '请先配置云服务器并登录云账号。');
    this.cloudIdentity = identity;
    const request = this.entry = new AbortController();
    this.update({ connection: 'connecting', roomId: expectedRoom ?? null, selfId: account.id, error: null });
    try {
      const raw = object(await this.options.cloud.roomRequest(path, request.signal, payload));
      request.signal.throwIfAborted();
      const roomId = this.handshakePath(raw, expectedRoom);
      const session = this.session = {
        roomId, accessCode, selfId: account.id, lifetime: new AbortController(), snapshot: null, attempts: 0,
        outbox: [], leaving: false, followRevision: 0,
      };
      this.entry = undefined;
      this.update({ roomId });
      this.options.playback.pauseForRoom();
      await this.open(session);
      return this.snapshot();
    } catch (error) {
      if (request.signal.aborted) throw aborted();
      const problem = roomProblem(error);
      if (this.entry === request) this.reset(problem.message);
      throw problem;
    } finally {
      if (this.entry === request) this.entry = undefined;
    }
  }

  private handshakePath(raw: Record<string, unknown> | undefined, expected?: string): string {
    const room = object(raw?.room);
    const id = expected ? object(room?.room)?.roomId : room?.roomId;
    if (typeof id !== 'string' || !ROOM_ID.test(id) || (expected && id !== expected)
      || object(raw?.connection)?.websocketPath !== roomPath(id).slice(1) + '/ws') throw badCloudResponse();
    return id;
  }

  private async open(session: Session): Promise<void> {
    if (this.session !== session || session.leaving) return;
    const connect = () => this.options.cloud.withAuthenticatedSession((base, token, selfId, signal) => {
      if (selfId !== session.selfId) throw aborted();
      return connectRoomSocket(this.options.network, base, `${roomPath(session.roomId)}/ws`, token, signal);
    }, session.lifetime.signal);
    try {
      let socket: WebSocket;
      try { socket = await connect(); }
      catch (error) {
        const problem = roomProblem(error);
        if (!(problem instanceof RoomFailure) || problem.serverCode !== 'ROOM_FORBIDDEN' || !session.snapshot || session.leaving) throw error;
        // Like mobile, recover membership once after a transport loss. Go removes
        // the last disconnected socket's membership before the next upgrade.
        const joined = object(await this.options.cloud.roomRequest(`${ROOMS}/join`, session.lifetime.signal, {
          operationId: randomUUID(), roomId: session.roomId, ...(session.accessCode && { accessCode: session.accessCode }),
        }));
        this.handshakePath(joined, session.roomId);
        socket = await connect();
      }
      if (this.session !== session || session.leaving) { socket.terminate(); return; }
      if (socket.readyState !== WebSocket.OPEN) throw new Error(EMPTY_ERROR);
      this.attach(session, socket);
    } catch (error) {
      if (this.session !== session || session.leaving) return;
      const problem = roomProblem(error);
      if (problem instanceof RoomFailure && END_ROOM.has(problem.serverCode) || !problem.retryable) this.finish(session, problem.message);
      else this.reconnect(session, problem.message);
    }
  }

  private attach(session: Session, socket: WebSocket): void {
    const join: WireCommand = {
      type: 'room.join', requestId: randomUUID(), operationId: randomUUID(), roomId: session.roomId, version: 0,
      payload: { lastKnownVersion: session.snapshot?.room.version ?? 0, operationIds: session.outbox.filter(({ sent }) => sent).map(({ id }) => id),
        accessCode: session.accessCode },
    };
    const connection: Connection = { socket, join, joinSentAt: Date.now(), incoming: Promise.resolve(), ready: false };
    session.connection = connection;
    socket.on('message', (raw, binary) => {
      connection.incoming = connection.incoming.then(async () => {
        if (!this.current(session, connection)) return;
        if (binary) throw badCloudResponse();
        const event = parseEvent(JSON.parse(asText(raw)));
        await this.event(session, connection, event);
      }).catch((error) => {
        if (!this.current(session, connection)) return;
        const problem = roomProblem(error);
        if (problem instanceof RoomFailure && END_ROOM.has(problem.serverCode)) this.finish(session, problem.message);
        else this.disconnect(session, connection, problem.message);
      });
    });
    socket.on('error', (error) => this.disconnect(session, connection, roomProblem(error).message));
    socket.on('close', (_code, raw) => {
      if (!this.current(session, connection)) return;
      const reason = raw.toString();
      if (reason === 'room closed' || reason === 'room empty') this.finish(session, new RoomFailure('ROOM_CLOSED').message);
      else if (reason === 'member left') this.finish(session, session.leaving ? null : new RoomFailure('ROOM_FORBIDDEN').message);
      else this.disconnect(session, connection, EMPTY_ERROR);
    });
    socket.on('pong', () => {
      if (!this.current(session, connection) || connection.pingSentAt === undefined) return;
      const latencyMs = Math.round(performance.now() - connection.pingSentAt);
      connection.pingSentAt = undefined;
      this.update({ latencyMs });
    });
    connection.deadline = setTimeout(() => this.disconnect(session, connection, '服务器未返回房间快照。'), 10_000);
    connection.deadline.unref();
    this.write(session, connection, join);
  }

  private async event(session: Session, connection: Connection, event: WireEvent): Promise<void> {
    if (event.roomId !== session.roomId) return;
    if (event.type === 'room.error') {
      await this.operationError(session, connection, event);
      return;
    }
    if (!connection.ready) {
      if (event.type !== 'room.snapshot' || event.requestId !== connection.join.requestId || event.operationId !== connection.join.operationId) return;
      const snapshot = parseRoomSnapshot(event.payload, session.roomId, session.selfId);
      if (event.version !== snapshot.room.version || event.version < (session.snapshot?.room.version ?? 0)) throw badCloudResponse();
      clearTimeout(connection.deadline);
      connection.ready = true;
      session.attempts = 0;
      const arrivedAt = Date.now();
      this.accept(session, snapshot, { connection: 'connected', error: null, latencyMs: Math.max(0, arrivedAt - connection.joinSentAt),
        clockOffsetMs: snapshot.serverTimeMs - Math.round((arrivedAt + connection.joinSentAt) / 2) });
      for (const raw of Array.isArray(event.payload?.committedOperations) ? event.payload.committedOperations.slice(0, 50) : []) {
        const receipt = parseEvent(raw);
        if (receipt.roomId === session.roomId && receipt.version <= snapshot.room.version) this.acknowledge(session, receipt);
      }
      this.remember(snapshot);
      this.pump(session);
      connection.ping = setInterval(() => this.tick(session, connection), 3000);
      connection.ping.unref();
      return;
    }
    const previous = session.snapshot!;
    if (event.type === 'room.leave' && event.payload?.userId === session.selfId) {
      this.acknowledge(session, event);
      this.finish(session, session.leaving ? null : new RoomFailure('ROOM_FORBIDDEN').message);
      return;
    }
    if (event.version > previous.room.version) {
      const next = event.version === previous.room.version + 1 ? reduceRoomEvent(previous, event, session.selfId) : undefined;
      if (next) this.accept(session, next, {}, event.type === 'room.seek'
        || event.type === 'room.play' && next.playback.positionMs === 0 && previous.playback.currentItemId === next.playback.currentItemId);
      else {
        await this.refresh(session, connection);
        if (!this.current(session, connection)) return;
        if (session.snapshot!.room.version < event.version) throw badCloudResponse();
      }
    }
    this.acknowledge(session, event);
    this.pump(session);
  }

  private async operationError(session: Session, connection: Connection, event: WireEvent): Promise<void> {
    const code = typeof event.error?.code === 'string' ? event.error.code : '';
    const failure = new RoomFailure(code, event.error?.retryable === true);
    if (code === 'AUTH_EXPIRED') {
      // A new upgrade will receive a 401, which is handled by the shared cloud refresh.
      this.disconnect(session, connection, failure.message);
      return;
    }
    if (END_ROOM.has(code) && (code !== 'NOT_FOUND' || !connection.ready)) {
      this.finish(session, failure.message);
      return;
    }
    const pending = session.outbox.find(({ id }) => id === event.operationId);
    if (!pending) {
      if (!connection.ready) this.disconnect(session, connection, failure.message);
      return;
    }
    if (code === 'VERSION_CONFLICT') {
      await this.refresh(session, connection);
      if (!this.current(session, connection)) return;
      if ((pending.replayed || pending.type === 'room.leave') && !pending.rebased) {
        pending.sent = undefined;
        pending.rebased = true;
        session.sentOnConnection = undefined;
        clearTimeout(connection.ack);
        this.pump(session);
        return;
      }
    }
    this.settle(session, pending, failure);
    this.pump(session);
  }

  private refresh(session: Session, connection: Connection, forcePlayback = false): Promise<void> {
    if (session.refresh) {
      session.refresh.forcePlayback ||= forcePlayback;
      return session.refresh.pending;
    }
    const sentAt = Date.now();
    const refresh = { forcePlayback, pending: this.options.cloud.roomRequest(roomPath(session.roomId), session.lifetime.signal).then((raw) => {
      if (!this.current(session, connection)) return;
      const next = parseRoomSnapshot(raw, session.roomId, session.selfId);
      const arrivedAt = Date.now();
      if (next.room.version >= (session.snapshot?.room.version ?? 0)) {
        this.accept(session, next, { clockOffsetMs: next.serverTimeMs - Math.round((arrivedAt + sentAt) / 2),
          latencyMs: Math.max(0, arrivedAt - sentAt) }, refresh.forcePlayback);
      } else if (refresh.forcePlayback) void this.follow(session, true);
    }).finally(() => { if (session.refresh === refresh) session.refresh = undefined; }) };
    session.refresh = refresh;
    return refresh.pending;
  }

  private accept(session: Session, snapshot: RoomSnapshot, patch: Partial<TogetherState> = {}, force = false): void {
    const previous = session.snapshot;
    session.snapshot = snapshot;
    this.update({ ...patch, snapshot });
    if (!previous || previous.playback !== snapshot.playback || force) void this.follow(session, force);
  }

  private async follow(session: Session, force = false): Promise<void> {
    const revision = ++session.followRevision;
    const snapshot = session.snapshot!;
    const item = snapshot.queue.find(({ roomItemId }) => roomItemId === snapshot.playback.currentItemId);
    if (!item) {
      this.options.playback.clearRoomPlayback();
      if (this.state.playbackError) this.update({ playbackError: null });
      return;
    }
    try {
      if (!this.options.library.track(item.track.key)) await this.options.library.rememberRemote([{ track: item.track }], session.lifetime.signal);
      if (this.session !== session || revision !== session.followRevision) return;
      const player = await this.options.playback.followRoom(item.roomItemId, item.track.key, snapshot.playback.isPlaying,
        () => this.position(snapshot), force);
      if (this.session !== session || revision !== session.followRevision) return;
      const error = player.error;
      if (JSON.stringify(error) !== JSON.stringify(this.state.playbackError)) this.update({ playbackError: error });
    } catch (error) {
      if (this.session !== session || revision !== session.followRevision) return;
      const problem = roomProblem(error);
      this.update({ playbackError: { code: problem.code, message: problem.message, action: problem.action, retryable: problem.retryable } });
    }
  }

  private position(snapshot: RoomSnapshot): number {
    const position = roomPosition(snapshot.playback, this.state.clockOffsetMs);
    const duration = snapshot.queue.find(({ roomItemId }) => roomItemId === snapshot.playback.currentItemId)?.track.durationMs;
    return Math.min(position, duration ?? position);
  }

  private tick(session: Session, connection: Connection): void {
    if (!this.current(session, connection) || session.leaving) return;
    if (connection.pingSentAt !== undefined) {
      if (performance.now() - connection.pingSentAt > 12_000) this.disconnect(session, connection, EMPTY_ERROR);
    } else {
      connection.pingSentAt = performance.now();
      try { connection.socket.ping(); }
      catch { this.disconnect(session, connection, EMPTY_ERROR); }
    }
    if (session.snapshot?.playback.currentItemId) void this.follow(session);
  }

  private command(session: Session, action: RoomAction): { type: CommandType; payload: Record<string, unknown> } {
    const snapshot = session.snapshot!;
    const role = this.role(session);
    const manage = roomCanManage(role);
    const deny = (message = '你没有这个房间操作的权限。'): never => { throw new HostError('UNKNOWN', message); };
    switch (action.kind) {
      case 'add': {
        if (!role || role === 'guest') return deny();
        const track = projectTrack(this.options.library.track(action.key));
        if (!track) return deny('一起听仅支持可共享的在线曲目。');
        return { type: manage || snapshot.room.songRequestPolicy === 'direct' ? 'room.queue.add' : 'room.request-song',
          payload: { track, ...(action.afterItemId && { afterItemId: action.afterItemId }) } };
      }
      case 'remove':
        if (!manage && !snapshot.queue.some(({ roomItemId, requestedBy }) => roomItemId === action.roomItemId && requestedBy === session.selfId)) return deny();
        return { type: 'room.queue.remove', payload: { roomItemId: action.roomItemId } };
      case 'move':
        if (!manage) return deny();
        return { type: 'room.queue.move', payload: { roomItemId: action.roomItemId, afterItemId: action.afterItemId } };
      case 'review':
        if (!manage) return deny();
        return { type: 'room.request-review', payload: { requestId: action.requestId, approve: action.approve } };
      case 'play': case 'pause': case 'seek':
        if (!roomCanPlay(snapshot.room, role)) return deny('当前房间仅房主和管理员可控制播放。');
        if (!Number.isSafeInteger(action.positionMs) || action.positionMs < 0) return deny('播放进度无效。');
        return { type: `room.${action.kind}`, payload: { roomItemId: action.roomItemId, positionMs: action.positionMs } };
      case 'transfer':
        if (role !== 'owner') return deny();
        return { type: 'room.owner.transfer', payload: { targetUserId: action.targetUserId } };
      case 'chat': {
        if (!role || role === 'guest') return deny();
        const text = action.text.trim();
        if (!text || utf8Length(text) > ROOM_TEXT_MAX) return deny('消息须为 1–2048 字节。');
        return { type: 'room.chat.send', payload: { messageId: randomUUID(), text } };
      }
    }
  }

  private role(session: Session) {
    return session.snapshot?.members.find(({ userId }) => userId === session.selfId)?.role;
  }

  private submit(session: Session, type: CommandType, payload: Record<string, unknown>): Promise<void> {
    if (session.outbox.length >= 50) return Promise.reject(new HostError('UNKNOWN', '房间操作较多，请稍后重试。', true));
    return new Promise((resolve, reject) => {
      session.outbox.push({ id: randomUUID(), type, payload, resolve, reject });
      this.pump(session);
    });
  }

  private pump(session: Session): void {
    const connection = session.connection;
    if (this.session !== session || !connection?.ready || !session.snapshot || session.sentOnConnection) return;
    const pending = session.outbox[0];
    if (!pending) return;
    if (pending.sent && pending.type !== 'room.leave') pending.replayed = true;
    const version = session.snapshot.room.version;
    const wire = pending.sent ??= { type: pending.type, requestId: randomUUID(), operationId: pending.id, roomId: session.roomId,
      version, payload: { ...pending.payload, baseVersion: version } };
    session.sentOnConnection = pending;
    connection.ack = setTimeout(() => this.disconnect(session, connection, '正在重新确认房间操作。'), 15_000);
    connection.ack.unref();
    this.write(session, connection, wire);
  }

  private write(session: Session, connection: Connection, wire: WireCommand): void {
    try {
      connection.socket.send(JSON.stringify(wire), (error) => {
        if (error) this.disconnect(session, connection, EMPTY_ERROR);
      });
    } catch { this.disconnect(session, connection, EMPTY_ERROR); }
  }

  private acknowledge(session: Session, event: WireEvent): void {
    const pending = session.outbox.find(({ id, type }) => id === event.operationId && type === event.type);
    if (pending) this.settle(session, pending);
  }

  private settle(session: Session, pending: Pending, error?: unknown): void {
    session.outbox = session.outbox.filter((entry) => entry !== pending);
    if (session.sentOnConnection === pending) {
      session.sentOnConnection = undefined;
      clearTimeout(session.connection?.ack);
    }
    if (error) pending.reject(error);
    else pending.resolve();
  }

  private requireConnected(): Session {
    const session = this.session;
    if (!session?.snapshot || !session.connection?.ready || session.leaving) {
      throw new HostError('UNKNOWN', this.active() ? '房间连接尚未就绪，请稍后重试。' : '请先加入一起听房间。', true);
    }
    return session;
  }

  private current(session: Session, connection: Connection): boolean {
    return this.session === session && session.connection === connection;
  }

  private disconnect(session: Session, connection: Connection, reason: string): void {
    if (!this.current(session, connection)) return;
    if (session.leaving) { this.finish(session); return; }
    this.detach(session);
    this.reconnect(session, reason);
  }

  private detach(session: Session): void {
    const connection = session.connection;
    session.connection = undefined;
    session.refresh = undefined;
    session.sentOnConnection = undefined;
    if (!connection) return;
    clearTimeout(connection.ack);
    clearTimeout(connection.deadline);
    clearInterval(connection.ping);
    connection.socket.terminate();
  }

  private reconnect(session: Session, error: string): void {
    if (session.leaving || this.session !== session) return;
    this.update({ connection: 'reconnecting', error, latencyMs: null });
    clearTimeout(session.reconnect);
    const delay = Math.min(30_000, (this.options.retryBaseMs ?? 1000) * 2 ** Math.min(session.attempts++, 10));
    session.reconnect = setTimeout(() => { void this.open(session); }, delay);
    session.reconnect.unref();
  }

  private finish(session: Session, error: string | null = null): void {
    if (this.session !== session) return;
    this.session = undefined;
    session.lifetime.abort();
    session.accessCode = '';
    clearTimeout(session.reconnect);
    this.detach(session);
    const failure = error ? new HostError('UNKNOWN', error) : aborted();
    for (const pending of session.outbox) {
      if (pending.type === 'room.leave') pending.resolve();
      else pending.reject(failure);
    }
    session.outbox = [];
    this.options.playback.clearRoomPlayback();
    this.reset(error);
  }

  private remember({ room }: RoomSnapshot): void {
    const { roomId, name, type } = room;
    const entry = { roomId, name, type, joinedAtMs: Date.now() };
    const rows = [entry, ...this.recent.filter((row) => row.roomId !== roomId)];
    this.recent = rows.slice(0, 20);
    this.update({ recent: this.mergedRecent() });
    this.options.cloud.collectionsChanged();
    this.recentWrites = this.recentWrites.then(() => this.options.storage.write([
      { namespace: RECENT_ROOMS, id: roomId, value: entry },
      ...rows.slice(20).map(({ roomId: id }) => ({ namespace: RECENT_ROOMS, id })),
    ])).catch(() => {});
  }

  private reset(error: string | null = null): void {
    this.update({ ...EMPTY_TOGETHER_STATE, recent: this.mergedRecent(), error });
  }

  private update(patch: Partial<TogetherState>): void {
    this.state = { ...this.state, ...patch };
    this.options.publish(this.state);
  }
}

function asText(raw: RawData): string {
  if (Array.isArray(raw)) return Buffer.concat(raw).toString('utf8');
  return Buffer.isBuffer(raw) ? raw.toString('utf8') : Buffer.from(raw).toString('utf8');
}
