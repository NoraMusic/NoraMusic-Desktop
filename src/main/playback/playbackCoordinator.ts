import { SWITCH_FADE_SECONDS } from '../../shared/audioSettings';
import { QUALITY_ORDER } from '../../shared/storageSettings';
import { randomUUID } from 'node:crypto';
import { randomInt } from 'node:crypto';
import type {
  PlaybackPositionEvent, PlayerSnapshot, PlaylistDetail, PlayMode, Quality, QueueItem, QueueSnapshot, TrackKey, TrackSummary,
} from '../../shared';
import type { AudioCommand, AudioEvent } from '../contracts/audio';
import type { LibraryService } from '../library/libraryService';
import type { DesktopStorage } from '../library/storage';
import { errorResult, HostError } from '../runtime/hostError';
import { MediaBroker, type FileMedia, type MediaCapture, type RemoteMedia } from './mediaBroker';

export type ResolveRemote = (
  track: TrackSummary,
  preferred: Quality,
  signal: AbortSignal,
  refresh?: boolean,
) => Promise<{ media: RemoteMedia; quality: Quality }>;

export interface SourceChange {
  selectionChanged: boolean;
  revokedSourceIds?: readonly string[];
  unavailable?: boolean;
}

export type RoomPlaybackIntent =
  | { kind: 'pause' | 'resume' | 'toggle' | 'next' | 'previous' }
  | { kind: 'seek'; playId: string; positionMs: number }
  | { kind: 'select'; key: TrackKey }
  | { kind: 'ended'; roomItemId: string };

interface RoomPlaybackControls {
  active(): boolean;
  submit(intent: RoomPlaybackIntent): Promise<PlayerSnapshot>;
}

interface SavedPlayback {
  current: QueueItem | null;
  upcoming: QueueItem[];
  back: QueueItem[];
  positionMs: number;
  volume: number;
  muted: boolean;
  mode: PlayMode;
}

interface Options {
  storage: DesktopStorage;
  library: LibraryService;
  media: MediaBroker;
  initial: PlayerSnapshot;
  send(command: AudioCommand): void;
  preferred(): Quality;
  crossfade?(): boolean;
  offline?(track: TrackSummary, preferred: Quality): Promise<{ media: FileMedia; quality: Quality } | undefined>;
  cache?(track: TrackSummary, result: { media: RemoteMedia; quality: Quality }): MediaCapture | undefined;
  castSeek?(positionMs: number): void;
  changed(player: PlayerSnapshot, queue?: QueueSnapshot, trackChanged?: boolean): void;
  position(event: PlaybackPositionEvent): void;
}

export class PlaybackCoordinator {
  private player: PlayerSnapshot;
  private current: QueueItem | null = null;
  private upcoming: QueueItem[] = [];
  private back: QueueItem[] = [];
  private generation = 0;
  private positionSeq = 0;
  private pending?: AbortController;
  private pendingPlaylist?: AbortController;
  private mediaUrl?: string;
  private sourceId?: string;
  private wantsPlay = false;
  private retired = new Map<string, ReturnType<typeof setTimeout>>();
  private castMuted = false;
  private loaded = false;
  private cachedFile?: FileMedia;
  private hasOfflineFallback = false;
  private retryUsed = false;
  private started = false;
  private savedAt = 0;
  private saving: Promise<unknown> = Promise.resolve();
  private openTimer?: ReturnType<typeof setTimeout>;
  private enqueuedCommands = new Set<string>();
  private roomControls?: RoomPlaybackControls;
  private following?: { itemId: string; trackId: string; position: () => number; playing: boolean; lastSeekAt: number; attempted: boolean };
  private resolveRemote: ResolveRemote = async () => {
    throw new HostError('SOURCE_REQUIRED', '请激活一个可用的 LX 音源。', true, 'chooseSource');
  };

  constructor(private readonly options: Options) {
    this.player = { ...options.initial };
  }

