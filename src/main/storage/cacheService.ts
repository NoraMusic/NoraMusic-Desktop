import { createHash } from 'node:crypto';
import { lstat, mkdir, readdir, realpath, rename, rm } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { Quality, TrackSummary } from '../../shared';
import { GIB, QUALITY_ORDER } from '../../shared/storageSettings';
import type { DesktopStorage, StorageEntry } from '../library/storage';
import type { FileMedia, MediaCapture, RemoteMedia } from '../playback/mediaBroker';
import { AUDIO_CACHE_DIR } from '../library/localFiles';
import { HostError } from '../runtime/hostError';
import type { SettingsService } from '../settings/settingsService';
import { sniffAudio } from './fileTransfer';
import { AudioCapture } from './audioCapture';

const NAME = /^([a-f0-9]{64})\.(?:mp3|flac|m4a|aac|ogg|wav)$/;
const PART = /^\.nora-cache-[a-f0-9-]{36}\.part$/;
const NAMESPACE = 'audio-cache';
function cacheId(root: string, track: TrackSummary, quality: Quality): string {
  return createHash('sha256').update(JSON.stringify([root, track.id, quality])).digest('hex');
}
interface Entry {
  id: string; track: TrackSummary; quality: Quality; file: string; root: string; mime: string;
  bytes: number; lastAccess: number; mtimeMs?: number; pendingDelete?: boolean;
}

function intact(row: Entry, info: { size: number; mtimeMs: number }): boolean {
  return row.bytes > 0 && row.bytes === info.size && (row.mtimeMs === undefined || row.mtimeMs === info.mtimeMs);
}

export function leastRecentlyUsed<T extends { bytes: number; lastAccess: number }>(rows: T[], limit: number, protectedRow?: (row: T) => boolean): T[] {
  let used = rows.reduce((sum, row) => sum + row.bytes, 0);
  const evict: T[] = [];
  for (const row of [...rows].sort((a, b) => a.lastAccess - b.lastAccess)) {
    if (used <= limit) break;
    if (protectedRow?.(row)) continue;
    evict.push(row);
    used -= row.bytes;
  }
  return evict;
}

export class CacheService {
  private rows = new Map<string, Entry>();
  private jobs = new Map<AudioCapture, { sourceId: string; trackId: string; quality: Quality }>();
  private root = '';
  private serial: Promise<unknown> = Promise.resolve();
  private bytes = 0;
  private closed = false;
  private clearing = 0;
  private warning?: string;
  constructor(private readonly storage: DesktopStorage, private readonly settings: SettingsService,
    private readonly base: () => string, private readonly changed: () => void, private readonly inUse: (path: string) => boolean) {}

  get size(): number { return this.bytes; }
  get error(): string | undefined { return this.warning; }
  get inactiveSize(): number {
    let size = 0;
    for (const row of this.rows.values()) if (row.root !== this.root) size += row.bytes;
    return size;
  }
  get pendingSize(): number {
    let size = 0;
    for (const row of this.rows.values()) if (row.pendingDelete) size += row.bytes;
    return size;
  }
  trackIds(): string[] { return Array.from(this.rows.values(), row => row.track.id); }
  tracks(): TrackSummary[] {
    return [...new Map([...this.rows.values()].filter((row) => row.root === this.root && !row.pendingDelete).map(({ track }) => [track.id, { ...track, cached: true }])).values()];
  }

  report(error: unknown): void {
    const code = (error as NodeJS.ErrnoException)?.code;
    this.warning = code === 'ENOSPC' ? '磁盘空间不足，无法保存音乐缓存。'
      : !this.base() || ['EACCES', 'EPERM', 'ENOENT', 'EROFS'].includes(code ?? '') ? '缓存目录不可用，请检查路径和读写权限。'
      : '音乐缓存读写失败，请检查磁盘空间、目录权限或音频是否完整。';
    this.changed();
  }

  async restore(): Promise<void> {
    for (const row of await this.storage.read<Entry>(NAMESPACE)) {
      if (typeof row.root === 'string' && basename(row.root) === AUDIO_CACHE_DIR && row.track?.id &&
        NAME.exec(row.file)?.[1] === row.id && cacheId(row.root, row.track, row.quality) === row.id) this.rows.set(row.id, row);
    }
    await this.rescan(true);
    await this.trim();
    // A crash can leave a deferred removal in a directory the user switched away from.
    const pending = [...this.rows.values()].filter(row => row.pendingDelete && row.root !== this.root);
    if (pending.length) {
      await this.transaction(() => this.discard(pending));
      this.changed();
    }
  }

