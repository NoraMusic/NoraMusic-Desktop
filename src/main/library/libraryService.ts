import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative } from 'node:path';
import { trackKeyToId } from '../../shared';
import { isPlaceholderArtwork, NO_ARTWORK, updatePlaylistTracks } from '../../shared/playlistArtwork';
import type {
  ArtworkRef, LibraryRootDTO, LibrarySnapshot, LocalScanProgress, LyricTimeline, PlayHistoryEntry,
  PlaylistBatchResult, PlaylistCoverDraft, PlaylistDetail, PlaylistPatch, PlaylistSummary, TrackKey, TrackSummary,
} from '../../shared';
import type { ArtworkSource } from '../catalog/remoteArtwork';
import { cloudPlaylistArtwork, hasCatalogTrackArtwork, withTrackArtwork } from '../catalog/trackArtwork';
import { HostError } from '../runtime/hostError';
import type { DesktopStorage, StorageEntry } from './storage';
import { inAudioCache, localMime, pathKey, readLocalMetadata, verifyLocalPath, walkAudio } from './localFiles';
import { parseLrc } from './lyrics';
import { readPlaylistCover } from './playlistCover';

export { NO_ARTWORK } from '../../shared/playlistArtwork';
export const RECENT_HISTORY_LIMIT = 200;
const FAVORITES = 'pl_fav';
const SCAN_LIMIT = 20_000;
const BROWSED_TRACK_LIMIT = 5000;

interface LocalTrack {
  track: TrackSummary;
  path: string;
  rootId: string;
  legacyCacheFile?: boolean;
  fingerprint?: string;
  lyrics?: { text: string; source: 'lrc' | 'embedded' };
}
interface Root { dto: LibraryRootDTO; path: string }
export interface HistoryRecord { playId: string; trackId: string; playedAtMs: number }
export interface HistoryDismissal { trackId: string; untilMs: number }
export interface RemoteTrack {
  track: TrackSummary;
  lastSeenMs?: number;
  artworkSource?: TrackArtworkSource;
  lyricText?: string;
  lyricHints?: Record<string, Record<string, string>>;
  sourceBinding?: Record<string, unknown>;
  sourceBindingProviderId?: string;
  cloudLxBinding?: Record<string, unknown>;
  cloudArtworkUrl?: string;
}

export interface TrackArtworkSource extends ArtworkSource {
  provider: string;
  principal?: string;
}

interface LibraryPlaylist extends PlaylistSummary {
  cloudArtworkUrl?: string;
  cloudArtworkPlatform?: string;
  useAutomaticArtwork?: boolean;
}

export interface PlaylistOrderRecord {
  ids: string[];
  updatedAtMs: number;
}

export interface FavoriteRecord {
  id: string;
  favoritedAtMs?: number;
}

export interface CloudCollectionChanges {
  tracks: RemoteTrack[];
  favorites: Array<{ id: string; present: boolean; favoritedAtMs?: number }>;
  playlists: Array<{ id: string; value?: LibraryPlaylist }>;
  playlistOrder?: PlaylistOrderRecord;
  storage: StorageEntry;
}

export class LibraryService {
  private tracks = new Map<string, LocalTrack>();
  private remote = new Map<string, RemoteTrack>();
  private retainedTracks?: () => Iterable<string>;
  private nextPrune = BROWSED_TRACK_LIMIT;
  private roots = new Map<string, Root>();
  private favorites = new Map<string, number>();
  private playlists = new Map<string, LibraryPlaylist>();
  private playlistOrder: PlaylistOrderRecord = { ids: [], updatedAtMs: 0 };
  private history = new Map<string, HistoryRecord>();
  private cloudHistory: readonly HistoryRecord[] = [];
  private dismissed = new Map<string, number>();
  private scan: LocalScanProgress | null = null;
  private scanController?: AbortController;
  private writes: Promise<unknown> = Promise.resolve();
  private readonly covers = new Map<string, PlaylistCoverDraft>();

  constructor(
    private readonly storage: DesktopStorage,
    private readonly artDir: string,
    private readonly onChanged: (snapshot: LibrarySnapshot) => void,
    private readonly onCollectionsChanged?: () => void,
  ) {}

  async restore(): Promise<void> {
    const [roots, files, remote, favorite, playlists, playlistOrders, history, dismissed] = await Promise.all([
      this.storage.read<Root>('root'), this.storage.read<LocalTrack>('file'),
      this.storage.read<RemoteTrack>('remote'), this.storage.read<string | FavoriteRecord>('favorite'),
      this.storage.read<LibraryPlaylist>('playlist'), this.storage.read<PlaylistOrderRecord>('playlistOrder'),
      this.storage.read<HistoryRecord>('history'), this.storage.read<HistoryDismissal>('historyDismissed'),
    ]);
    this.roots = new Map(roots.map((root) => [root.dto.rootId, root]));
    // Older scans could index cache files. Keep existing playlist and history references
    // resolvable, but do not advertise those files as independent local music.
    this.tracks = new Map(files.map(file => [file.track.id, inAudioCache(file.path) ? { ...file, legacyCacheFile: true } : file]));
    this.remote = new Map(remote.map((row) => [row.track.id, row]));
    const parsedFavorites = favorite
      .map((entry, index): { id: string; favoritedAtMs: number; index: number } | undefined => {
        if (typeof entry === 'string') return { id: entry, favoritedAtMs: 0, index };
        if (entry && typeof entry === 'object' && typeof entry.id === 'string') {
          const ts = typeof entry.favoritedAtMs === 'number' && Number.isFinite(entry.favoritedAtMs) && entry.favoritedAtMs > 0
            ? entry.favoritedAtMs : 0;
          return { id: entry.id, favoritedAtMs: ts, index };
        }
        return undefined;
      })
      .filter((entry): entry is { id: string; favoritedAtMs: number; index: number } => Boolean(entry))
      .sort((a, b) => (b.favoritedAtMs - a.favoritedAtMs) || (a.index - b.index));
    this.favorites = new Map(parsedFavorites.map(({ id, favoritedAtMs }) => [id, favoritedAtMs]));
    this.playlists = new Map(playlists.map((item) => [item.id, item]));
    const savedOrder = playlistOrders[0];
    this.playlistOrder = savedOrder && Array.isArray(savedOrder.ids)
      ? {
        ids: savedOrder.ids.filter((id): id is string => typeof id === 'string' && this.playlists.has(id)),
        updatedAtMs: typeof savedOrder.updatedAtMs === 'number' && Number.isFinite(savedOrder.updatedAtMs) ? savedOrder.updatedAtMs : 0,
      }
      : { ids: [], updatedAtMs: 0 };
    this.history = new Map(history.map((record) => [record.playId, record]));
    this.dismissed = new Map(dismissed.map((entry) => [entry.trackId, entry.untilMs]));
    const covers = await readdir(this.artDir).catch(() => []);
    await this.cleanArtwork(covers.filter((name) => name.startsWith('pl-')).map(localArt));
    this.changed();
  }

