import { constants } from 'node:fs';
import { copyFile, lstat, mkdir, open, readdir, rm } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { BACKGROUND_PRESETS, DEFAULT_BACKGROUND } from '../../shared/settings';
import type { DesktopSettings } from '../../shared';
import { HostError } from '../runtime/hostError';
import type { SettingsService } from './settingsService';

export const BACKGROUND_TYPES = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif',
  mp4: 'video/mp4', webm: 'video/webm',
} as const;
type Extension = keyof typeof BACKGROUND_TYPES;
const FILE = /^background-([a-f0-9-]{36})\.(jpg|jpeg|png|webp|gif|mp4|webm)$/;
export const BACKGROUND_PREFIX = '/backgrounds/';

export function backgroundType(src: string): string | undefined {
  const match = src.startsWith(BACKGROUND_PREFIX) && FILE.exec(src.slice(BACKGROUND_PREFIX.length));
  return match ? BACKGROUND_TYPES[match[2] as Extension] : undefined;
}

export class BackgroundService {
  private pending: Promise<unknown> = Promise.resolve();

  constructor(readonly directory: string, private readonly settings: SettingsService) {}

  import(path: string): Promise<DesktopSettings> {
    return this.serial(async () => {
      const extension = extname(path).slice(1).toLowerCase();
      if (!Object.hasOwn(BACKGROUND_TYPES, extension)) throw new HostError('UNKNOWN', '请选择受支持的图片、GIF、MP4 或 WebM。');
      const type = BACKGROUND_TYPES[extension as Extension];
      const video = type.startsWith('video/');
      const sizeLimit = (video ? 250 : 25) * 1024 * 1024;
      const name = `background-${randomUUID()}.${extension}`;
      await mkdir(this.directory, { recursive: true, mode: 0o700 });
      const destination = join(this.directory, name);
      try {
        const original = await lstat(path);
        if (!original.isFile() || original.size < 12 || original.size > sizeLimit) throw new HostError('UNKNOWN', `背景文件大小不符合要求（上限 ${video ? 250 : 25} MiB）。`);
        await copyFile(path, destination, constants.COPYFILE_EXCL);
        const file = await open(destination, 'r');
        try {
          const header = Buffer.alloc(16);
          const { bytesRead } = await file.read(header);
          const { size } = await file.stat();
          if (size > sizeLimit || bytesRead < 12 || !matches(type, header)) {
            throw new HostError('UNKNOWN', '背景文件内容与扩展名不符或超出大小限制。');
          }
        } finally { await file.close(); }
        await this.settings.patch({ bgSrc: BACKGROUND_PREFIX + name, bgFileName: basename(path), bgIsVideo: video, bgEnabled: true });
      } catch (error) {
        await rm(destination, { force: true }).catch(() => {});
        throw error;
      }
      await this.prune();
      return this.settings.snapshot();
    });
  }

  preset(src: string): Promise<DesktopSettings> {
    return this.serial(async () => {
      const preset = BACKGROUND_PRESETS.find((item) => item.src === src);
      if (!preset) throw new HostError('UNKNOWN', '背景预设不存在。');
      await this.settings.patch({ bgSrc: preset.src, bgFileName: preset.name, bgIsVideo: false, bgEnabled: true });
      await this.prune();
      return this.settings.snapshot();
    });
  }

  clear(): Promise<DesktopSettings> {
    return this.serial(async () => {
      await this.settings.patch({ bgSrc: DEFAULT_BACKGROUND.bgSrc, bgFileName: DEFAULT_BACKGROUND.bgFileName, bgIsVideo: false, bgEnabled: false });
      await this.prune();
      return this.settings.snapshot();
    });
  }

  async prune(): Promise<void> {
    const current = this.settings.snapshot().bgSrc;
    const names = await readdir(this.directory).catch(() => []);
    await Promise.all(names.filter((name) => FILE.test(name) && BACKGROUND_PREFIX + name !== current)
      .map((name) => rm(join(this.directory, name), { force: true }).catch(() => {})));
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const result = this.pending.then(work);
    this.pending = result.catch(() => {});
    return result;
  }
}

function matches(type: string, header: Buffer): boolean {
  switch (type) {
    case 'image/jpeg': return header.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'));
    case 'image/png': return header.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'));
    case 'image/webp': return header.toString('ascii', 0, 4) === 'RIFF' && header.toString('ascii', 8, 12) === 'WEBP';
    case 'image/gif': return /^GIF8[79]a$/.test(header.toString('ascii', 0, 6));
    case 'video/mp4': return header.toString('ascii', 4, 8) === 'ftyp';
    case 'video/webm': return header.subarray(0, 4).equals(Buffer.from('1a45dfa3', 'hex'));
    default: return false;
  }
}
