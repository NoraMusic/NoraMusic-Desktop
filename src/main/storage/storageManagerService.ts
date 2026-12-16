import type { Quality, StorageSnapshot, TrackKey, TrackSummary } from '../../shared';
import { trackKeyToId } from '../../shared';
import { QUALITY_ORDER } from '../../shared/storageSettings';
import type { RemoteArtwork } from '../catalog/remoteArtwork';
import { inAudioCache } from '../library/localFiles';
import { HostError } from '../runtime/hostError';
import type { SettingsService } from '../settings/settingsService';
import type { CacheService } from './cacheService';
import type { DownloadService } from './downloadService';
import { validateDirectory } from './fileTransfer';

export class StorageManagerService {
  private directory: { cache: string; download: string } = { cache: '', download: '' };
  private pending: Promise<unknown> = Promise.resolve();
  private artworkTimer?: ReturnType<typeof setTimeout>;
  private closed = false;
  constructor(private readonly settings: SettingsService, private readonly defaults: { cache: string; download: string },
    readonly cache: CacheService, readonly downloads: DownloadService, private readonly changed: (state: StorageSnapshot) => void,
    private readonly settingsChanged: () => void, private readonly artwork?: RemoteArtwork) {}

  path(kind: 'cache' | 'download'): string { return this.directory[kind]; }

  async restore(): Promise<void> {
    await this.loadDirectories();
    await this.cache.restore().catch(error => this.cache.report(error));
    await this.downloads.restore();
  }

  async lookup(track: TrackSummary) {
    const [download, cached] = await Promise.all([this.downloads.lookup(track), this.cache.lookup(track)]);
    return download && (!cached || QUALITY_ORDER.indexOf(download.quality) >= QUALITY_ORDER.indexOf(cached.quality))
      ? download : cached;
  }

  artworkChanged(): void {
    if (this.closed || this.artworkTimer) return;
    this.artworkTimer = setTimeout(() => {
      this.artworkTimer = undefined;
      this.publish();
    }, 1000);
  }

  async refreshDirectories(): Promise<void> {
    await this.exclusive(async () => {
      const before = this.directory.cache;
      await this.loadDirectories();
      if (before !== this.directory.cache) await this.cache.directoryChanged();
      this.publish();
    });
  }

  private async loadDirectories(): Promise<void> {
    const settings = this.settings.snapshot();
    for (const kind of ['cache', 'download'] as const) {
      const saved = kind === 'cache' ? settings.cacheDir : settings.downloadDir;
      this.directory[kind] = await validateDirectory(saved || this.defaults[kind], !saved).catch(() => '');
    }
  }

  snapshot(): StorageSnapshot {
    return {
      cacheBytes: this.cache.size, cached: this.cache.tracks(), downloads: this.downloads.list(),
      inactiveCacheBytes: this.cache.inactiveSize, pendingCacheBytes: this.cache.pendingSize,
      artworkCacheBytes: this.artwork?.cacheBytes ?? 0, cacheError: this.cache.error ?? this.artwork?.cacheError,
      cacheDir: this.directory.cache || this.settings.snapshot().cacheDir || this.defaults.cache,
      downloadDir: this.directory.download || this.settings.snapshot().downloadDir || this.defaults.download,
    };
  }

  async refresh(): Promise<StorageSnapshot> {
    return this.exclusive(async () => {
      await Promise.all([this.cache.rescan().catch(error => this.cache.report(error)), this.artwork?.initializeCache()]);
      return this.snapshot();
    });
  }

  setDirectory(kind: 'cache' | 'download', value: string): Promise<StorageSnapshot> {
    return this.exclusive(async () => {
      const root = await validateDirectory(value || this.defaults[kind], !value);
      if (inAudioCache(root)) throw new HostError('UNKNOWN', '请选择音乐缓存专用子目录以外的位置。');
      const previous = this.directory[kind];
      this.directory[kind] = root;
      try {
        if (kind === 'cache') await this.cache.directoryChanged();
        await this.settings.patch(kind === 'cache' ? { cacheDir: value ? root : '' } : { downloadDir: value ? root : '' });
      } catch {
        this.directory[kind] = previous;
        if (kind === 'cache') await this.cache.directoryChanged().catch(error => this.cache.report(error));
        throw new HostError('UNKNOWN', '无法保存目录设置，请检查访问权限。');
      }
      this.settingsChanged();
      return this.publish();
    });
  }

  private exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const work = this.pending.then(operation);
    this.pending = work.catch(() => {});
    return work;
  }

  clearOther(scope: 'artwork' | 'inactive'): Promise<StorageSnapshot> {
    return this.exclusive(async () => {
      if (scope === 'artwork') await this.artwork?.clearCache();
      else await this.cache.clear(undefined, true);
      return this.publish();
    });
  }
  clear(key?: TrackKey): Promise<StorageSnapshot> {
    return this.exclusive(async () => {
      await this.cache.clear(key ? trackKeyToId(key) : undefined);
      return this.snapshot();
    });
  }
  clearTracks(keys: TrackKey[]): Promise<StorageSnapshot> {
    return this.exclusive(async () => {
      await this.cache.clear(new Set(keys.map(trackKeyToId)));
      return this.snapshot();
    });
  }
  deleteDownloads(keys: TrackKey[]): Promise<{ deleted: number }> {
    return this.downloads.deleteTracks(new Set(keys.map(trackKeyToId)));
  }
  start(tracks: TrackSummary[], quality: Quality) { return this.downloads.add(tracks, quality); }
  async manage(id: string, action: 'cancel' | 'retry' | 'delete'): Promise<StorageSnapshot> {
    await this.downloads.manage(id, action);
    return this.snapshot();
  }
  async close(): Promise<void> {
    this.closed = true;
    clearTimeout(this.artworkTimer);
    await this.pending;
    await Promise.all([this.downloads.close(), this.cache.close()]);
  }
  publish(): StorageSnapshot { const state = this.snapshot(); this.changed(state); return state; }
}