  snapshot(): LibrarySnapshot {
    const counts = new Map<string, number>();
    const local: TrackSummary[] = [];
    for (const { rootId, track, legacyCacheFile } of this.tracks.values()) {
      if (legacyCacheFile) continue;
      counts.set(rootId, (counts.get(rootId) ?? 0) + 1);
      local.push(track);
    }
    const recentHistory: PlayHistoryEntry[] = [];
    const history = [...this.history.values(), ...this.cloudHistory].sort((a, b) => b.playedAtMs - a.playedAtMs);
    const seen = new Set<string>();
    for (const record of history) {
      const track = this.trackById(record.trackId);
      if (!track || seen.has(track.id)) continue;
      if ((this.dismissed.get(record.trackId) ?? -1) >= record.playedAtMs) continue;
      seen.add(track.id);
      recentHistory.push({
        playId: record.playId, track, playedAtMs: record.playedAtMs,
        // Mobile uses the first second of 1970 to preserve the order of undated legacy plays.
        playedAtLabel: record.playedAtMs <= 1_000 ? '时间未知' : new Date(record.playedAtMs).toLocaleString('zh-CN'),
      });
      if (recentHistory.length >= RECENT_HISTORY_LIMIT) break;
    }
    return {
      favoriteTrackIds: [...this.favorites.keys()],
      playlists: [this.favoritePlaylist(), ...this.orderedPlaylists().map((playlist) => this.presentPlaylist(playlist))],
      recentHistory,
      local: {
        roots: [...this.roots.values()].map(({ dto }) => ({ ...dto, trackCount: counts.get(dto.rootId) ?? 0 })),
        tracks: local,
        scanJob: this.scan && { ...this.scan },
      },
    };
  }

  knownTracks(): { track: TrackSummary; path?: string }[] {
    const local = Array.from(this.tracks.values()).filter(file => !file.legacyCacheFile);
    return [...local, ...Array.from(this.remote.values(),
      ({ track, cloudArtworkUrl }) => ({ track: withTrackArtwork(track, cloudArtworkUrl) }))];
  }

  // Wait for the host to restore the queue, downloads and cache before removing old search results.
  async limitBrowsedTracks(retained: () => Iterable<string>): Promise<void> {
    await this.serialize(async () => {
      this.retainedTracks = retained;
      await this.pruneBrowsedTracks();
    });
  }

  private async pruneBrowsedTracks(): Promise<void> {
    if (!this.retainedTracks || this.remote.size <= this.nextPrune) return;
    const keep = new Set(this.retainedTracks());
    for (const id of this.favorites.keys()) keep.add(id);
    for (const playlist of this.playlists.values()) for (const id of playlist.trackIds) keep.add(id);
    for (const { trackId } of this.history.values()) keep.add(trackId);
    for (const { trackId } of this.cloudHistory) keep.add(trackId);
    const browsed = [...this.remote.values()].filter(item => !keep.has(item.track.id));
    // Prefer the most recent insertion if two pages arrived in the same millisecond.
    const expired = browsed.reverse().sort((a, b) => (b.lastSeenMs ?? 0) - (a.lastSeenMs ?? 0)).slice(BROWSED_TRACK_LIMIT);
    if (expired.length) {
      await this.storage.write(expired.map(({ track }) => ({ namespace: 'remote', id: track.id })));
      for (const { track } of expired) this.remote.delete(track.id);
    }
    // Avoid scanning a large permanent library again on each page.
    this.nextPrune = this.remote.size + 250;
  }

  track(key: TrackKey): TrackSummary | undefined {
    return this.trackById(trackKeyToId(key));
  }

  trackById(id: string): TrackSummary | undefined {
    const remote = this.remote.get(id);
    return this.tracks.get(id)?.track ?? (remote && withTrackArtwork(remote.track, remote.cloudArtworkUrl));
  }

  private rawTrackById(id: string): TrackSummary | undefined {
    return this.tracks.get(id)?.track ?? this.remote.get(id)?.track;
  }

  remoteTrack(key: TrackKey): RemoteTrack | undefined {
    return this.remoteTrackById(trackKeyToId(key));
  }

  remoteTrackById(id: string): RemoteTrack | undefined {
    return this.remote.get(id);
  }

  findRemoteTrack(platforms: string[], requiresLxBinding = true): TrackSummary | undefined {
    for (const { track, sourceBinding, cloudLxBinding } of this.remote.values()) {
      if (track.key.kind === 'remote' && platforms.includes(track.key.platform) && (!requiresLxBinding || sourceBinding || cloudLxBinding)) return track;
    }
  }

  async rememberRemote(items: RemoteTrack[], signal?: AbortSignal): Promise<void> {
    if (!items.length) return;
    await this.serialize(async () => {
      signal?.throwIfAborted();
      const next = items.map((item) => {
        const previous = this.remote.get(item.track.id);
        if (!previous) return item;
        const providers = new Set(item.track.providerIds);
        const previousProviders = previous.track.providerIds ?? [];
        // A scoped search can refresh one provider's metadata while other providers are absent.
        const omittedProvider = previousProviders.some((providerId) => !providers.has(providerId));
        const qualities = omittedProvider && previous.track.qualities?.length
          ? [...new Set([...(item.track.qualities ?? []), ...previous.track.qualities])]
          : item.track.qualities;
        const keepArtwork = isPlaceholderArtwork(item.track.artwork);
        return {
          track: { ...item.track, ...(keepArtwork && { artwork: previous.track.artwork }),
            qualities, providerIds: [...new Set([...providers, ...previousProviders])] },
          artworkSource: item.artworkSource ?? (keepArtwork ? previous.artworkSource : undefined),
          lyricText: item.lyricText ?? previous.lyricText,
          lyricHints: item.lyricHints ? { ...previous.lyricHints, ...item.lyricHints } : previous.lyricHints,
          sourceBinding: item.sourceBinding ?? previous.sourceBinding,
          sourceBindingProviderId: item.sourceBinding
            ? item.sourceBindingProviderId ?? item.track.providerId
            : previous.sourceBindingProviderId ?? previous.track.providerId,
          cloudLxBinding: previous.cloudLxBinding,
          cloudArtworkUrl: previous.cloudArtworkUrl,
        };
      });
      await this.storeRemote(next);
    });
  }