  async restore(): Promise<void> {
    const [saved] = await this.options.storage.read<SavedPlayback>('player');
    if (!saved) return;
    const update = (item: QueueItem): QueueItem => ({
      ...item, track: this.options.library.track(item.track.key) ?? item.track,
    });
    this.current = saved.current ? update(saved.current) : null;
    this.upcoming = saved.upcoming.map(update);
    this.back = saved.back.map(update);
    this.patch({
      playId: this.current ? randomUUID() : null, track: this.current?.track ?? null,
      status: this.current ? 'paused' : 'idle', positionMs: saved.positionMs,
      volume: saved.volume, muted: saved.muted, mode: saved.mode,
      durationMs: this.current?.track.durationMs ?? null,
    }, true, true);
  }

  setResolver(resolve: ResolveRemote): void { this.resolveRemote = resolve; }
  snapshot(): PlayerSnapshot { return this.player; }

  setRoomControls(controls: RoomPlaybackControls): void { this.roomControls = controls; }

  mediaReference(): string | undefined { return this.mediaUrl; }

  setCastMuted(muted: boolean): void { this.castMuted = muted; this.sendVolume(); }

  appendImported(tracks: TrackSummary[]): number {
    const free = 2000 - this.upcoming.length;
    const imported = tracks.slice(0, free).map((track) => this.item(track));
    if (imported.length) {
      this.upcoming.push(...imported);
      this.commitQueue();
    }
    return imported.length;
  }

  queue(): QueueSnapshot {
    return { revision: this.player.queueRevision, current: this.current, upcoming: this.upcoming, historyCount: this.back.length };
  }

  trackIds(): string[] {
    return [this.current, ...this.upcoming, ...this.back].flatMap(item => item ? [item.track.id] : []);
  }

  playTrack(key: TrackKey, keepQueue: boolean): Promise<PlayerSnapshot> {
    if (this.roomControls?.active()) return this.roomControls.submit({ kind: 'select', key });
    const track = this.requireTrack(key);
    this.cancelPlaylist();
    const index = keepQueue ? -1 : this.upcoming.findIndex((item) => item.track.id === track.id);
    const item = index === -1 ? this.item(track) : this.upcoming.splice(index, 1)[0];
    this.pushBack();
    return this.select(item);
  }

  playList(keys: TrackKey[], start: number, shuffle: boolean): Promise<PlayerSnapshot> {
    if (!keys.length || start >= keys.length) throw new HostError('UNKNOWN', '没有可播放的曲目。');
    if (this.roomControls?.active()) return this.roomControls.submit({ kind: 'select', key: keys[start] });
    const items = keys.map((key) => this.item(this.requireTrack(key)));
    this.cancelPlaylist();
    const run = (shuffle ? shuffled(items) : items.slice(start)).slice(0, 2000);
    this.pushBack();
    const first = run.shift()!;
    this.upcoming = run;
    this.player = { ...this.player, mode: shuffle ? 'shuffle' : this.player.mode === 'shuffle' ? 'sequential' : this.player.mode };
    return this.select(first);
  }

  async playPlaylist(load: (signal: AbortSignal) => Promise<PlaylistDetail>, shuffle: boolean): Promise<PlayerSnapshot> {
    this.cancelPlaylist();
    const request = new AbortController();
    this.pendingPlaylist = request;
    let detail: PlaylistDetail;
    try {
      detail = await load(request.signal);
      request.signal.throwIfAborted();
    } finally {
      if (this.pendingPlaylist === request) this.pendingPlaylist = undefined;
    }
    return this.playList(detail.tracks.slice(0, 2000).map(({ key }) => key), 0, shuffle);
  }

  next(): Promise<PlayerSnapshot> {
    if (this.roomControls?.active()) return this.roomControls.submit({ kind: 'next' });
    this.cancelPlaylist();
    return this.advance();
  }

  previous(): Promise<PlayerSnapshot> {
    if (this.roomControls?.active()) return this.roomControls.submit({ kind: 'previous' });
    this.cancelPlaylist();
    const previous = this.back.pop();
    if (!previous) {
      return Promise.resolve(this.player.playId && this.canSeek() ? this.seek(this.player.playId, 0) : this.player);
    }
    if (this.current) this.upcoming.unshift(this.current);
    return this.select(previous);
  }

  pause(): PlayerSnapshot {
    this.cancelPlaylist();
    this.wantsPlay = false;
    if (this.mediaUrl) this.send({ type: 'pause', generation: this.generation });
    if (['playing', 'buffering', 'loading', 'resolving'].includes(this.player.status)) this.patch({ status: 'paused' });
    this.persistSoon();
    return this.player;
  }

