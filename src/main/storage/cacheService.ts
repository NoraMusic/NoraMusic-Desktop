import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readdir, realpath, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Quality, TrackSummary } from '../../shared';
import { GIB, QUALITY_ORDER } from '../../shared/storageSettings';
import type { DesktopStorage } from '../library/storage';
import type { FileMedia, RemoteMedia } from '../playback/mediaBroker';
import type { ResolveRemote } from '../playback/playbackCoordinator';
import type { SettingsService } from '../settings/settingsService';
import { MAX_TRANSFER_BYTES, sniffAudio, transfer } from './fileTransfer';

const NAME = /^([a-f0-9]{64})\.(?:mp3|flac|m4a|aac|ogg|wav)$/;
const PART = /^\.nora-cache-[a-f0-9-]{36}\.part$/;
const NAMESPACE = 'audio-cache';
const DIR = '.noramusic-audio-cache';
interface Entry {
  id: string; track: TrackSummary; quality: Quality; file: string; root: string; mime: string;
  bytes: number; lastAccess: number;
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
  private jobs = new Map<string, { controller: AbortController; work: Promise<void>; sourceId?: string; trackId: string }>();
  private root = '';
  private serial: Promise<unknown> = Promise.resolve();
  private bytes = 0;
  private closed = false;
  private clearing = 0;

  constructor(private readonly storage: DesktopStorage, private readonly settings: SettingsService, private readonly resolve: ResolveRemote,
    private readonly base: () => string, private readonly changed: () => void, private readonly isCurrent: (id: string) => boolean) {}

  get size(): number { return this.bytes; }
  tracks(): TrackSummary[] {
    return [...new Map([...this.rows.values()].filter((row) => row.root === this.root).map(({ track }) => [track.id, { ...track, cached: true }])).values()];
  }

  async restore(): Promise<void> {
    for (const row of await this.storage.read<Entry>(NAMESPACE)) {
      if (NAME.exec(row.file)?.[1] === row.id) this.rows.set(row.id, row);
    }
    await this.rescan(true);
    await this.trim();
  }

  async rescan(prune = false): Promise<void> {
    await this.transaction(async () => {
      const base = this.base();
      const root = join(base, DIR);
      this.root = base ? root : '';
      if (!base) { this.bytes = 0; return; }
      if (await realpath(base).catch(() => '') !== base) {
        this.bytes = 0;
        return;
      }
      await mkdir(root, { recursive: true, mode: 0o700 });
      const used = new Map<string, number>();
      if (await realpath(root) !== root) throw new Error('Unsafe cache directory');
      for (const filename of await readdir(root)) {
        if (!NAME.test(filename) && !(prune && PART.test(filename))) continue;
        const path = join(root, filename);
        const info = await lstat(path).catch(() => undefined);
        if (!info?.isFile()) continue;
        const id = NAME.exec(filename)?.[1];
        const entry = id && this.rows.get(id);
        if (prune && (!entry || entry.root !== root || entry.file !== filename)) await rm(path, { force: true });
        else used.set(filename, info.size);
      }
      const stale: Entry[] = [];
      for (const row of this.rows.values()) {
        if (row.root !== root) continue;
        const size = used.get(row.file);
        if (size === undefined) stale.push(row);
        else row.bytes = size;
      }
      await this.storage.write(stale.map(({ id }) => ({ namespace: NAMESPACE, id })));
      for (const { id } of stale) this.rows.delete(id);
      this.bytes = [...used.values()].reduce((sum, size) => sum + size, 0);
    });
    this.changed();
  }

  async lookup(track: TrackSummary, ceiling: Quality): Promise<{ media: FileMedia; quality: Quality } | undefined> {
    return this.transaction(async () => {
      const root = this.root;
      const rows = [...this.rows.values()].filter((row) => row.root === root && row.track.id === track.id
        && QUALITY_ORDER.indexOf(row.quality) <= QUALITY_ORDER.indexOf(ceiling)).sort((a, b) => QUALITY_ORDER.indexOf(b.quality) - QUALITY_ORDER.indexOf(a.quality));
      for (const row of rows) {
        const path = join(root, row.file);
        if (await realpath(root).catch(() => '') === root && (await lstat(path).catch(() => undefined))?.isFile()) {
          row.lastAccess = Date.now();
          await this.storage.write([{ namespace: NAMESPACE, id: row.id, value: row }]);
          return { media: { kind: 'local', path, root, mime: row.mime }, quality: row.quality };
        }
        await this.remove(row, false);
      }
    });
  }

