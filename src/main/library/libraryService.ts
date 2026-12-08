import { randomUUID } from 'node:crypto';
import { lstat, mkdir, realpath, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative } from 'node:path';
import { trackKeyToId } from '../../shared';
import type {
  LibraryRootDTO, LibrarySnapshot, LocalScanProgress, LyricTimeline, PlayHistoryEntry,
  PlaylistDetail, PlaylistSummary, TrackKey, TrackSummary,
} from '../../shared';
import { HostError } from '../runtime/hostError';
import type { DesktopStorage, StorageEntry } from './storage';
import { localMime, pathKey, readLocalMetadata, verifyLocalPath, walkAudio } from './localFiles';
import { parseLrc } from './lyrics';

export const NO_ARTWORK = { kind: 'asset', url: 'app://noramusic/placeholder.svg' } as const;
const FAVORITES = 'pl_fav';
const SCAN_LIMIT = 20_000;

interface LocalTrack {
  track: TrackSummary;
  path: string;
  rootId: string;
  lyrics?: { text: string; source: 'lrc' | 'embedded' };
}
interface Root { dto: LibraryRootDTO; path: string }
interface HistoryRecord { playId: string; trackId: string; playedAtMs: number }
export interface RemoteTrack {
  track: TrackSummary;
  lyricText?: string;
  lyricHints?: Record<string, Record<string, string>>;
  sourceBinding?: Record<string, unknown>;
  sourceBindingProviderId?: string;
}