  async rescan(prune = false): Promise<void> {
    await this.transaction(async () => {
      const base = this.base();
      const root = join(base, AUDIO_CACHE_DIR);
      this.root = base ? root : '';
      if (!base || await realpath(base).catch(() => '') !== base) {
        this.bytes = 0;
        throw Object.assign(new Error('Missing cache directory'), { code: 'ENOENT' });
      }
      await mkdir(root, { recursive: true, mode: 0o700 });
      const used = new Map<string, number>();
      if (await realpath(root) !== root) throw new Error('Unsafe cache directory');
      for (const filename of await readdir(root)) {
        if (!NAME.test(filename) && !(prune && PART.test(filename))) continue;
        const path = join(root, filename);
        const info = await lstat(path).catch(error => { if (error.code !== 'ENOENT') throw error; });
        if (!info?.isFile()) continue;
        const id = NAME.exec(filename)?.[1];
        const entry = id && this.rows.get(id);
        if (!entry || entry.root !== root || entry.file !== filename) {
          if (prune) await rm(path, { force: true });
        } else if (!this.inUse(path) && (entry.pendingDelete || !intact(entry, info))) {
          await rm(path, { force: true });
        } else used.set(filename, info.size);
      }
      const stale: Entry[] = [];
      for (const row of this.rows.values()) {
        if (row.root !== root) continue;
        if (!used.has(row.file)) stale.push(row);
      }
      await this.storage.write(stale.map(({ id }) => ({ namespace: NAMESPACE, id })));
      for (const { id } of stale) this.rows.delete(id);
      this.bytes = [...used.values()].reduce((sum, size) => sum + size, 0);
      if (prune) this.warning = undefined;
    });
    this.changed();
  }

  async lookup(track: TrackSummary): Promise<{ media: FileMedia; quality: Quality } | undefined> {
    return this.transaction(async () => {
      const root = this.root;
      if (!root) return;
      for (const quality of [...QUALITY_ORDER].reverse()) {
        const row = this.rows.get(cacheId(root, track, quality));
        if (!row || row.pendingDelete) continue;
        const path = join(root, row.file);
        if (await realpath(root) !== root) throw new Error('Cache directory changed');
        const info = await lstat(path).catch(error => { if (error.code !== 'ENOENT') throw error; });
        if (info?.isFile() && intact(row, info)) {
          // Older indexes only recorded size. Establish a timestamp on their first verified use.
          if (row.mtimeMs === undefined) {
            const audio = await sniffAudio(path).catch(error => { if (!(error instanceof HostError)) throw error; });
            if (!audio || audio.mime !== row.mime) {
              await this.discard([row]);
              this.changed();
              continue;
            }
            row.mtimeMs = info.mtimeMs;
          }
          return { media: { kind: 'local' as const, path, root, mime: row.mime,
            acquired: () => {
              void this.transaction(async () => {
                if (this.rows.get(row.id) !== row || row.pendingDelete) return;
                row.lastAccess = Date.now();
                await this.storage.write([{ namespace: NAMESPACE, id: row.id, value: row }]);
              }).catch(error => this.report(error));
            },
            invalidate: () => this.transaction(async () => {
              if (this.rows.get(row.id) === row) await this.discard([row]);
              this.changed();
            }).catch(error => this.report(error)),
            released: () => {
              void this.transaction(async () => {
                const before = this.rows.size;
                if (this.rows.get(row.id) === row && row.pendingDelete && !this.inUse(path)) await this.discard([row]);
                if (this.bytes > this.settings.snapshot().cacheMaxGb * GIB) await this.trimLocked();
                if (this.rows.size !== before) this.changed();
              }).catch(error => this.report(error));
            },
          }, quality: row.quality };
        }
        await this.discard([row]);
        this.changed();
      }
    }).catch(error => { this.report(error); return undefined; });
  }