  capture(track: TrackSummary, played: { media: RemoteMedia; quality: Quality }, preferred: Quality): void {
    const settings = this.settings.snapshot();
    if (this.closed || this.clearing || !settings.autoCache || !this.root || this.jobs.size >= 2) return;
    const quality = QUALITY_ORDER.indexOf(settings.cacheQualityCap) < QUALITY_ORDER.indexOf(preferred) ? settings.cacheQualityCap : preferred;
    const root = this.root;
    const jobId = `${root}:${track.id}`;
    if (this.jobs.has(jobId) || [...this.rows.values()].some((row) => row.root === root && row.track.id === track.id && row.quality === quality)) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(5 * 60_000)]);
    const job = { controller, trackId: track.id, sourceId: played.media.sourceId, work: Promise.resolve() };
    const file = join(root, `.nora-cache-${randomUUID()}.part`);
    let knownDir = false;
    job.work = (async () => {
      if (await realpath(root).catch(() => '') !== root) return;
      knownDir = true;
      const result = QUALITY_ORDER.indexOf(played.quality) <= QUALITY_ORDER.indexOf(quality)
        ? played : await this.resolve(track, quality, signal);
      job.sourceId = result.media.sourceId;
      if (QUALITY_ORDER.indexOf(result.quality) > QUALITY_ORDER.indexOf(quality)) return;
      const id = createHash('sha256').update(JSON.stringify([root, track.id, result.quality])).digest('hex');
      if (this.rows.has(id) || this.root !== root) return;
      const { bytes } = await transfer(result.media, file, signal, Math.min(MAX_TRANSFER_BYTES, settings.cacheMaxGb * GIB));
      const { extension, mime } = await sniffAudio(file);
      await this.transaction(async () => {
        signal.throwIfAborted();
        if (this.root !== root || await realpath(root).catch(() => '') !== root || !this.settings.snapshot().autoCache) return;
        const name = `${id}${extension}`;
        const finalPath = join(root, name);
        await rename(file, finalPath);
        const entry = { id, file: name, root, bytes, mime, track, quality: result.quality, lastAccess: Date.now() };
        try { await this.storage.write([{ namespace: NAMESPACE, id, value: entry }]); }
        catch (error) { await rm(finalPath, { force: true }); throw error; }
        this.rows.set(id, entry);
        this.bytes += bytes;
        await this.trimLocked();
        this.changed();
      });
    })().catch(() => {}).finally(async () => {
      if (knownDir && await realpath(root).catch(() => '') === root) await rm(file, { force: true }).catch(() => {});
      this.jobs.delete(jobId);
    });
    this.jobs.set(jobId, job);
  }

  revokeSource(sourceId: string): void {
    for (const job of this.jobs.values()) if (job.sourceId === sourceId) job.controller.abort();
  }

  async clear(target?: string | ReadonlySet<string>): Promise<void> {
    const matches = (trackId: string) => typeof target === 'string' ? trackId === target : !target || target.has(trackId);
    this.clearing++;
    try {
      await this.abortJobs(matches);
      await this.transaction(async () => {
        const removed: Entry[] = [];
        try {
          for (const row of this.rows.values()) {
            if (!matches(row.track.id)) continue;
            if (await realpath(row.root).catch(() => '') === row.root) await rm(join(row.root, row.file), { force: true });
            removed.push(row);
          }
        } finally {
          await this.storage.write(removed.map(({ id }) => ({ namespace: NAMESPACE, id })));
          for (const { id } of removed) this.rows.delete(id);
        }
      });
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
  async close(): Promise<void> { this.closed = true; await this.abortJobs(); }

  private async abortJobs(matches?: (trackId: string) => boolean): Promise<void> {
    const jobs = [...this.jobs.values()].filter((job) => !matches || matches(job.trackId));
    jobs.forEach((job) => job.controller.abort());
    await Promise.all(jobs.map(({ work }) => work));
  }

  private async trimLocked(): Promise<void> {
    const rows = [...this.rows.values()].filter((row) => row.root === this.root);
    for (const row of leastRecentlyUsed(rows, this.settings.snapshot().cacheMaxGb * GIB, (item) => this.isCurrent(item.track.id))) await this.remove(row, true);
  }

  private async remove(row: Entry, file: boolean): Promise<void> {
    if (file && await realpath(row.root).catch(() => '') === row.root) await rm(join(row.root, row.file), { force: true });
    await this.storage.write([{ namespace: NAMESPACE, id: row.id }]);
    this.rows.delete(row.id);
    if (row.root === this.root) this.bytes = Math.max(0, this.bytes - row.bytes);
  }

  private transaction<T>(work: () => Promise<T>): Promise<T> {
    const result = this.serial.then(work);
    this.serial = result.catch(() => {});
    return result;
  }
}