export class LibraryService {
  private tracks = new Map<string, LocalTrack>();
  private remote = new Map<string, RemoteTrack>();
  private roots = new Map<string, Root>();
  private favorites = new Set<string>();
  private playlists = new Map<string, PlaylistSummary>();
  private history = new Map<string, HistoryRecord>();
  private scan: LocalScanProgress | null = null;
  private scanController?: AbortController;
  private writes: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly storage: DesktopStorage,
    private readonly artDir: string,
    private readonly onChanged: (snapshot: LibrarySnapshot) => void,
  ) {}

  async restore(): Promise<void> {
    const [roots, files, remote, favorite, playlists, history] = await Promise.all([
      this.storage.read<Root>('root'), this.storage.read<LocalTrack>('file'),
      this.storage.read<RemoteTrack>('remote'), this.storage.read<string>('favorite'),
      this.storage.read<PlaylistSummary>('playlist'), this.storage.read<HistoryRecord>('history'),
    ]);
    this.roots = new Map(roots.map((root) => [root.dto.rootId, root]));
    this.tracks = new Map(files.map((file) => [file.track.id, file]));
    this.remote = new Map(remote.map((row) => [row.track.id, row]));
    this.favorites = new Set(favorite);
    this.playlists = new Map(playlists.map((item) => [item.id, item]));
    this.history = new Map(history.map((record) => [record.playId, record]));
    this.changed();
  }

  snapshot(): LibrarySnapshot {
    const counts = new Map<string, number>();
    for (const { rootId } of this.tracks.values()) counts.set(rootId, (counts.get(rootId) ?? 0) + 1);
    const recentHistory: PlayHistoryEntry[] = [];
    const history = [...this.history.values()].sort((a, b) => b.playedAtMs - a.playedAtMs);
    const seen = new Set<string>();
    for (const record of history) {
      const track = this.trackById(record.trackId);
      if (!track || seen.has(track.id)) continue;
      seen.add(track.id);
      recentHistory.push({
        playId: record.playId, track, playedAtMs: record.playedAtMs,
        playedAtLabel: new Date(record.playedAtMs).toLocaleString('zh-CN'),
      });
      if (recentHistory.length >= 50) break;
    }
    return {
      favoriteTrackIds: [...this.favorites],
      playlists: [this.favoritePlaylist(), ...this.playlists.values()],
      recentHistory,
      local: {
        roots: [...this.roots.values()].map(({ dto }) => ({ ...dto, trackCount: counts.get(dto.rootId) ?? 0 })),
        tracks: [...this.tracks.values()].map(({ track }) => track),
        scanJob: this.scan && { ...this.scan },
      },
    };
  }

  track(key: TrackKey): TrackSummary | undefined {
    return this.trackById(trackKeyToId(key));
  }

  trackById(id: string): TrackSummary | undefined {
    return this.tracks.get(id)?.track ?? this.remote.get(id)?.track;
  }

  remoteTrack(key: TrackKey): RemoteTrack | undefined {
    return this.remote.get(trackKeyToId(key));
  }

  findRemoteTrack(platforms: string[], requiresLxBinding = true): TrackSummary | undefined {
    for (const { track, sourceBinding } of this.remote.values()) {
      if (track.key.kind === 'remote' && platforms.includes(track.key.platform) && (!requiresLxBinding || sourceBinding)) return track;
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
        return {
          track: { ...item.track, qualities, providerIds: [...new Set([...providers, ...previousProviders])] },
          lyricText: item.lyricText ?? previous.lyricText,
          lyricHints: item.lyricHints ? { ...previous.lyricHints, ...item.lyricHints } : previous.lyricHints,
          sourceBinding: item.sourceBinding ?? previous.sourceBinding,
          sourceBindingProviderId: item.sourceBinding
            ? item.sourceBindingProviderId ?? item.track.providerId
            : previous.sourceBindingProviderId ?? previous.track.providerId,
        };
      });
      await this.storage.write(next.map((item) => ({ namespace: 'remote', id: item.track.id, value: item })));
      for (const item of next) this.remote.set(item.track.id, item);
    });
  }

  async mediaFor(key: TrackKey): Promise<{ root: string; path: string; mime: string }> {
    const id = trackKeyToId(key);
    const local = this.tracks.get(id);
    const root = local && this.roots.get(local.rootId);
    const mime = local && localMime(local.path);
    if (local && local.rootId && root && mime) {
      try {
        const path = await verifyLocalPath(root.path, local.path);
        return { root: root.path, path, mime };
      } catch {
        if (!local.track.localFileMissing) {
          const missing = { ...local, track: { ...local.track, localFileMissing: true } };
          await this.saveFile(missing);
          this.changed();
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

  async importFolder(folder: string): Promise<LibrarySnapshot> {
    if (this.scanController) throw new HostError('UNKNOWN', '正在导入另一个目录。', true);
    const controller = new AbortController();
    this.scanController = controller;
    try {
      const path = await realpath(folder);
      if (!(await stat(path)).isDirectory()) throw new HostError('UNKNOWN', '请选择音乐目录。');
      const root = await this.addRoot(path);
      const existing = new Map([...this.tracks.values()].map((item) => [pathKey(item.path), item]));
      const batch: LocalTrack[] = [];
      let scanned = 0;
      this.scan = { active: true, rootName: root.dto.displayName, scanned, total: 0 };
      this.changed();
      try {
        for await (const file of walkAudio(path, controller.signal)) {
          if (++scanned > SCAN_LIMIT) break;
          const safe = await verifyLocalPath(path, file).catch(() => undefined);
          if (safe) {
            const previous = existing.get(pathKey(safe));
            if (!previous || previous.track.localFileMissing) {
              const next = await this.buildFile(root, safe, previous?.track.key);
              batch.push(next);
              existing.set(pathKey(safe), next);
            }
          }
          if (scanned % 25 === 0) await this.flushScan(batch, root, scanned);
        }
      } catch (error) {
        if (!controller.signal.aborted) throw error;
      }
      await this.flushScan(batch, root, Math.min(scanned, SCAN_LIMIT));
    } finally {
      this.scanController = undefined;
      this.scan = null;
      this.changed();
    }
    return this.snapshot();
  }

  cancelScan(): void { this.scanController?.abort(); }

  async relocate(fileId: string, chosenPath: string): Promise<LibrarySnapshot> {
    const key: TrackKey = { kind: 'local', fileId };
    if (!this.tracks.has(trackKeyToId(key))) throw new HostError('LOCAL_FILE_MISSING', '曲目不存在。');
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
    await this.saveFile(item);
    this.changed();
    return this.snapshot();
  }

  async favorite(key: TrackKey, favorite: boolean, onlyCurrent?: () => boolean): Promise<LibrarySnapshot> {
    return await this.serialize(async () => {
      if (onlyCurrent && !onlyCurrent()) throw new HostError('STALE_REVISION', '当前曲目已切换。', true);
      const id = this.requireTrack(key).id;
      await this.storage.write([{ namespace: 'favorite', id, value: favorite ? id : undefined }]);
      if (favorite) this.favorites.add(id);
      else this.favorites.delete(id);
      this.changed();
      return this.snapshot();
    });
  }

  async createPlaylist(name: string): Promise<PlaylistSummary> {
    return await this.serialize(async () => {
      const playlist: PlaylistSummary = {
        id: randomUUID(), name, subtitle: '0 首歌曲', description: '', curator: '本地',
        trackIds: [], trackCount: 0, artwork: NO_ARTWORK, custom: true,
      };
      await this.storePlaylist(playlist);
      this.changed();
      return playlist;
    });
  }

  async deletePlaylist(id: string): Promise<LibrarySnapshot> {
    return await this.serialize(async () => {
      this.requirePlaylist(id);
      await this.storage.write([{ namespace: 'playlist', id }]);
      this.playlists.delete(id);
      this.changed();
      return this.snapshot();
    });
  }

  playlist(id: string): PlaylistDetail | undefined {
    const playlist = id === FAVORITES ? this.favoritePlaylist() : this.playlists.get(id);
    if (!playlist) return;
    return {
      playlist,
      tracks: playlist.trackIds.flatMap((trackId) => {
        const track = this.trackById(trackId);
        return track ? [track] : [];
      }),
    };
  }

  async editPlaylist(id: string, key: TrackKey, add: boolean): Promise<PlaylistSummary> {
    if (id === FAVORITES) {
      await this.favorite(key, add);
      return this.favoritePlaylist();
    }
    return await this.serialize(async () => {
      const playlist = this.requirePlaylist(id);
      const trackId = this.requireTrack(key).id;
      const trackIds = add ? [...new Set([...playlist.trackIds, trackId])] : playlist.trackIds.filter((value) => value !== trackId);
      const next = { ...playlist, trackIds, trackCount: trackIds.length, subtitle: `${trackIds.length} 首歌曲` };
      await this.storePlaylist(next);
      this.changed();
      return next;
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
      this.changed();
    });
  }

  private async addRoot(path: string): Promise<Root> {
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

  private async buildFile(root: Root, path: string, previous?: TrackKey): Promise<LocalTrack> {
    const info = await readLocalMetadata(root.path, path);
    const key: TrackKey = previous?.kind === 'local' ? previous : { kind: 'local', fileId: randomUUID() };
    let artwork: TrackSummary['artwork'] = NO_ARTWORK;
    if (info.picture) {
      const ext = info.picture.type === 'image/png' ? 'png' : info.picture.type === 'image/webp' ? 'webp' : 'jpg';
      const name = `${key.fileId}.${ext}`;
      await mkdir(this.artDir, { recursive: true });
      await writeFile(join(this.artDir, name), info.picture.data);
      artwork = { kind: 'local', url: `app://noramusic/local-art/${name}` };
    }
    return {
      path, rootId: root.dto.rootId, lyrics: info.lyrics,
      track: {
        key, id: trackKeyToId(key), title: info.title, artists: info.artists,
        artistText: info.artists.join('、'), album: info.album, durationMs: info.durationMs,
        artwork, localRootId: root.dto.rootId, localDisplayPath: relative(root.path, path),
        seekableHint: true,
      },
    };
  }

  private async flushScan(batch: LocalTrack[], root: Root, scanned: number): Promise<void> {
    await this.serialize(async () => {
      await this.storage.write(batch.map((value) => ({ namespace: 'file', id: value.track.id, value })));
      for (const item of batch.splice(0)) this.tracks.set(item.track.id, item);
    });
    this.scan = { active: true, rootName: root.dto.displayName, scanned, total: scanned };
    this.changed();
  }

  private async saveFile(item: LocalTrack): Promise<void> {
    await this.serialize(async () => {
      await this.storage.write([{ namespace: 'file', id: item.track.id, value: item }]);
      this.tracks.set(item.track.id, item);
    });
  }

  private async storePlaylist(playlist: PlaylistSummary): Promise<void> {
    await this.storage.write([{ namespace: 'playlist', id: playlist.id, value: playlist }]);
    this.playlists.set(playlist.id, playlist);
  }

  private favoritePlaylist(): PlaylistSummary {
    return {
      id: FAVORITES, name: '喜爱的歌曲', subtitle: `${this.favorites.size} 首歌曲`, description: '',
      curator: '本地', artwork: NO_ARTWORK, trackIds: [...this.favorites], trackCount: this.favorites.size, systemFavorites: true,
    };
  }

  private requireTrack(key: TrackKey): TrackSummary {
    const track = this.track(key);
    if (!track) throw new HostError('UNKNOWN', '曲目信息不可用。', true);
    return track;
  }

  private requirePlaylist(id: string): PlaylistSummary {
    const found = this.playlists.get(id);
    if (!found) throw new HostError('UNKNOWN', '自建歌单不存在。');
    return found;
  }

  private serialize<T>(work: () => Promise<T>): Promise<T> {
    const pending = this.writes.then(work);
    this.writes = pending.catch(() => {});
    return pending;
  }

  private changed(): void { this.onChanged(this.snapshot()); }
}
