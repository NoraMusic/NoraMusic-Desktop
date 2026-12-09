import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { extname } from 'node:path';
import { HostError } from '../runtime/hostError';

export const COVER_LIMIT = 8 * 1024 * 1024;

/** Read only the user-selected regular file, and never serve arbitrary formats. */
export async function readPlaylistCover(path: string): Promise<{ extension: string; bytes: Buffer }> {
  let extension = extname(path).slice(1).toLowerCase();
  if (extension === 'jpeg') extension = 'jpg';
  const invalid = () => new HostError('UNKNOWN', '请选择有效的 JPG、PNG 或 WebP 图片（最大 8 MB）。');
  if (!['jpg', 'png', 'webp'].includes(extension)) throw invalid();
  try {
    const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size < 12 || stat.size > COVER_LIMIT) throw invalid();
      const buffer = Buffer.alloc(stat.size + 1);
      let length = 0;
      while (length < buffer.length) {
        const { bytesRead } = await file.read(buffer, length, buffer.length - length, length);
        if (!bytesRead) break;
        length += bytesRead;
      }
      if (length !== stat.size) throw invalid();
      const bytes = buffer.subarray(0, length);
      const valid = extension === 'png'
        ? length >= 33 && bytes.subarray(0, 8).equals(PNG_SIGNATURE) && bytes.toString('ascii', 12, 16) === 'IHDR'
        : extension === 'jpg'
          ? bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff && bytes.readUInt16BE(length - 2) === 0xffd9
          : length >= 20 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP'
            && bytes.readUInt32LE(4) + 8 === length && ['VP8 ', 'VP8L', 'VP8X'].includes(bytes.toString('ascii', 12, 16));
      if (!valid) throw invalid();
      return { extension, bytes };
    } finally { await file.close(); }
  } catch { throw invalid(); }
}

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