  async resume(): Promise<PlayerSnapshot> {
    if (this.roomControls?.active()) return this.roomControls.submit({ kind: 'resume' });
    return this.resumeLocally();
  }

  private async resumeLocally(): Promise<PlayerSnapshot> {
    this.cancelPlaylist();
    if (!this.current) return this.next();
    this.wantsPlay = true;
    if (this.pending) return this.player;
    if (!this.mediaUrl && this.player.status === 'paused') {
      this.retryUsed = false;
      return this.loadCurrent(this.player.positionMs, false, true);
    }
    if (!this.mediaUrl || this.player.status === 'error') return this.retryCurrent();
    if (this.loaded) {
      if (this.player.status === 'ended') {
        if (!this.canSeek()) return this.retryCurrent();
        this.seek(this.player.playId!, 0);
      }
      this.send({ type: 'play', generation: this.generation });
    }
    return this.player;
  }

  toggle(): Promise<PlayerSnapshot> {
    if (this.roomControls?.active()) return this.roomControls.submit({ kind: 'toggle' });
    return this.wantsPlay ? Promise.resolve(this.pause()) : this.resume();
  }

  requestPause(): Promise<PlayerSnapshot> {
    return this.roomControls?.active() ? this.roomControls.submit({ kind: 'pause' }) : Promise.resolve(this.pause());
  }

  requestSeek(playId: string, positionMs: number): Promise<PlayerSnapshot> {
    return this.roomControls?.active() ? this.roomControls.submit({ kind: 'seek', playId, positionMs })
      : Promise.resolve(this.seek(playId, positionMs));
  }

  seek(playId: string, positionMs: number): PlayerSnapshot {
    if (playId !== this.player.playId) throw new HostError('STALE_REVISION', '当前歌曲已切换。', true);
    if (!this.canSeek()) throw new HostError('MEDIA_UNSEEKABLE', '当前音频不支持拖动进度。', true);
    const target = Math.min(positionMs, this.player.durationMs ?? positionMs);
    this.send({ type: 'seek', generation: this.generation, positionMs: target });
    this.options.castSeek?.(target);
    return this.player;
  }

  setVolume(volume: number): PlayerSnapshot {
    this.patch({ volume, muted: volume > 0 ? false : this.player.muted });
    this.sendVolume();
    this.persistSoon();
    return this.player;
  }

  toggleMute(): PlayerSnapshot {
    this.patch({ muted: !this.player.muted });
    this.sendVolume();
    this.persistSoon();
    return this.player;
  }

  setMode(mode: PlayMode): PlayerSnapshot {
    const shuffle = this.player.mode !== 'shuffle' && mode === 'shuffle';
    if (shuffle) this.upcoming = shuffled(this.upcoming);
    this.patch({ mode }, shuffle);
    this.persistSoon();
    return this.player;
  }

  async retryCurrent(): Promise<PlayerSnapshot> {
    if (this.roomControls?.active()) {
      const target = this.following;
      return target && this.current?.track.id === target.trackId
        ? this.followRoom(target.itemId, this.current.track.key, target.playing, target.position, true)
        : this.player;
    }
    return this.retryLocally();
  }

  private async retryLocally(): Promise<PlayerSnapshot> {
    this.cancelPlaylist();
    if (!this.current || !this.player.playId) return this.player;
    this.wantsPlay = true;
    this.retryUsed = false;
    const positionMs = this.player.status === 'ended' ? 0 : this.player.positionMs;
    return this.loadCurrent(positionMs, true);
  }

