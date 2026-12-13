import { randomUUID } from 'node:crypto';
import { link, lstat, mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { DesktopError, DownloadTask, LyricLine, Quality, TrackSummary } from '../../shared';
import { QUALITY_ORDER } from '../../shared/storageSettings';
import type { LibraryService } from '../library/libraryService';
import type { DesktopStorage } from '../library/storage';
import type { FileMedia } from '../playback/mediaBroker';
import type { ResolveRemote } from '../playback/playbackCoordinator';
import { errorResult, HostError } from '../runtime/hostError';
import type { SettingsService } from '../settings/settingsService';
import { downloadStem, exportLyrics } from './downloadFormat';
import { writeAudioTags } from './downloadTags';
import { MAX_TRANSFER_BYTES, sniffAudio, transfer } from './fileTransfer';

const NS = 'downloads';
interface FileIdentity { name: string; size: number; created: number; dev?: number; ino?: number }
interface SavedDownload extends Omit<DownloadTask, 'requestedQuality'> {
  requested: Quality;
  sequence?: number;
  root?: string;
  audio?: FileIdentity;
  sidecar?: FileIdentity;
  mime?: string;
}

export class DownloadService {
  private tasks = new Map<string, SavedDownload>();
  private current?: { id: string; abort: AbortController; work: Promise<void>; sourceId?: string };
  private pending: Promise<unknown> = Promise.resolve();
  private closed = false;

  constructor(private readonly storage: DesktopStorage, private readonly library: Pick<LibraryService, 'mediaFor'>,
    private readonly settings: SettingsService, private readonly directory: () => string, private readonly resolve: ResolveRemote,
    private readonly lyrics: (track: TrackSummary, signal: AbortSignal) => Promise<LyricLine[]>,
    private readonly artwork: (track: TrackSummary, signal: AbortSignal) => Promise<{ mime: string; bytes: Buffer } | undefined>,
    private readonly changed: () => void,
    private readonly preflight: (track: TrackSummary, quality: Quality, verifyUrl: boolean) => Promise<void>) {}

  list(): DownloadTask[] {
    return [...this.tasks.values()].reverse().map(({ id, track, quality, requested, receivedBytes, totalBytes, status, message }) =>
      ({ id, track: { ...track, downloaded: status === 'completed' }, quality, requestedQuality: requested, receivedBytes, totalBytes, status, message }));
  }

  async restore(): Promise<void> {
    const updates = [];
    for (const task of await this.storage.read<SavedDownload>(NS)) {
      if (task.status === 'downloading') {
        await this.cleanupPartial(task);
        task.status = 'failed';
        task.message = '下载在上次退出时中断，请重试。';
        updates.push(task);
      } else if (task.status === 'completed' && !await this.intact(task.root, task.audio)) {
        task.status = 'failed';
        task.message = '下载文件已被移动或删除。';
        updates.push(task);
      }
      this.tasks.set(task.id, task);
    }
    await this.persist(updates);
    this.changed();
    this.pump();
  }

  async lookup(track: TrackSummary, ceiling: Quality): Promise<{ media: FileMedia; quality: Quality } | undefined> {
    const rows = [...this.tasks.values()].filter((task) => task.status === 'completed' && task.track.id === track.id
      && QUALITY_ORDER.indexOf(task.quality) <= QUALITY_ORDER.indexOf(ceiling)).sort((a, b) => QUALITY_ORDER.indexOf(b.quality) - QUALITY_ORDER.indexOf(a.quality));
    for (const row of rows) {
      if (await this.intact(row.root, row.audio)) return { media: { kind: 'local', root: row.root!, path: join(row.root!, row.audio!.name), mime: row.mime! }, quality: row.quality };
    }
  }

  pathForCompleted(id: string): Promise<string> {
    return this.serialize(async () => {
      const task = this.tasks.get(id);
      if (!task || task.status !== 'completed') throw new HostError('UNKNOWN', '没有可定位的已下载文件。');
      if (await this.intact(task.root, task.audio)) return join(task.root!, task.audio!.name);
      const message = '下载文件已被移动、替换或删除。';
      const next = { ...task, status: 'failed' as const, message };
      await this.persist([next]);
      this.tasks.set(id, next);
      this.changed();
      throw new HostError('LOCAL_FILE_MISSING', message, true);
    });
  }

  async add(tracks: TrackSummary[], quality: Quality): Promise<{ added: number; skipped: number; warning?: DesktopError }> {
    const candidates: Array<{ track: TrackSummary; sequence: number }> = [];
    const preflighted = this.reservedQualities();
    let firstError: unknown;
    for (const [index, track] of tracks.entries()) {
      const key = `${track.id}|${quality}`;
      if (preflighted.has(key)) continue;
      preflighted.add(key);
      try {
        if (!this.directory()) throw new HostError('UNKNOWN', '请先设置可用的下载目录。');
        await this.preflightTrack(track, quality, tracks.length === 1);
        candidates.push({ track, sequence: index + 1 });
      } catch (error) {
        firstError ??= error;
      }
    }

    // Resolving a download may take seconds. Only the SQLite write and queue update are serialized.
    return this.serialize(async () => {
      const existing = this.reservedQualities();
      const tasks: SavedDownload[] = [];
      for (const { track, sequence } of candidates) {
        if (existing.has(`${track.id}|${quality}`)) continue;
        if (this.tasks.size + tasks.length >= 5000) {
          firstError ??= new HostError('UNKNOWN', '下载任务列表已满，请清理后再试。');
          break;
        }
        tasks.push({ id: randomUUID(), track, quality, requested: quality, sequence, receivedBytes: 0, totalBytes: null, status: 'queued' });
      }
      if (!tasks.length && firstError !== undefined) throw firstError;
      if (this.closed) throw new DOMException('Cancelled', 'AbortError');
      await this.persist(tasks);
      for (const task of tasks) this.tasks.set(task.id, task);
      if (tasks.length) {
        this.changed();
        this.pump();
      }
      return { added: tasks.length, skipped: tracks.length - tasks.length,
        warning: firstError === undefined ? undefined : errorResult(firstError) };
    });
  }

  async manage(id: string, action: 'cancel' | 'retry' | 'delete'): Promise<void> {
    if (id === '*') {
      if (action === 'retry' && !this.directory()) throw new HostError('UNKNOWN', '请先设置可用的下载目录。');
      return this.serialize(() => this.manageAllTasks(action));
    }
    if (action === 'retry') {
      const task = this.retryableTask(id);
      if (!this.directory()) throw new HostError('UNKNOWN', '请先设置可用的下载目录。');
      await this.preflightTrack(task.track, task.requested, true);
    }
    return this.serialize(() => this.manageTask(id, action));
  }

  async deleteTracks(trackIds: ReadonlySet<string>): Promise<{ deleted: number }> {
    return this.serialize(async () => {
      const deleted: string[] = [];
      try {
        for (const task of this.tasks.values()) {
          if (task.status !== 'completed' || !trackIds.has(task.track.id)) continue;
          await this.unlinkTaskFiles(task);
          deleted.push(task.id);
        }
      } finally {
        if (deleted.length) {
          await this.storage.write(deleted.map((id) => ({ namespace: NS, id })));
          for (const id of deleted) this.tasks.delete(id);
          this.changed();
        }
      }
      return { deleted: deleted.length };
    });
  }

  private async unlinkTaskFiles(task: SavedDownload): Promise<void> {
    for (const file of [task.audio, task.sidecar]) {
      if (await this.intact(task.root, file)) await rm(join(task.root!, file!.name), { force: true });
    }
  }

  private retryableTask(id: string): SavedDownload {
    const task = this.tasks.get(id);
    if (!task) throw new HostError('UNKNOWN', '下载任务不存在。');
    if (task.status !== 'cancelled' && task.status !== 'failed') throw new HostError('UNKNOWN', '只有中止或失败的任务可重试。');
    if (this.reservedQualities().has(`${task.track.id}|${task.requested}`)) {
      throw new HostError('UNKNOWN', '此曲目的所选音质已排队或已下载。');
    }
    return task;
  }

  private async manageTask(id: string, action: 'cancel' | 'retry' | 'delete'): Promise<void> {
    const task = this.tasks.get(id);
    if (!task) throw new HostError('UNKNOWN', '下载任务不存在。');
    if (action === 'cancel') {
      if (this.current?.id === id) { this.current.abort.abort(); await this.current.work; }
      else if (task.status === 'queued') {
        task.status = 'cancelled';
        try {
          await this.persist([task]);
        } catch (error) {
          task.status = 'queued';
          this.pump();
          throw error;
        }
      }
    } else if (action === 'retry') {
      this.retryableTask(id);
      if (this.closed) throw new DOMException('Cancelled', 'AbortError');
      const next = { ...task, status: 'queued' as const, message: undefined, receivedBytes: 0, totalBytes: null, quality: task.requested };
      await this.persist([next]);
      this.tasks.set(id, next);
    } else {
      if (task.status === 'downloading' || task.status === 'queued') throw new HostError('UNKNOWN', '请先取消正在运行的任务。');
      await this.unlinkTaskFiles(task);
      await this.storage.write([{ namespace: NS, id }]);
      this.tasks.delete(id);
    }
    this.changed();
    this.pump();
  }

  private async manageAllTasks(action: 'cancel' | 'retry' | 'delete'): Promise<void> {
    if (action === 'cancel') {
      const updated: SavedDownload[] = [];
      for (const task of this.tasks.values()) {
        if (task.status === 'queued') {
          task.status = 'cancelled';
          task.message = '已暂停下载';
          updated.push(task);
        }
      }
      if (this.current) {
        const currentId = this.current.id;
        this.current.abort.abort();
        await this.current.work;
        const curTask = this.tasks.get(currentId);
        if (curTask && curTask.status === 'cancelled') {
          curTask.message = '已暂停下载';
          updated.push(curTask);
        }
      }
      if (updated.length) {
        await this.persist(updated);
      }
      this.changed();
      return;
    }

    if (action === 'delete') {
      for (const task of this.tasks.values()) {
        if (task.status === 'queued') task.status = 'cancelled';
      }
      if (this.current) {
        this.current.abort.abort();
        await this.current.work;
      }
      const toRemove: string[] = [];
      for (const task of this.tasks.values()) {
        if (task.status !== 'completed') {
          toRemove.push(task.id);
        }
      }
      if (toRemove.length) {
        await this.storage.write(toRemove.map((id) => ({ namespace: NS, id })));
        for (const id of toRemove) this.tasks.delete(id);
      }
      this.changed();
      return;
    }

    // action === 'retry': resume all paused / failed tasks
    if (this.closed) throw new DOMException('Cancelled', 'AbortError');
    const reserved = this.reservedQualities();
    const resumed: SavedDownload[] = [];
    for (const task of this.tasks.values()) {
      if (task.status !== 'cancelled' && task.status !== 'failed') continue;
      const key = `${task.track.id}|${task.requested}`;
      if (reserved.has(key)) continue;
      reserved.add(key);
      const next: SavedDownload = {
        ...task,
        status: 'queued',
        message: undefined,
        receivedBytes: 0,
        totalBytes: null,
        quality: task.requested,
      };
      this.tasks.set(task.id, next);
      resumed.push(next);
    }
    if (resumed.length) {
      await this.persist(resumed);
      this.changed();
      this.pump();
    }
  }

  revokeSource(id: string): void { if (this.current?.sourceId === id) this.current.abort.abort(); }
  async close(): Promise<void> {
    this.closed = true;
    this.current?.abort.abort();
    await Promise.all([this.pending, this.current?.work]);
  }

  private async preflightTrack(track: TrackSummary, quality: Quality, verifyUrl: boolean): Promise<void> {
    if (track.key.kind === 'remote') await this.preflight(track, quality, verifyUrl);
    else if (track.localFileMissing || verifyUrl) await this.library.mediaFor(track.key);
  }

  private reservedQualities(): Set<string> {
    const keys = new Set<string>();
    for (const task of this.tasks.values()) {
      if (task.status === 'completed') keys.add(`${task.track.id}|${task.quality}`);
      if (task.status === 'queued' || task.status === 'downloading' || task.status === 'completed') {
        keys.add(`${task.track.id}|${task.requested}`);
      }
    }
    return keys;
  }

  private serialize<T>(work: () => Promise<T>): Promise<T> {
    const next = this.pending.then(work);
    this.pending = next.catch(() => {});
    return next;
  }

  private pump(): void {
    if (this.closed || this.current) return;
    const task = [...this.tasks.values()].find(({ status }) => status === 'queued');
    if (!task) return;
    const job = { id: task.id, abort: new AbortController(), work: Promise.resolve() } as NonNullable<DownloadService['current']>;
    this.current = job;
    job.work = this.run(task, job).catch(() => {}).finally(() => { this.current = undefined; this.pump(); });
  }

  private async run(task: SavedDownload, job: NonNullable<DownloadService['current']>): Promise<void> {
    const settings = this.settings.snapshot();
    const signal = AbortSignal.any([job.abort.signal, AbortSignal.timeout(10 * 60_000)]);
    let raw: string | undefined;
    let lyricTemporary: string | undefined;
    const root = this.directory();
    try {
      task.root = root;
      task.status = 'downloading';
      await this.persist([task]);
      this.changed();
      if (!root) throw new HostError('UNKNOWN', '请先设置可用的下载目录。');
      await mkdir(root, { recursive: true });
      if (await realpath(root) !== root) throw new HostError('UNKNOWN', '下载目录已被移动，请重新选择。');
      raw = join(root, `.noramusic-${task.id}.part`);
      const result = task.track.key.kind === 'local'
        ? { media: { kind: 'local' as const, ...await this.library.mediaFor(task.track.key) }, quality: task.requested }
        : await this.resolve(task.track, task.requested, signal);
      if (result.media.kind === 'remote') job.sourceId = result.media.sourceId;
      task.quality = result.quality;
      const { bytes } = await transfer(result.media, raw, signal, MAX_TRANSFER_BYTES, (receivedBytes, totalBytes) => {
        Object.assign(task, { receivedBytes, totalBytes });
        this.changed();
      });
      const { extension, mime } = await sniffAudio(raw);
      const messages: string[] = [];
      const [lyrics, cover] = await Promise.all([
        settings.tagLyrics || settings.downloadLyricFile ? this.lyrics(task.track, signal).catch(() => []) : [],
        settings.tagCover ? this.artwork(task.track, signal).catch(() => undefined) : undefined,
      ]);
      signal.throwIfAborted();
      if ((settings.tagLyrics || settings.downloadLyricFile) && !lyrics.length) messages.push('无可用的时间轴歌词');
      if (settings.tagCover && !cover) messages.push('没有可用封面');
      if (!await writeAudioTags(raw, extension, {
        basic: settings.tagBasic ? task.track : undefined, cover, lyrics: settings.tagLyrics ? lyrics : undefined,
      }, signal)) messages.push('保留了原音频标签（此文件的容器或标签版本不支持写入）');
      let sidecarExt: string | undefined;
      if (settings.downloadLyricFile && lyrics.length) {
        sidecarExt = settings.lyricExtMode === 'custom' ? settings.lyricCustomExt : `.${settings.lyricExportFormat === 'spl' ? 'lrc' : settings.lyricExportFormat}`;
        if (sidecarExt.toLowerCase() === extension) sidecarExt = `.lyrics${sidecarExt}`;
        lyricTemporary = `${raw}.lyrics`;
        await writeFile(lyricTemporary, exportLyrics(settings.lyricExportFormat, lyrics), { flag: 'wx', mode: 0o600, signal });
      }
      signal.throwIfAborted();
      const stem = downloadStem(settings.fileNameTpl, task.track, result.quality, task.sequence);
      const { audio, sidecar } = await commitFiles(root, raw, stem, extension, lyricTemporary, sidecarExt);
      task.audio = audio;
      task.sidecar = sidecar;
      signal.throwIfAborted();
      Object.assign(task, { mime, status: 'completed', receivedBytes: bytes, totalBytes: bytes, message: messages.length ? messages.join('、') : undefined });
      await this.persist([task]);
    } catch (error) {
      for (const file of [task.audio, task.sidecar]) if (await this.intact(task.root, file)) await rm(join(task.root!, file!.name), { force: true }).catch(() => {});
      Object.assign(task, { audio: undefined, sidecar: undefined, status: job.abort.signal.aborted ? (this.closed ? 'failed' : 'cancelled') : 'failed',
        message: job.abort.signal.aborted ? (this.closed ? '应用退出时下载已中断。' : '任务已取消。') : errorResult(error).message });
      await this.persist([task]);
    } finally {
      if (await realpath(root).catch(() => '') === root) for (const file of [raw, lyricTemporary]) if (file) await rm(file, { force: true }).catch(() => {});
      this.changed();
    }
  }

  private async intact(root?: string, file?: FileIdentity): Promise<boolean> {
    if (!root || !file?.name || file.name === '.' || file.name === '..' || /[/\\]/.test(file.name)
      || await realpath(root).catch(() => '') !== root) return false;
    const info = await lstat(join(root, file.name)).catch(() => undefined);
    return info?.isFile() === true && info.size === file.size && info.birthtimeMs === file.created
      && (file.dev === undefined || info.dev === file.dev) && (file.ino === undefined || info.ino === file.ino);
  }

  private async cleanupPartial(task: SavedDownload): Promise<void> {
    const { root, id } = task;
    if (root && /^[a-f0-9-]{36}$/.test(id) && await realpath(root).catch(() => '') === root) {
      for (const suffix of ['', '.tags', '.lyrics']) await rm(join(root, `.noramusic-${id}.part${suffix}`), { force: true }).catch(() => {});
    }
  }

  private persist(tasks: SavedDownload[]): Promise<void> {
    return tasks.length ? this.storage.write(tasks.map((task) => ({ namespace: NS, id: task.id, value: task }))) : Promise.resolve();
  }
}

async function commitFiles(root: string, raw: string, stem: string, extension: string, lyricFile?: string, lyricExt?: string) {
  if (await realpath(root) !== root) throw new HostError('UNKNOWN', '下载目录已变化。');
  for (let index = 0; index < 1000; index++) {
    const name = index ? `${stem} (${index + 1})` : stem;
    const audio = join(root, name + extension);
    const sidecar = lyricExt ? join(root, name + lyricExt) : undefined;
    const created: string[] = [];
    try {
      await link(raw, audio);
      created.push(audio);
      if (lyricFile && sidecar) { await link(lyricFile, sidecar); created.push(sidecar); }
      return { audio: await identity(audio), sidecar: sidecar && lyricFile ? await identity(sidecar) : undefined };
    } catch (error) {
      for (const path of created) await rm(path, { force: true }).catch(() => {});
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
  throw new HostError('UNKNOWN', '下载目录中已有太多同名文件。');
}

async function identity(path: string): Promise<FileIdentity> {
  const info = await lstat(path);
  return { name: basename(path), created: info.birthtimeMs, size: info.size, dev: info.dev, ino: info.ino };
}