  async rememberTrackArtwork(id: string, artwork: TrackSummary['artwork'], source: TrackArtworkSource,
    previousSource: TrackArtworkSource | undefined, signal: AbortSignal): Promise<void> {
    await this.serialize(async () => {
      signal.throwIfAborted();
      const row = this.remote.get(id);
      if (!row || !hasCatalogTrackArtwork(row.track) || row.artworkSource !== previousSource) return;
      await this.storeRemote([{ ...row, track: { ...row.track, artwork }, artworkSource: source }]);
    });
  }

  async rememberTrackSourceBinding(key: TrackKey, binding: Record<string, unknown>, providerId: string, signal: AbortSignal): Promise<void> {
    await this.serialize(async () => {
      signal.throwIfAborted();
      const row = this.remoteTrack(key);
      if (!row || row.sourceBinding) return;
      await this.storeRemote([{ ...row, sourceBinding: binding, sourceBindingProviderId: providerId }]);
    });
  }

  private async storeRemote(items: RemoteTrack[]): Promise<void> {
    const coverChanges = new Set(items.filter(({ track }) =>
      track.artwork.url !== this.rawTrackById(track.id)?.artwork.url).map(({ track }) => track.id));
    const affected = coverChanges.size ? [...this.playlists.values()].filter((playlist) =>
      !playlist.customArtwork && playlist.trackIds.some((id) => coverChanges.has(id))) : [];
    const priorCovers = affected.map((playlist) => this.presentPlaylist(playlist).artwork.url);
    const now = Date.now();
    const rows = items.map(item => ({ ...item, lastSeenMs: now }));
    await this.storage.write(rows.map((item) => ({ namespace: 'remote', id: item.track.id, value: item })));
    for (const item of rows) this.remote.set(item.track.id, item);
    await this.pruneBrowsedTracks();
    if (affected.some((playlist, index) => this.presentPlaylist(playlist).artwork.url !== priorCovers[index])) this.changed();
  }

  async mediaFor(key: TrackKey): Promise<{ root: string; path: string; mime: string }> {
    const id = trackKeyToId(key);
    const local = this.tracks.get(id);
    const root = local && this.roots.get(local.rootId);
    const mime = local && localMime(local.path);
    if (local && local.rootId && root && mime) {
      try {
        const path = await verifyLocalPath(root.path, local.path);
        if (this.roots.get(local.rootId) !== root) throw new Error('Directory removed');
        return { root: root.path, path, mime };
      } catch {
        if (!local.track.localFileMissing) {
          const missing = { ...local, track: { ...local.track, localFileMissing: true } };
          await this.saveFile(missing, local);
        }
      }
    }
    throw new HostError('LOCAL_FILE_MISSING', '本地文件已移动或不可访问，请重新定位。', true, 'pickLocalFile', key.kind === 'local' ? key.fileId : undefined);
  }

  lyrics(key: TrackKey | undefined, playId: string | null, offsetMs: number): LyricTimeline {
    const trackId = key ? trackKeyToId(key) : null;
    const local = trackId ? this.tracks.get(trackId)?.lyrics : undefined;
    const remote = trackId ? this.remote.get(trackId)?.lyricText : undefined;
    const lines = parseLrc(local?.text ?? remote ?? '');
    return {
      playId, trackId, offsetMs, lines,
      source: lines.length ? (local?.source ?? 'provider') : 'none',
    };
  }

  async reloadLyrics(key: TrackKey | undefined, playId: string | null, offsetMs: number): Promise<LyricTimeline> {
    if (key?.kind === 'local') {
      const media = await this.mediaFor(key);
      const metadata = await readLocalMetadata(media.root, media.path);
      const row = this.tracks.get(trackKeyToId(key));
      if (row) await this.saveFile({ ...row, lyrics: metadata.lyrics }, row);
    }
    return this.lyrics(key, playId, offsetMs);
  }

  async importFolder(folder: string): Promise<LibrarySnapshot> {
    return this.runScan(async () => {
      const path = await realpath(folder);
      if (!(await stat(path)).isDirectory()) throw new HostError('UNKNOWN', '请选择音乐目录。');
      return [await this.addRoot(path)];
    });
  }

  async rescanRoot(rootId?: string): Promise<LibrarySnapshot> {
    return this.runScan(() => {
      if (rootId === undefined) return [...this.roots.values()];
      const root = this.roots.get(rootId);
      if (!root) throw new HostError('UNKNOWN', '本地目录不存在。');
      return [root];
    });
  }

  private async runScan(selectRoots: () => Root[] | Promise<Root[]>): Promise<LibrarySnapshot> {
    if (this.scanController) throw new HostError('UNKNOWN', '正在扫描目录。', true);
    const controller = new AbortController();
    this.scanController = controller;
    try {
      const existing = new Map([...this.tracks.values()].map((item) => [pathKey(item.path), item]));
      const failures: string[] = [];
      for (const root of await selectRoots()) {
        controller.signal.throwIfAborted();
        try {
          await this.scanRoot(root, existing, controller.signal);
        } catch (error) {
          controller.signal.throwIfAborted();
          failures.push(root.dto.displayName);
        }
      }
      controller.signal.throwIfAborted();
      if (failures.length) throw new HostError('UNKNOWN', `无法完整扫描目录：${failures.join('、')}。请检查目录访问权限。`, true);
    } finally {
      this.scanController = undefined;
      this.scan = null;
      this.changed();
    }
    return this.snapshot();
  }

  cancelScan(): void { this.scanController?.abort(); }