  /** Authoritative sync uses local primitives and never calls the room command path. */
  async followRoom(itemId: string, key: TrackKey, playing: boolean, position: () => number, force = false): Promise<PlayerSnapshot> {
    const track = this.requireTrack(key);
    let target = this.following;
    const newItem = !target || target.itemId !== itemId || this.current?.track.id !== track.id;
    if (!target || newItem) this.following = target = { itemId, trackId: track.id, playing, position, lastSeekAt: 0, attempted: false };
    target.position = position;
    target.playing = playing;
    this.cancelPlaylist();
    const playbackTarget = () => {
      const milliseconds = target.position();
      return Math.min(milliseconds, this.player.durationMs ?? milliseconds);
    };
    if (newItem) {
      target.attempted = true;
      return this.select(this.item(track), playing, playbackTarget);
    }
    if (!this.mediaUrl && !this.pending) {
      if (!force && target.attempted) return this.player;
      target.attempted = true;
      this.wantsPlay = playing;
      this.retryUsed = false;
      return this.loadCurrent(playbackTarget);
    }
    if (this.player.status === 'ended' && !force && (!playing || playbackTarget() >= (this.player.durationMs ?? Infinity))) {
      return this.player;
    }
    if (!playing && this.wantsPlay) this.pause();
    else if (playing && !this.wantsPlay) {
      this.wantsPlay = true;
      if (this.loaded) this.send({ type: 'play', generation: this.generation });
    }
    if (this.canSeek() && this.player.playId) {
      const desired = playbackTarget();
      const now = Date.now();
      if (force || Math.abs(desired - this.player.positionMs) > 1500 && now - target.lastSeekAt > 1000) {
        target.lastSeekAt = now;
        this.seek(this.player.playId, desired);
      }
    }
    return this.player;
  }

  clearRoomPlayback(): void {
    if (!this.following) return;
    this.following = undefined;
    this.interrupt();
  }

  pauseForRoom(): void {
    this.following = undefined;
    this.interrupt();
  }

  enqueue(key: TrackKey, commandId?: string): QueueSnapshot {
    return this.enqueueBatch([key], commandId);
  }

  enqueueBatch(keys: TrackKey[], commandId?: string): QueueSnapshot {
    if (commandId && this.enqueuedCommands.has(commandId)) return this.queue();
    const tracks = new Map(keys.map((key) => {
      const track = this.requireTrack(key);
      return [track.id, track];
    }));
    if (this.upcoming.length + tracks.size > 2000) throw new HostError('UNKNOWN', '待播队列最多容纳 2000 首，请减少选择。');
    this.upcoming = [...Array.from(tracks.values(), (track) => this.item(track)), ...this.upcoming];
    if (commandId) {
      this.enqueuedCommands.add(commandId);
      if (this.enqueuedCommands.size > 1000) this.enqueuedCommands.delete(this.enqueuedCommands.values().next().value!);
    }
    return this.commitQueue();
  }

  changeQueue(queueId: string, revision: number, keep: boolean): QueueSnapshot {
    if (this.player.queueRevision !== revision) throw new HostError('STALE_REVISION', '待播队列已更新。', true);
    const index = this.upcoming.findIndex((item) => item.queueItemId === queueId);
    if (index === -1) throw new HostError('STALE_REVISION', '此条目已离开队列。', true);
    const [item] = this.upcoming.splice(index, 1);
    if (keep) this.upcoming.unshift(item);
    return this.commitQueue();
  }

  clear(): QueueSnapshot { this.upcoming = []; return this.commitQueue(); }

  refill(tracks: TrackSummary[]): QueueSnapshot {
    if (this.upcoming.length) return this.queue();
    this.upcoming = tracks.filter((track) => track.id !== this.current?.track.id).slice(0, 30).map((track) => this.item(track));
    return this.commitQueue();
  }

