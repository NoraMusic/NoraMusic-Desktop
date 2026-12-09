import type { Quality, StorageSnapshot, TrackKey, TrackSummary } from '../../shared';
import { trackKeyToId } from '../../shared';
import { HostError } from '../runtime/hostError';
import type { SettingsService } from '../settings/settingsService';
import type { CacheService } from './cacheService';
import type { DownloadService } from './downloadService';
import { validateDirectory } from './fileTransfer';

export class StorageManagerService {
  private directory: { cache: string; download: string } = { cache: '', download: '' };
  private pending: Promise<unknown> = Promise.resolve();
  constructor(private readonly settings: SettingsService, private readonly defaults: { cache: string; download: string },
    readonly cache: CacheService, readonly downloads: DownloadService, private readonly changed: (state: StorageSnapshot) => void,
    private readonly settingsChanged: () => void) {}

  path(kind: 'cache' | 'download'): string { return this.directory[kind]; }

  async restore(): Promise<void> {
    await this.loadDirectories();
    await this.cache.restore().catch(() => {});
    await this.downloads.restore();
  }

  async refreshDirectories(): Promise<void> {
    const before = this.directory.cache;
    await this.loadDirectories();
    if (before !== this.directory.cache) await this.cache.directoryChanged();
    this.publish();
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
      cacheDir: this.directory.cache || this.settings.snapshot().cacheDir || this.defaults.cache,
      downloadDir: this.directory.download || this.settings.snapshot().downloadDir || this.defaults.download,
    };
  }

  async refresh(): Promise<StorageSnapshot> {
    await this.cache.rescan().catch(() => {});
    return this.snapshot();
  }

  setDirectory(kind: 'cache' | 'download', value: string): Promise<StorageSnapshot> {
    const work = this.pending.then(async () => {
      const root = await validateDirectory(value || this.defaults[kind], !value);
      const previous = this.directory[kind];
      this.directory[kind] = root;
      try {
        if (kind === 'cache') await this.cache.directoryChanged();
        await this.settings.patch(kind === 'cache' ? { cacheDir: value ? root : '' } : { downloadDir: value ? root : '' });
      } catch {
        this.directory[kind] = previous;
        if (kind === 'cache') await this.cache.directoryChanged().catch(() => {});
        throw new HostError('UNKNOWN', '无法保存目录设置，请检查访问权限。');
      }
      this.settingsChanged();
      return this.publish();
    });
    this.pending = work.catch(() => {});
    return work;
  }

  async clear(key?: TrackKey): Promise<StorageSnapshot> { await this.cache.clear(key ? trackKeyToId(key) : undefined); return this.publish(); }
  async clearTracks(keys: TrackKey[]): Promise<StorageSnapshot> {
    await this.cache.clear(new Set(keys.map(trackKeyToId)));
    return this.snapshot();
  }
  deleteDownloads(keys: TrackKey[]): Promise<{ deleted: number }> {
    return this.downloads.deleteTracks(new Set(keys.map(trackKeyToId)));
  }
  start(tracks: TrackSummary[], quality: Quality) { return this.downloads.add(tracks, quality); }
  async manage(id: string, action: 'cancel' | 'retry' | 'delete'): Promise<StorageSnapshot> {
    await this.downloads.manage(id, action);
    return this.snapshot();
  }
  async close(): Promise<void> { await Promise.all([this.downloads.close(), this.cache.close()]); }
  publish(): StorageSnapshot { const state = this.snapshot(); this.changed(state); return state; }
}