  private async scanRoot(root: Root, existing: Map<string, LocalTrack>, signal: AbortSignal): Promise<void> {
    const batch: LocalTrack[] = [];
    const seen = new Set<string>();
    let scanned = 0;
    let complete = true;
    this.scan = { active: true, rootName: root.dto.displayName, scanned, total: 0 };
    this.changed();
    const resolved = await realpath(root.path).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return undefined;
      throw error;
    });
    if (resolved && pathKey(resolved) !== pathKey(root.path)) throw new Error('Authorized root was replaced');
    try {
      if (resolved && (await stat(resolved)).isDirectory()) {
        for await (const file of walkAudio(root.path, signal)) {
          if (scanned === SCAN_LIMIT) { complete = false; break; }
          scanned++;
          const safe = await verifyLocalPath(root.path, file).catch(() => undefined);
          if (safe) {
            const location = pathKey(safe);
            seen.add(location);
            const previous = existing.get(location);
            const fingerprint = await this.fingerprint(safe);
            if (!previous || (previous.rootId === root.dto.rootId
              && (!previous.track.audioSpecs || previous.fingerprint !== fingerprint || previous.track.localFileMissing))) {
              const item = await this.buildFile(root, safe, previous?.track.key, fingerprint);
              batch.push(item);
              existing.set(location, item);
            }
          } else {
            // An unreadable path may still exist. Only an exhaustive scan can mark missing files.
            complete = false;
          }
          if (scanned % 25 === 0) await this.flushScan(batch, root, scanned);
        }
      }
      if (complete && !signal.aborted) {
        for (const [location, item] of existing) {
          if (item.rootId === root.dto.rootId && !item.track.localFileMissing && !seen.has(location)) {
            const missing = { ...item, track: { ...item.track, localFileMissing: true } };
            batch.push(missing);
            existing.set(location, missing);
          }
        }
      }
    } finally {
      await this.flushScan(batch, root, scanned);
    }
  }

  async removeRoot(rootId: string): Promise<LibrarySnapshot> {
    return this.serialize(async () => {
      if (this.scanController) throw new HostError('UNKNOWN', '请先结束正在运行的扫描。', true);
      if (!this.roots.has(rootId)) throw new HostError('UNKNOWN', '本地目录不存在。');
      const files = [...this.tracks.values()].filter((file) => file.rootId === rootId);
      const ids = new Set(files.map((file) => file.track.id));
      const favorites = [...ids].filter((id) => this.favorites.has(id));
      const history = [...this.history.values()].filter((entry) => ids.has(entry.trackId));
      const previous = [...this.playlists.values()].filter((pl) => pl.trackIds.some((id) => ids.has(id)));
      const playlists = previous.map((pl) => this.withTracks(pl, pl.trackIds.filter((id) => !ids.has(id))));
      await this.storage.write([
        { namespace: 'root', id: rootId },
        ...files.map(({ track }) => ({ namespace: 'file', id: track.id })),
        ...favorites.map((id) => ({ namespace: 'favorite', id })),
        ...history.map(({ playId }) => ({ namespace: 'history', id: playId })),
        ...playlists.map((value) => ({ namespace: 'playlist', id: value.id, value })),
      ]);
      this.roots.delete(rootId);
      for (const id of ids) this.tracks.delete(id);
      for (const id of favorites) this.favorites.delete(id);
      for (const { playId } of history) this.history.delete(playId);
      for (const playlist of playlists) this.playlists.set(playlist.id, playlist);
      await this.cleanArtwork([...files.map(({ track }) => track.artwork), ...previous.map((pl) => pl.artwork)]);
      this.changed();
      if (favorites.length || playlists.length) this.onCollectionsChanged?.();
      return this.snapshot();
    });
  }

  async relocate(fileId: string, chosenPath: string): Promise<LibrarySnapshot> {
    const key: TrackKey = { kind: 'local', fileId };
    const previous = this.tracks.get(trackKeyToId(key));
    if (!previous) throw new HostError('LOCAL_FILE_MISSING', '曲目不存在。');
    if (this.scanController) throw new HostError('UNKNOWN', '请在扫描结束后重新定位。', true);
    if (!localMime(chosenPath) || !(await lstat(chosenPath)).isFile()) {
      throw new HostError('UNKNOWN', '请选择支持的音频文件。');
    }
    const path = await realpath(chosenPath);
    const root = await this.addRoot(dirname(path));
    const duplicate = [...this.tracks.values()].find((item) => pathKey(item.path) === pathKey(path));
    if (duplicate && duplicate.track.id !== trackKeyToId(key)) {
      throw new HostError('UNKNOWN', '此文件已存在于资料库。');
    }
    const item = await this.buildFile(root, await verifyLocalPath(root.path, path), key);
    if (!await this.saveFile(item, previous)) throw new HostError('STALE_REVISION', '本地曲目已变更，请重试。', true);
    return this.snapshot();
  }

  async favorite(key: TrackKey, favorite: boolean, onlyCurrent?: () => boolean): Promise<LibrarySnapshot> {
    return await this.serialize(async () => {
      if (onlyCurrent && !onlyCurrent()) throw new HostError('STALE_REVISION', '当前曲目已切换。', true);
      const id = this.requireTrack(key).id;
      if (favorite) {
        const favoritedAtMs = this.nextFavoriteTimestamp();
        await this.storage.write([{ namespace: 'favorite', id, value: { id, favoritedAtMs } }]);
        this.prependFavorites([{ id, favoritedAtMs }]);
      } else {
        await this.storage.write([{ namespace: 'favorite', id, value: undefined }]);
        this.favorites.delete(id);
      }
      this.changed();
      this.onCollectionsChanged?.();
      return this.snapshot();
    });
  }

  async createPlaylist(name: string, keys: readonly TrackKey[] = []): Promise<PlaylistSummary> {
    name = this.playlistName(name);
    return await this.serialize(async () => {
      const trackIds = [...new Set(keys.map((key) => this.requireTrack(key).id))];
      const now = Date.now();
      const playlist = this.withTracks({
        id: randomUUID(), name, subtitle: '', description: '', curator: '本地',
        trackIds: [], trackCount: 0, artwork: NO_ARTWORK, custom: true, createdAtMs: now,
      }, trackIds);
      const nextOrder: PlaylistOrderRecord = {
        ids: [playlist.id, ...this.orderedPlaylists().map((item) => item.id)],
        updatedAtMs: now,
      };
      await this.storage.write([
        { namespace: 'playlist', id: playlist.id, value: playlist },
        { namespace: 'playlistOrder', id: 'default', value: nextOrder },
      ]);
      this.playlists.set(playlist.id, playlist);
      this.playlistOrder = nextOrder;
      this.changed();
      this.onCollectionsChanged?.();
      return this.presentPlaylist(playlist);
    });
  }

  async deletePlaylist(id: string): Promise<LibrarySnapshot> {
    return await this.serialize(async () => {
      const playlist = this.requirePlaylist(id);
      const nextOrder: PlaylistOrderRecord = {
        ids: this.orderedPlaylists().map((item) => item.id).filter((itemId) => itemId !== id),
        updatedAtMs: Date.now(),
      };
      await this.storage.write([
        { namespace: 'playlist', id },
        { namespace: 'playlistOrder', id: 'default', value: nextOrder },
      ]);
      this.playlists.delete(id);
      this.playlistOrder = nextOrder;
      const draft = this.covers.get(id);
      this.covers.delete(id);
      await this.cleanArtwork([playlist.artwork, ...(draft ? [draft.artwork] : [])]);
      this.changed();
      this.onCollectionsChanged?.();
      return this.snapshot();
    });
  }

  playlist(id: string): PlaylistDetail | undefined {
    const playlist = id === FAVORITES ? this.favoritePlaylist() : this.playlists.get(id);
    if (!playlist) return;
    return {
      playlist: this.presentPlaylist(playlist),
      tracks: playlist.trackIds.flatMap((trackId) => {
        const track = this.trackById(trackId);
        return track ? [track] : [];
      }),
    };
  }

  async editPlaylist(id: string, key: TrackKey, add: boolean): Promise<PlaylistSummary> {
    return (await this.editTracks(id, [key], add)).playlist;
  }

  addTracksToPlaylist(id: string, keys: TrackKey[]): Promise<PlaylistBatchResult> {
    return this.editTracks(id, keys, true);
  }

  removeTracksFromPlaylist(id: string, keys: TrackKey[]): Promise<PlaylistBatchResult> {
    return this.editTracks(id, keys, false);
  }

  private async editTracks(id: string, keys: TrackKey[], add: boolean): Promise<PlaylistBatchResult> {
    return await this.serialize(async () => {
      const isFavorites = id === FAVORITES;
      const playlist = isFavorites ? this.favoritePlaylist() : this.requirePlaylist(id);
      const present = new Set(playlist.trackIds);
      const requested = [...new Set(keys.map((key) => add ? this.requireTrack(key).id : trackKeyToId(key)))];
      const changed = requested.filter((trackId) => present.has(trackId) !== add);
      if (!changed.length) return { playlist: this.presentPlaylist(playlist), changed: 0, skipped: keys.length };
      let next: LibraryPlaylist;
      if (isFavorites) {
        if (add) {
          const base = this.nextFavoriteTimestamp(changed.length);
          const added = changed.map((trackId, index) => ({ id: trackId, favoritedAtMs: base - index }));
          await this.storage.write(added.map(({ id: trackId, favoritedAtMs }) => ({
            namespace: 'favorite', id: trackId, value: { id: trackId, favoritedAtMs },
          })));
          this.prependFavorites(added);
        } else {
          await this.storage.write(changed.map((trackId) => ({ namespace: 'favorite', id: trackId, value: undefined })));
          for (const trackId of changed) this.favorites.delete(trackId);
        }
        next = this.favoritePlaylist();
      } else {
        const removed = new Set(changed);
        next = this.withTracks(playlist, add ? [...changed, ...playlist.trackIds] : playlist.trackIds.filter((trackId) => !removed.has(trackId)));
        await this.storePlaylist(next);
      }
      this.collectionsChanged();
      return { playlist: this.presentPlaylist(next), changed: changed.length, skipped: keys.length - changed.length };
    });
  }

  async stagePlaylistCover(id: string, path: string): Promise<PlaylistCoverDraft> {
    const { bytes, extension } = await readPlaylistCover(path);
    return this.serialize(async () => {
      this.requirePlaylist(id);
      const token = randomUUID();
      const name = `pl-${token}.${extension}`;
      await this.writeArtwork(name, bytes);
      const draft = { token, artwork: localArt(name) };
      const previous = this.covers.get(id);
      this.covers.set(id, draft);
      if (previous) await this.cleanArtwork([previous.artwork]);
      return draft;
    });
  }

  async updatePlaylist(id: string, patch: PlaylistPatch): Promise<PlaylistSummary> {
    return this.serialize(async () => {
      const playlist = this.requirePlaylist(id);
      const name = patch.name === undefined ? playlist.name : this.playlistName(patch.name);
      const description = patch.description ?? playlist.description;
      if (typeof description !== 'string' || Array.from(description).length > 2048 || description.includes('\0')) {
        throw new HostError('UNKNOWN', '歌单简介最多 2048 字。');
      }
      const draft = this.covers.get(id);
      let next = { ...playlist, name, description };
      if (patch.coverToken === null) {
        next = this.withTracks({ ...next, artwork: NO_ARTWORK, customArtwork: undefined, artworkTrackId: undefined,
          useAutomaticArtwork: next.cloudArtworkUrl ? true : undefined }, next.trackIds);
      } else if (patch.coverToken !== undefined) {
        if (!draft || draft.token !== patch.coverToken) throw new HostError('UNKNOWN', '封面预览已失效，请重新选择。', true);
        next = { ...next, artwork: draft.artwork, customArtwork: true, artworkTrackId: undefined };
      }
      await this.storePlaylist(next);
      this.covers.delete(id);
      await this.cleanArtwork([playlist.artwork, ...(draft ? [draft.artwork] : [])]);
      this.collectionsChanged();
      return this.presentPlaylist(next);
    });
  }

  async reorderPlaylist(id: string, trackIds: string[]): Promise<PlaylistSummary> {
    return this.serialize(async () => {
      const playlist = this.requirePlaylist(id);
      const previous = new Set(playlist.trackIds);
      if (trackIds.length !== playlist.trackIds.length || new Set(trackIds).size !== trackIds.length
        || trackIds.some((trackId) => !previous.has(trackId))) {
        throw new HostError('STALE_REVISION', '歌单曲目已变更，请刷新后重试。', true);
      }
      const next = this.withTracks(playlist, [...trackIds]);
      await this.storePlaylist(next);
      this.collectionsChanged();
      return this.presentPlaylist(next);
    });
  }

  async reorderPlaylists(playlistIds: readonly string[]): Promise<LibrarySnapshot> {
    return this.serialize(async () => {
      if (playlistIds.length !== this.playlists.size || new Set(playlistIds).size !== this.playlists.size
        || playlistIds.some((id) => !this.playlists.has(id))) {
        throw new HostError('STALE_REVISION', '歌单列表已变更，请刷新后重试。', true);
      }
      const nextOrder: PlaylistOrderRecord = { ids: [...playlistIds], updatedAtMs: Date.now() };
      await this.storage.write([{ namespace: 'playlistOrder', id: 'default', value: nextOrder }]);
      this.playlistOrder = nextOrder;
      this.collectionsChanged();
      return this.snapshot();
    });
  }

  async played(playId: string, track: TrackSummary): Promise<void> {
    await this.serialize(async () => {
      if (this.history.has(playId)) return;
      const value = { playId, trackId: track.id, playedAtMs: Date.now() };
      const entries: StorageEntry[] = [{ namespace: 'history', id: playId, value }];
      if (this.history.size >= 1000) {
        const oldest = [...this.history.values()].sort((a, b) => a.playedAtMs - b.playedAtMs)[0];
        entries.push({ namespace: 'history', id: oldest.playId });
      }
      await this.storage.write(entries);
      this.history.set(playId, value);
      if (entries[1]) this.history.delete(entries[1].id);
      if (track.key.kind === 'remote' && !['demo', 'local'].includes(track.key.platform)) {
        this.collectionsChanged();
      } else {
        this.changed();
      }
    });
  }

  async removeRecent(playId: string): Promise<LibrarySnapshot> {
    return this.serialize(async () => {
      const record = [...this.history.values(), ...this.cloudHistory].find((entry) => entry.playId === playId);
      if (!record) throw new HostError('UNKNOWN', '这条播放记录已不存在。', true);
      const untilMs = Math.max(record.playedAtMs, this.dismissed.get(record.trackId) ?? 0);
      const stale = [...this.history.values()].filter((entry) => entry.trackId === record.trackId && entry.playedAtMs <= untilMs);
      await this.storage.write([
        ...stale.map(({ playId: id }) => ({ namespace: 'history', id })),
        { namespace: 'historyDismissed', id: record.trackId, value: { trackId: record.trackId, untilMs } },
      ]);
      for (const { playId: id } of stale) this.history.delete(id);
      this.dismissed.set(record.trackId, untilMs);
      this.changed();
      return this.snapshot();
    });
  }

  setCloudHistory(history: readonly HistoryRecord[]): void {
    if (history.length === this.cloudHistory.length && history.every(({ playId }, index) => playId === this.cloudHistory[index].playId)) return;
    this.cloudHistory = history;
    this.changed();
  }

  cloudCollections(): Pick<LibrarySnapshot, 'favoriteTrackIds' | 'playlists'> & {
    favoriteAddedAt: ReadonlyMap<string, number>;
    playlistOrder: PlaylistOrderRecord;
    recentHistory: HistoryRecord[];
  } {
    const ordered = this.orderedPlaylists();
    const latestByTrack = new Map<string, HistoryRecord>();
    for (const record of this.history.values()) {
      const dismissedUntil = this.dismissed.get(record.trackId) ?? 0;
      if (record.playedAtMs <= dismissedUntil) continue;
      const existing = latestByTrack.get(record.trackId);
      if (!existing || record.playedAtMs > existing.playedAtMs) {
        latestByTrack.set(record.trackId, record);
      }
    }
    const recentHistory = [...latestByTrack.values()]
      .sort((a, b) => b.playedAtMs - a.playedAtMs)
      .slice(0, RECENT_HISTORY_LIMIT);
    return {
      favoriteTrackIds: [...this.favorites.keys()],
      favoriteAddedAt: new Map(this.favorites),
      playlists: ordered,
      playlistOrder: {
        ids: ordered.map((playlist) => playlist.id),
        updatedAtMs: this.playlistOrder.updatedAtMs,
      },
      recentHistory,
    };
  }

  cloudPlaylist(id: string): LibraryPlaylist | undefined {
    return this.playlists.get(id);
  }

  syncedPlaylistArtwork(id: string): { url: string; platforms: string[]; fallback: ArtworkRef } | undefined {
    const playlist = this.playlists.get(id);
    if (!playlist?.cloudArtworkUrl || playlist.customArtwork || playlist.useAutomaticArtwork) return;
    const platforms = new Set(playlist.cloudArtworkPlatform ? [playlist.cloudArtworkPlatform] : []);
    for (const id of playlist.trackIds) {
      const key = this.remote.get(id)?.track.key;
      if (key?.kind === 'remote') platforms.add(key.platform);
    }
    return { url: playlist.cloudArtworkUrl, platforms: [...platforms], fallback: this.presentAutomaticPlaylist(playlist).artwork };
  }

  async applyCloudCollections(build: () => CloudCollectionChanges): Promise<void> {
    await this.serialize(async () => {
      const { tracks, favorites, playlists, playlistOrder: incomingOrder, storage } = build();
      const remote = new Map<string, RemoteTrack>();
      for (const item of tracks) {
        const id = item.track.id;
        const previous = remote.get(id) ?? this.remote.get(id);
        if (!previous) {
          remote.set(id, item);
          continue;
        }
        const cover = item.cloudArtworkUrl ?? previous.cloudArtworkUrl;
        const binding = item.cloudLxBinding ?? previous.cloudLxBinding;
        if (cover !== previous.cloudArtworkUrl || JSON.stringify(binding) !== JSON.stringify(previous.cloudLxBinding)) {
          remote.set(id, { ...previous, cloudArtworkUrl: cover, cloudLxBinding: binding });
        }
      }
      const artworkChanged = [...remote].some(([id, item]) => item.cloudArtworkUrl !== this.remote.get(id)?.cloudArtworkUrl);
      const updatedPlaylists = playlists.map(({ id, value }) => ({
        id, value: value && updatePlaylistTracks(value, value.trackIds, (trackId) =>
          this.rawTrackById(trackId)?.artwork ?? remote.get(trackId)?.track.artwork),
      }));

      // Compute merged playlist order without touching unchanged playlist rows
      const previousOrderIds = this.orderedPlaylists().map((item) => item.id);
      const nextPlaylists = new Map(this.playlists);
      const newlyAdded: LibraryPlaylist[] = [];
      for (const { id, value } of updatedPlaylists) {
        if (value) {
          if (!this.playlists.has(id)) newlyAdded.push(value);
          nextPlaylists.set(id, value);
        } else {
          nextPlaylists.delete(id);
        }
      }
      const nextOrder = this.mergePlaylistOrder(nextPlaylists, previousOrderIds, newlyAdded, incomingOrder);
      const orderChanged = nextOrder.ids.length !== previousOrderIds.length
        || nextOrder.ids.some((id, index) => id !== previousOrderIds[index])
        || (incomingOrder !== undefined && nextOrder.updatedAtMs !== this.playlistOrder.updatedAtMs);

      await this.storage.write([
        storage,
        ...Array.from(remote, ([id, value]) => ({ namespace: 'remote', id, value })),
        ...favorites.map(({ id, present, favoritedAtMs }) => ({
          namespace: 'favorite',
          id,
          value: present
            ? (favoritedAtMs && favoritedAtMs > 0 ? { id, favoritedAtMs } : id)
            : undefined,
        })),
        ...updatedPlaylists.map(({ id, value }) => ({ namespace: 'playlist', id, value })),
        ...(orderChanged ? [{ namespace: 'playlistOrder', id: 'default', value: nextOrder }] : []),
      ]);
      for (const [id, value] of remote) this.remote.set(id, value);
      if (favorites.length) this.applyCloudFavorites(favorites);
      for (const { id, value } of updatedPlaylists) {
        if (value) this.playlists.set(id, value);
        else this.playlists.delete(id);
      }
      if (orderChanged) this.playlistOrder = nextOrder;
      if (favorites.length || playlists.length || artworkChanged || orderChanged) this.changed();
    });
  }

  private async addRoot(path: string): Promise<Root> {
    if (inAudioCache(path)) throw new HostError('UNKNOWN', '音乐缓存目录中的文件由播放器管理，请选择其他位置。');
    return await this.serialize(async () => {
      const same = [...this.roots.values()].find((root) => pathKey(root.path) === pathKey(path));
      if (same) return same;
      const dto: LibraryRootDTO = { rootId: randomUUID(), displayName: basename(path) || '音乐目录', addedAt: new Date().toISOString(), trackCount: 0 };
      const root = { dto, path };
      await this.storage.write([{ namespace: 'root', id: dto.rootId, value: root }]);
      this.roots.set(dto.rootId, root);
      return root;
    });
  }

  private async fingerprint(path: string): Promise<string> {
    const info = await stat(path);
    return `${info.size}:${info.mtimeMs}:${info.ctimeMs}`;
  }

  private async buildFile(root: Root, path: string, previous?: TrackKey, fingerprint?: string): Promise<LocalTrack> {
    fingerprint ??= await this.fingerprint(path);
    const info = await readLocalMetadata(root.path, path);
    const key: TrackKey = previous?.kind === 'local' ? previous : { kind: 'local', fileId: randomUUID() };
    let artwork: TrackSummary['artwork'] = NO_ARTWORK;
    if (info.picture) {
      const ext = info.picture.type === 'image/png' ? 'png' : info.picture.type === 'image/webp' ? 'webp' : 'jpg';
      const name = `${randomUUID()}.${ext}`;
      await this.writeArtwork(name, info.picture.data);
      artwork = localArt(name);
    }
    return {
      path, rootId: root.dto.rootId, lyrics: info.lyrics, fingerprint,
      track: {
        key, id: trackKeyToId(key), title: info.title, artists: info.artists,
        artistText: info.artists.join('、'), album: info.album, durationMs: info.durationMs,
        artwork, localRootId: root.dto.rootId, localDisplayPath: relative(root.path, path),
        audioSpecs: info.audioSpecs, srLabel: info.srLabel, sizeLabel: info.sizeLabel, qualityBadge: info.qualityBadge,
        seekableHint: true,
      },
    };
  }

  private async flushScan(batch: LocalTrack[], root: Root, scanned: number): Promise<void> {
    if (batch.length) await this.serialize(() => this.saveFiles(batch.splice(0)));
    this.scan = { active: true, rootName: root.dto.displayName, scanned, total: 0 };
    this.changed();
  }

  private async saveFile(item: LocalTrack, previous: LocalTrack): Promise<boolean> {
    return this.serialize(async () => {
      if (!this.roots.has(item.rootId) || this.tracks.get(item.track.id) !== previous) {
        await this.cleanArtwork([item.track.artwork]);
        return false;
      }
      await this.saveFiles([item]);
      this.changed();
      return true;
    });
  }

  private async saveFiles(files: LocalTrack[]): Promise<void> {
    const art = new Map(files.filter(({ track }) => this.tracks.get(track.id)?.track.artwork.url !== track.artwork.url)
      .map(({ track }) => [track.id, track.artwork]));
    const oldArt = files.flatMap(({ track }) => this.tracks.get(track.id)?.track.artwork ?? []);
    const playlists = art.size ? [...this.playlists.values()]
      .filter((pl) => pl.trackIds.some((id) => art.has(id)))
      .map((pl) => updatePlaylistTracks(pl, pl.trackIds, (id) => art.get(id) ?? this.rawTrackById(id)?.artwork))
      .filter((pl) => pl.artwork.url !== this.playlists.get(pl.id)?.artwork.url || pl.artworkTrackId !== this.playlists.get(pl.id)?.artworkTrackId)
      : [];
    try {
      await this.storage.write([
        ...files.map((value) => ({ namespace: 'file', id: value.track.id, value })),
        ...playlists.map((value) => ({ namespace: 'playlist', id: value.id, value })),
      ]);
    } catch (error) {
      await this.cleanArtwork([...art.values()]);
      throw error;
    }
    for (const item of files) this.tracks.set(item.track.id, item);
    for (const playlist of playlists) this.playlists.set(playlist.id, playlist);
    await this.cleanArtwork(oldArt);
  }

  private async writeArtwork(name: string, bytes: Uint8Array): Promise<void> {
    await mkdir(this.artDir, { recursive: true });
    const root = join(await realpath(dirname(this.artDir)), basename(this.artDir));
    if (await realpath(root) !== root) throw new HostError('UNKNOWN', '无法安全写入封面目录。');
    await writeFile(join(root, name), bytes, { flag: 'wx', mode: 0o600 });
  }

  private async cleanArtwork(refs: TrackSummary['artwork'][]): Promise<void> {
    const names = new Set(refs.flatMap(({ url }) => /^app:\/\/noramusic\/local-art\/((?:pl-)?[a-f0-9-]{36}\.(?:jpg|png|webp))$/.exec(url)?.[1] ?? []));
    if (!names.size) return;
    for (const { track } of this.tracks.values()) names.delete(track.artwork.url.split('/').pop() ?? '');
    for (const { artwork } of this.playlists.values()) names.delete(artwork.url.split('/').pop() ?? '');
    for (const { artwork } of this.covers.values()) names.delete(artwork.url.split('/').pop() ?? '');
    if (!names.size) return;
    const parent = await realpath(dirname(this.artDir)).catch(() => undefined);
    if (!parent) return;
    const root = join(parent, basename(this.artDir));
    if (await realpath(root).catch(() => undefined) !== root) return;
    await Promise.all([...names].map((name) => rm(join(root, name), { force: true }).catch(() => {})));
  }

  private withTracks(playlist: LibraryPlaylist, trackIds: string[]): LibraryPlaylist {
    return updatePlaylistTracks(playlist, trackIds, (id) => this.rawTrackById(id)?.artwork);
  }

  private presentPlaylist({ cloudArtworkUrl, cloudArtworkPlatform: _platform, useAutomaticArtwork, ...playlist }: LibraryPlaylist): PlaylistSummary {
    if (cloudArtworkUrl && !playlist.customArtwork && !useAutomaticArtwork) {
      return { ...playlist, artwork: cloudPlaylistArtwork(playlist.id, cloudArtworkUrl), artworkTrackId: undefined };
    }
    return this.presentAutomaticPlaylist(playlist);
  }

  private presentAutomaticPlaylist(playlist: PlaylistSummary): PlaylistSummary {
    if (playlist.systemFavorites || playlist.customArtwork || (!playlist.artworkTrackId && !isPlaceholderArtwork(playlist.artwork))) return playlist;
    const selected = this.withTracks(playlist, playlist.trackIds);
    const id = selected.artworkTrackId ?? playlist.trackIds.find((trackId) => this.remote.get(trackId)?.cloudArtworkUrl)
      ?? playlist.trackIds.find((trackId) => this.remote.has(trackId));
    const track = id && this.trackById(id);
    return track ? { ...selected, artwork: track.artwork, artworkTrackId: track.id } : selected;
  }

  private playlistName(value: string): string {
    if (typeof value !== 'string' || !value.trim() || Array.from(value).length > 120 || value.includes('\0')) {
      throw new HostError('UNKNOWN', '请输入 1–120 字的歌单名称。');
    }
    return value.trim();
  }

  private collectionsChanged(): void {
    this.changed();
    this.onCollectionsChanged?.();
  }

  private orderedPlaylists(): LibraryPlaylist[] {
    const seen = new Set<string>();
    const ordered: LibraryPlaylist[] = [];
    const missing: LibraryPlaylist[] = [];
    for (const id of this.playlistOrder.ids) {
      const playlist = this.playlists.get(id);
      if (playlist && !seen.has(id)) {
        seen.add(id);
        ordered.push(playlist);
      }
    }
    for (const playlist of this.playlists.values()) {
      if (!seen.has(playlist.id)) missing.push(playlist);
    }
    if (missing.length > 1) {
      missing.sort((a, b) => (b.createdAtMs ?? 0) - (a.createdAtMs ?? 0));
    }
    // Newly created/synced playlists without explicit order appear at the front
    return [...missing, ...ordered];
  }

  private mergePlaylistOrder(
    nextPlaylists: ReadonlyMap<string, LibraryPlaylist>,
    previousOrderIds: readonly string[],
    newlyAdded: readonly LibraryPlaylist[],
    incomingOrder?: PlaylistOrderRecord,
  ): PlaylistOrderRecord {
    const result: string[] = [];
    const seen = new Set<string>();
    const push = (id: string) => {
      if (nextPlaylists.has(id) && !seen.has(id)) {
        seen.add(id);
        result.push(id);
      }
    };
    const baseIds = incomingOrder && incomingOrder.updatedAtMs >= this.playlistOrder.updatedAtMs
      ? incomingOrder.ids
      : previousOrderIds;
    const baseSet = new Set(baseIds);
    // Any newly synced playlist not yet mentioned in baseIds goes to the front (newest first)
    const fresh = [...newlyAdded]
      .filter((item) => !baseSet.has(item.id))
      .sort((a, b) => (b.createdAtMs ?? 0) - (a.createdAtMs ?? 0));
    for (const item of fresh) push(item.id);
    for (const id of baseIds) push(id);
    for (const id of previousOrderIds) push(id);
    for (const id of nextPlaylists.keys()) push(id);
    return {
      ids: result,
      updatedAtMs: Math.max(this.playlistOrder.updatedAtMs, incomingOrder?.updatedAtMs ?? 0),
    };
  }

  private async storePlaylist(playlist: LibraryPlaylist): Promise<void> {
    await this.storage.write([{ namespace: 'playlist', id: playlist.id, value: playlist }]);
    this.playlists.set(playlist.id, playlist);
  }

  private nextFavoriteTimestamp(count = 1): number {
    let maxExisting = 0;
    for (const ts of this.favorites.values()) {
      if (ts > maxExisting) maxExisting = ts;
    }
    return Math.max(Date.now(), maxExisting + count);
  }

  private prependFavorites(entries: ReadonlyArray<{ id: string; favoritedAtMs: number }>): void {
    const next = new Map<string, number>();
    for (const { id, favoritedAtMs } of entries) {
      next.set(id, favoritedAtMs);
    }
    for (const [id, ts] of this.favorites) {
      if (!next.has(id)) next.set(id, ts);
    }
    this.favorites = next;
  }

  private applyCloudFavorites(changes: ReadonlyArray<{ id: string; present: boolean; favoritedAtMs?: number }>): void {
    const existingOrder = new Map<string, number>();
    let orderIndex = 0;
    for (const id of this.favorites.keys()) existingOrder.set(id, orderIndex++);
    const merged = new Map(this.favorites);
    const newlyAddedOrder = new Map<string, number>();
    let newIndex = 0;
    for (const { id, present, favoritedAtMs } of changes) {
      if (!present) {
        merged.delete(id);
        continue;
      }
      const nextTs = favoritedAtMs && favoritedAtMs > 0 ? favoritedAtMs : (merged.get(id) ?? 0);
      if (!existingOrder.has(id) && !newlyAddedOrder.has(id)) newlyAddedOrder.set(id, newIndex++);
      merged.set(id, nextTs);
    }
    const sorted = [...merged.entries()].sort(([idA, tsA], [idB, tsB]) => {
      if (tsA !== tsB) return tsB - tsA;
      const newA = newlyAddedOrder.get(idA);
      const newB = newlyAddedOrder.get(idB);
      if (newA !== undefined && newB !== undefined) return newA - newB;
      if (newA !== undefined) return -1;
      if (newB !== undefined) return 1;
      return (existingOrder.get(idA) ?? 0) - (existingOrder.get(idB) ?? 0);
    });
    this.favorites = new Map(sorted);
  }

  private favoritePlaylist(): PlaylistSummary {
    return {
      id: FAVORITES, name: '喜爱的歌曲', subtitle: `${this.favorites.size} 首歌曲`, description: '',
      curator: '本地', artwork: NO_ARTWORK, trackIds: [...this.favorites.keys()], trackCount: this.favorites.size, systemFavorites: true,
    };
  }

  private requireTrack(key: TrackKey): TrackSummary {
    const track = this.track(key);
    if (!track) throw new HostError('UNKNOWN', '曲目信息不可用。', true);
    return track;
  }

  private requirePlaylist(id: string): LibraryPlaylist {
    const found = this.playlists.get(id);
    if (!found?.custom) throw new HostError('UNKNOWN', '自建歌单不存在。');
    return found;
  }

  private serialize<T>(work: () => Promise<T>): Promise<T> {
    const pending = this.writes.then(work);
    this.writes = pending.catch(() => {});
    return pending;
  }

  private changed(): void { this.onChanged(this.snapshot()); }
}

const localArt = (name: string) => ({ kind: 'local', url: `app://noramusic/local-art/${name}` } as const);