  audioEvent(event: AudioEvent): void {
    if (event.type === 'outputs' || event.type === 'outputResult' || event.type === 'spectrum') return;
    if (event.type === 'ready') { this.sendVolume(); return; }
    if (event.type === 'action') {
      const pos = event.positionMs;
      if (event.action === 'seek' && this.player.playId && this.canSeek() && Number.isSafeInteger(pos) && pos! >= 0) {
        void this.requestSeek(this.player.playId, pos!).catch(() => {});
      } else if (event.action === 'pause') void this.requestPause().catch(() => {});
      else if (event.action === 'play') void this.resume().catch(() => {});
      else if (event.action === 'next') void this.next().catch(() => {});
      else if (event.action === 'previous') void this.previous().catch(() => {});
      return;
    }
    if (event.generation !== this.generation || event.playId !== this.player.playId || !this.mediaUrl) return;
    if (!Number.isSafeInteger(event.positionMs) || event.positionMs < 0
      || (event.durationMs !== null && (!Number.isSafeInteger(event.durationMs) || event.durationMs < 0))
      || typeof event.seekable !== 'boolean') return;
    const { positionMs, durationMs, playId } = event;
    const seekable = event.seekable && this.options.media.supportsSeeking(this.mediaUrl);
    const position = { positionMs, durationMs, seekable };
    const seekabilityChanged = seekable !== this.player.seekable;
    this.player = { ...this.player, ...position, unseekableReason: seekable ? undefined : '此音频当前不支持拖动进度' };
    switch (event.type) {
      case 'loaded':
        if (!this.loaded) {
          this.loaded = true;
          this.clearOpenTimer();
          if (this.wantsPlay) this.send({ type: 'play', generation: this.generation });
          else this.patch({ status: 'paused' });
        }
        break;
      case 'playing':
        if (!this.wantsPlay) {
          this.send({ type: 'pause', generation: this.generation });
          break;
        }
        this.patch({ status: 'playing', error: null });
        if (!this.started && this.player.track) {
          this.started = true;
          void this.options.library.played(playId, this.player.track).catch(() => {});
        }
        this.persistSoon();
        break;
      case 'paused':
        if (!this.wantsPlay && this.loaded && this.player.status !== 'ended') this.patch({ status: 'paused' });
        this.persistSoon();
        break;
      case 'waiting':
        if (this.wantsPlay && this.loaded) this.patch({ status: 'buffering' });
        break;
      case 'ended':
        if (this.roomControls?.active()) {
          const itemId = this.following?.itemId;
          this.wantsPlay = false;
          this.patch({ status: 'ended' });
          this.persistSoon();
          if (itemId) void this.roomControls.submit({ kind: 'ended', roomItemId: itemId }).catch(() => {});
        } else if (this.player.mode === 'repeatOne' && this.current && this.wantsPlay) {
          void this.select(this.current).catch(() => {});
        } else if (this.upcoming.length && this.wantsPlay) void this.advance().catch(() => {});
        else {
          this.wantsPlay = false;
          this.patch({ status: 'ended' });
          this.persistSoon();
        }
        break;
      case 'error': this.handleAudioError(); break;
      case 'position':
        if (seekabilityChanged) this.patch({});
        this.options.position({ playId, positionSeq: ++this.positionSeq, ...position });
        if (Date.now() - this.savedAt >= 5000) this.persistSoon();
        break;
    }
  }

  sourceChanged({ selectionChanged, revokedSourceIds, unavailable }: SourceChange): void {
    const revoked = this.sourceId !== undefined && revokedSourceIds?.includes(this.sourceId);
    const pending = selectionChanged && this.pending && this.current?.track.key.kind === 'remote';
    const roomTarget = this.following;
    if (roomTarget && (revoked || pending || selectionChanged && !this.mediaUrl)) {
      if (!unavailable) {
        this.wantsPlay = roomTarget.playing;
        this.retryUsed = false;
        void this.loadCurrent(roomTarget.position).catch(() => {});
      } else {
        this.release();
        this.wantsPlay = false;
        const error = errorResult(new HostError('SOURCE_REQUIRED', '请激活一个可用的音源以收听房间歌曲。', true, 'chooseSource'));
        this.patch({ status: 'error', seekable: false, error });
      }
      return;
    }
    if (!revoked && !pending) return;
    if (this.wantsPlay && selectionChanged && !unavailable) {
      void this.loadCurrent(this.player.positionMs).catch(() => {});
      return;
    }
    this.release();
    this.wantsPlay = false;
    this.patch({ status: 'paused', seekable: false });
    this.persistSoon();
  }

  interrupt(): void {
    this.cancelPlaylist();
    if (!this.pending && !this.mediaUrl) return;
    this.release();
    this.wantsPlay = false;
    this.patch({ status: this.player.status === 'ended' ? 'ended' : 'paused', seekable: false });
    this.persistSoon();
  }

  async close(): Promise<void> {
    this.cancelPlaylist();
    this.release();
    this.clearRetired();
    await this.save();
  }

  private advance(): Promise<PlayerSnapshot> {
    const next = this.upcoming.shift();
    if (!next) return Promise.resolve(this.player);
    this.pushBack();
    return this.select(next);
  }