  capture(track: TrackSummary, { media, quality }: { media: RemoteMedia; quality: Quality }): MediaCapture | undefined {
    const settings = this.settings.snapshot();
    if (this.closed || this.clearing || !settings.autoCache || !this.root ||
        QUALITY_ORDER.indexOf(quality) > QUALITY_ORDER.indexOf(settings.cacheQualityCap)) return;
    const root = this.root;
    const id = cacheId(root, track, quality);
    if (this.rows.has(id)) return;
    const job: AudioCapture = new AudioCapture(root, (file, bytes) => this.transaction(async () => {
      const current = this.settings.snapshot();
      if (this.root !== root || this.closed || this.rows.has(id) || !current.autoCache ||
          QUALITY_ORDER.indexOf(quality) > QUALITY_ORDER.indexOf(current.cacheQualityCap)) return;
      if (await realpath(root) !== root) throw new Error('Cache directory changed');
      const { extension, mime } = await sniffAudio(file);
      const info = await lstat(file);
      if (!info.isFile() || info.size !== bytes) throw new Error('Incomplete cache file');
      const name = `${id}${extension}`;
      const finalPath = join(root, name);
      await rename(file, finalPath);
      const entry = { id, file: name, root, bytes, mime, track, quality, mtimeMs: info.mtimeMs, lastAccess: Date.now() };
      try { await this.storage.write([{ namespace: NAMESPACE, id, value: entry }]); }
      catch (error) { await rm(finalPath, { force: true }); throw error; }
      this.rows.set(id, entry);
      this.bytes += bytes;
      this.warning = undefined;
      await this.trimLocked();
      this.changed();
    }), error => this.report(error), () => this.jobs.delete(job));
    this.jobs.set(job, { trackId: track.id, sourceId: media.sourceId, quality });
    return job;
  }

  revokeSource(sourceId: string): void {
    for (const [job, meta] of this.jobs) if (meta.sourceId === sourceId) void job.cancel();
  }

  settingsChanged(): void {
    const settings = this.settings.snapshot();
    for (const [job, meta] of this.jobs) {
      if (!settings.autoCache || QUALITY_ORDER.indexOf(meta.quality) > QUALITY_ORDER.indexOf(settings.cacheQualityCap)) void job.cancel();
    }
  }

  async clear(target?: string | ReadonlySet<string>, inactive = false): Promise<void> {
    const matches = (trackId: string) => typeof target === 'string' ? trackId === target : !target || target.has(trackId);
    if (inactive) {
      try {
        await this.transaction(() => this.discard([...this.rows.values()].filter(row => row.root !== this.root && matches(row.track.id))));
      } finally { this.changed(); }
      return;
    }
    this.clearing++;
    try {
      await this.abortJobs(matches);
      await this.transaction(() => this.discard([...this.rows.values()].filter(row => row.root === this.root && matches(row.track.id))));
    } finally {
      try { await this.rescan(target === undefined); }
      finally { this.clearing--; }
    }
  }

  async directoryChanged(): Promise<void> {
    this.clearing++;
    try { await this.abortJobs(); await this.rescan(true); await this.trim(); }
    finally { this.clearing--; }
  }
  async trim(): Promise<void> { await this.transaction(() => this.trimLocked()); this.changed(); }
  async close(): Promise<void> { this.closed = true; await this.abortJobs(); await this.serial; }

  private async abortJobs(matches?: (trackId: string) => boolean): Promise<void> {
    await Promise.all([...this.jobs].filter(([, meta]) => !matches || matches(meta.trackId)).map(([job]) => job.cancel()));
  }

  private async trimLocked(): Promise<void> {
    const limit = this.settings.snapshot().cacheMaxGb * GIB;
    if (this.bytes <= limit) return;
    const rows = [...this.rows.values()].filter((row) => row.root === this.root);
    await this.discard(leastRecentlyUsed(rows, limit, item => this.inUse(join(item.root, item.file))));
  }

  private async discard(rows: Entry[]): Promise<void> {
    if (!rows.length) return;
    const updates: StorageEntry[] = [];
    try {
      for (const row of rows) {
        const path = join(row.root, row.file);
        if (this.inUse(path)) {
          row.pendingDelete = true;
          updates.push({ namespace: NAMESPACE, id: row.id, value: row });
          continue;
        }
        const root = await realpath(row.root).catch(error => {
          if (row.root !== this.root) throw new HostError('UNKNOWN', '旧缓存目录无法访问，请检查存储设备后重试。', true);
          if (error.code !== 'ENOENT') throw error;
        });
        if (root && root !== row.root) throw new Error('Cache directory changed');
        if (root) await rm(path, { force: true });
        updates.push({ namespace: NAMESPACE, id: row.id });
        this.rows.delete(row.id);
        if (row.root === this.root) this.bytes = Math.max(0, this.bytes - row.bytes);
      }
    } finally {
      // Persist successful removals even if the next file is locked by another process.
      await this.storage.write(updates);
    }
  }

  private transaction<T>(work: () => Promise<T>): Promise<T> {
    const result = this.serial.then(work);
    this.serial = result.catch(() => {});
    return result;
  }
}