  private cancelPlaylist(): void {
    const pending = this.pendingPlaylist;
    this.pendingPlaylist = undefined;
    pending?.abort();
  }

  private canSeek(): boolean {
    return !!this.mediaUrl && this.player.seekable && this.options.media.supportsSeeking(this.mediaUrl);
  }

  private async select(item: QueueItem, playing = true, position: number | (() => number) = 0): Promise<PlayerSnapshot> {
    this.current = item;
    this.retryUsed = false;
    this.started = false;
    this.wantsPlay = playing;
    this.positionSeq = 0;
    const playId = randomUUID();
    this.release(this.options.crossfade?.() === true && this.player.status === 'playing');
    this.patch({
      playId, track: item.track, positionMs: typeof position === 'function' ? position() : position, durationMs: item.track.durationMs,
      quality: null, seekable: false, status: item.track.key.kind === 'local' ? 'loading' : 'resolving', error: null,
    }, true, true);
    this.persistSoon();
    return this.loadCurrent(position);
  }

  private async loadCurrent(position: number | (() => number), refresh = false, preferLocal = false): Promise<PlayerSnapshot> {
    const track = this.current?.track;
    const playId = this.player.playId;
    if (!track || !playId) return this.player;
    this.release();
    const generation = ++this.generation;
    const pending = new AbortController();
    this.pending = pending;
    this.patch({ error: null, seekable: false, status: track.key.kind === 'local' ? 'loading' : 'resolving' });
    try {
      let quality: Quality | null = null;
      if (track.key.kind === 'local') {
        const original = await this.options.library.mediaFor(track.key).catch(async (error) => {
          const copy = await this.options.offline?.(track, this.options.preferred());
          if (!copy) throw error;
          return copy.media;
        });
        pending.signal.throwIfAborted();
        this.mediaUrl = this.options.media.issue({ kind: 'local', ...original });
      } else {
        const preferred = this.options.preferred();
        const lookup = () => this.options.offline?.(track, preferred).catch(() => undefined);
        let offline = await lookup();
        pending.signal.throwIfAborted();
        const rank = (q: Quality) => QUALITY_ORDER.indexOf(q);
        const localRank = offline && rank(offline.quality);
        const upgrade = localRank !== undefined && localRank < rank(preferred)
          && (!track.qualities?.length || track.qualities.some(q => rank(q) > localRank && rank(q) <= rank(preferred)));
        let result: Awaited<ReturnType<ResolveRemote>> | undefined;
        if (!offline || (!preferLocal && (refresh || upgrade))) {
          let resolveError: unknown;
          try { result = await this.resolveRemote(track, preferred, pending.signal, refresh); }
          catch (error) { resolveError = error; }
          pending.signal.throwIfAborted();
          // A directory change or a clear can retire the fallback while the source resolves.
          if (offline && (!result || rank(offline.quality) >= rank(result.quality))) {
            offline = await lookup();
            pending.signal.throwIfAborted();
          }
          if (!result && !offline) throw resolveError;
        }
        if (offline && (!result || rank(offline.quality) >= rank(result.quality))) {
          this.mediaUrl = this.options.media.issue(offline.media);
          this.cachedFile = offline.media;
          quality = offline.quality;
        } else {
          if (!result) throw new HostError('SOURCE_RESOLVE_FAILED', '没有可用的音频。', true);
          this.mediaUrl = this.options.media.issue(result.media, this.options.cache?.(track, result));
          this.sourceId = result.media.sourceId;
          this.hasOfflineFallback = !!offline;
          quality = result.quality;
        }
      }
      this.patch({ status: this.wantsPlay ? 'loading' : 'paused', quality });
      this.send({ type: 'load', generation, playId, mediaUrl: this.mediaUrl,
        positionMs: typeof position === 'function' ? position() : position, title: track.title, artist: track.artistText, album: track.album });
      this.sendVolume();
      this.openTimer = setTimeout(() => {
        if (this.generation === generation && !this.loaded) this.handleAudioError();
      }, 15_000);
      return this.player;
    } catch (error) {
      if (pending.signal.aborted || generation !== this.generation) throw new DOMException('Cancelled', 'AbortError');
      if (error instanceof HostError && error.code === 'MEDIA_EXPIRED' && !this.retryUsed && !refresh && track.key.kind === 'remote') {
        this.retryUsed = true;
        return this.loadCurrent(position, true);
      }
      this.wantsPlay = false;
      this.patch({ status: 'error', error: errorResult(error) });
      throw error;
    } finally {
      if (this.pending === pending) this.pending = undefined;
    }
  }

  private handleAudioError(): void {
    const failure = this.options.media.failure(this.mediaUrl)
      ?? new HostError('UNKNOWN', '音频未能加载，请重试或检查格式。', true);
    if (this.cachedFile?.invalidate) {
      // Queue invalidation before lookup so a bad copy cannot win the retry.
      void this.cachedFile.invalidate().catch(() => {});
      if (!this.retryUsed) {
        this.retryUsed = true;
        void this.loadCurrent(this.player.positionMs, true).catch(() => {});
        return;
      }
    }
    if (this.hasOfflineFallback && !this.retryUsed) {
      this.retryUsed = true;
      void this.loadCurrent(this.player.positionMs, false, true).catch(() => {});
      return;
    }
    if (failure.code === 'MEDIA_EXPIRED' && !this.retryUsed && this.player.track?.key.kind === 'remote') {
      this.retryUsed = true;
      void this.loadCurrent(this.player.positionMs, true).catch(() => {});
      return;
    }
    this.release();
    this.wantsPlay = false;
    this.patch({ status: 'error', error: errorResult(failure), seekable: false });
  }

  private release(fade = false): void {
    this.clearOpenTimer();
    this.pending?.abort();
    this.pending = undefined;
    const media = this.mediaUrl;
    if (media) this.send({ type: 'unload', generation: this.generation, fade });
    if (media && fade) {
      this.retired.set(media, setTimeout(() => { this.retired.delete(media); this.options.media.revoke(media); }, (SWITCH_FADE_SECONDS + 0.12) * 1000));
    } else this.options.media.revoke(media);
    this.mediaUrl = undefined;
    this.sourceId = undefined;
    this.cachedFile = undefined;
    this.hasOfflineFallback = false;
    this.loaded = false;
  }

  private clearRetired(): void {
    for (const [media, timer] of this.retired) { clearTimeout(timer); this.options.media.revoke(media); }
    this.retired.clear();
  }

  private clearOpenTimer(): void {
    if (this.openTimer) clearTimeout(this.openTimer);
    this.openTimer = undefined;
  }

  private patch(patch: Partial<PlayerSnapshot>, queue = false, track = false): void {
    this.player = {
      ...this.player, ...patch, revision: this.player.revision + 1,
      queueRevision: this.player.queueRevision + Number(queue),
    };
    this.options.changed(this.player, queue ? this.queue() : undefined, track);
  }

  private sendVolume(): void {
    this.send({ type: 'volume', generation: this.generation, volume: this.player.volume, muted: this.player.muted || this.castMuted });
  }
  private send(command: AudioCommand): void { this.options.send(command); }
  private item(track: TrackSummary): QueueItem { return { queueItemId: randomUUID(), track }; }
  private pushBack(): void { if (this.current) this.back = [...this.back.slice(-99), this.current]; }
  private requireTrack(key: TrackKey): TrackSummary {
    const track = this.options.library.track(key);
    if (!track) throw new HostError('UNKNOWN', '曲目信息不可用。', true);
    return track;
  }
  private commitQueue(): QueueSnapshot {
    this.patch({}, true);
    this.persistSoon();
    return this.queue();
  }
  private persistSoon(): void { void this.save().catch(() => {}); }
  private async save(): Promise<void> {
    const { positionMs, mode, volume, muted } = this.player;
    this.savedAt = Date.now();
    const value: SavedPlayback = {
      current: this.current, upcoming: [...this.upcoming], back: [...this.back], positionMs, mode, volume, muted,
    };
    const writing = this.saving.then(() => this.options.storage.write([{ namespace: 'player', id: 'active', value }]));
    this.saving = writing.catch(() => {});
    await writing;
  }
}

function shuffled<T>(list: T[]): T[] {
  const result = [...list];
  for (let index = result.length - 1; index > 0; index--) {
    const other = randomInt(index + 1);
    [result[index], result[other]] = [result[other], result[index]];
  }
  return result;
}
