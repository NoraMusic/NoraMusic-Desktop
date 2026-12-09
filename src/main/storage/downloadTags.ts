import { createReadStream, createWriteStream } from 'node:fs';
import { open, rename, rm } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { LyricLine, TrackSummary } from '../../shared';
import { exportLyrics } from './downloadFormat';
import { HostError } from '../runtime/hostError';

interface Tags {
  basic?: Pick<TrackSummary, 'title' | 'artistText' | 'album'>;
  cover?: { mime: string; bytes: Buffer };
  lyrics?: LyricLine[];
}

const MAX_METADATA = 16 * 1024 * 1024;
const syncsafe = (number: number) => Buffer.from([number >> 21 & 127, number >> 14 & 127, number >> 7 & 127, number & 127]);
const unsyncsafe = (buffer: Buffer, start: number) => (buffer[start] << 21) | (buffer[start + 1] << 14) | (buffer[start + 2] << 7) | buffer[start + 3];
const integer = (number: number, little = false) => { const buffer = Buffer.alloc(4); if (little) buffer.writeUInt32LE(number); else buffer.writeUInt32BE(number); return buffer; };

export async function writeAudioTags(path: string, extension: string, tags: Tags, signal: AbortSignal): Promise<boolean> {
  if (!tags.basic && !tags.lyrics?.length && !tags.cover) return true;
  if (extension !== '.mp3' && extension !== '.flac') return false;
  const source = await open(path, 'r');
  const read = async (length: number, offset: number) => {
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await source.read(buffer, 0, length, offset);
    if (bytesRead !== length) throw new HostError('UNKNOWN', '音频标签不完整。');
    return buffer;
  };
  const temporary = `${path}.tags`;
  try {
    const header = extension === '.mp3' ? await prepareId3(tags, read) : await prepareFlac(tags, read);
    if (!header) return false;
    async function* parts() {
      yield header!.bytes;
      yield* createReadStream(path, { start: header!.offset });
    }
    await pipeline(Readable.from(parts()), createWriteStream(temporary, { flags: 'wx', mode: 0o600 }), { signal });
    await source.close();
    await rename(temporary, path);
    return true;
  } finally {
    await source.close().catch(() => {});
    await rm(temporary, { force: true }).catch(() => {});
  }
}

type Reader = (length: number, offset: number) => Promise<Buffer>;

async function prepareId3(tags: Tags, read: Reader) {
  const header = await read(10, 0);
  let offset = 0;
  let version = 4;
  const frames = new Map<string, Buffer>();
  const retained: Buffer[] = [];
  if (header.toString('ascii', 0, 3) === 'ID3') {
    version = header[3];
    // Preserve existing frames in their original major version.
    if (![3, 4].includes(version) || header[5] !== 0) return;
    const length = unsyncsafe(header, 6);
    if (length > MAX_METADATA) return;
    offset = length + 10;
    const old = await read(length, 10);
    for (let i = 0; i + 10 <= old.length;) {
      const type = old.toString('ascii', i, i + 4);
      if (!/^[A-Z0-9]{4}$/.test(type)) break;
      const size = version === 4 ? unsyncsafe(old, i + 4) : old.readUInt32BE(i + 4);
      const next = i + 10 + size;
      if (next > old.length) return;
      retained.push(old.subarray(i, next));
      i = next;
    }
  }
  const encoding = Buffer.from([version === 4 ? 3 : 1]);
  const string = (value: string) => Buffer.from(version === 4 ? value.replace(/\0/g, '') : '\uFEFF' + value.replace(/\0/g, ''), version === 4 ? 'utf8' : 'utf16le');
  const terminator = Buffer.alloc(version === 4 ? 1 : 2);
  const textFrame = (key: string, value: string) => frames.set(key, Buffer.concat([encoding, string(value)]));
  if (tags.basic) {
    textFrame('TIT2', tags.basic.title);
    textFrame('TPE1', tags.basic.artistText);
    if (tags.basic.album) textFrame('TALB', tags.basic.album);
  }
  if (tags.cover) frames.set('APIC', Buffer.concat([
    encoding, Buffer.from(`${tags.cover.mime}\0`, 'ascii'), Buffer.from([3]), terminator, tags.cover.bytes,
  ]));
  if (tags.lyrics?.length) {
    const language = Buffer.from('und', 'ascii');
    const words = tags.lyrics.flatMap<Pick<LyricLine, 'text' | 'startMs'>>((line) => line.words?.length ? line.words : [line]);
    frames.set('SYLT', Buffer.concat([encoding, language, Buffer.from([2, 1]), terminator,
      ...words.flatMap((word) => [string(word.text), terminator, integer(Math.min(0xffffffff, Math.max(0, Math.round(word.startMs))))]),
    ]));
    frames.set('USLT', Buffer.concat([encoding, language, terminator, string(exportLyrics('lrc', tags.lyrics))]));
  }
  const content = Buffer.concat([...retained.filter((frame) => !frames.has(frame.toString('ascii', 0, 4))),
    ...Array.from(frames, ([key, bytes]) => Buffer.concat([Buffer.from(key), version === 4 ? syncsafe(bytes.length) : integer(bytes.length), Buffer.alloc(2), bytes])),
  ]);
  return { bytes: Buffer.concat([Buffer.from([0x49, 0x44, 0x33, version, 0, 0]), syncsafe(content.length), content]), offset };
}

async function prepareFlac(tags: Tags, read: Reader) {
  const blocks: { type: number; data: Buffer }[] = [];
  let offset = 4;
  for (let last = false; !last;) {
    const header = await read(4, offset);
    last = Boolean(header[0] & 0x80);
    const type = header[0] & 0x7f;
    const length = header.readUIntBE(1, 3);
    if (offset + length > MAX_METADATA || blocks.length === 128) return;
    blocks.push({ type, data: await read(length, offset + 4) });
    offset += 4 + length;
  }
  if (blocks[0]?.type !== 0) return;
  const comments: string[] = [];
  if (tags.basic) {
    comments.push(`TITLE=${tags.basic.title}`, `ARTIST=${tags.basic.artistText}`);
    if (tags.basic.album) comments.push(`ALBUM=${tags.basic.album}`);
  }
  if (tags.lyrics?.length) comments.push(`LYRICS=${exportLyrics('spl', tags.lyrics)}`);
  if (comments.length) {
    const replaced = new Set(comments.map(commentKey));
    const index = blocks.findIndex((block) => block.type === 4);
    const old = index >= 0 ? oldComments(blocks[index].data).filter((v) => !replaced.has(commentKey(v))) : [];
    const entries = [...old, ...comments].map((value) => Buffer.from(value));
    const vendor = Buffer.from('NoraMusic');
    const block = { type: 4, data: Buffer.concat([integer(vendor.length, true), vendor, integer(entries.length, true), ...entries.flatMap((bytes) => [integer(bytes.length, true), bytes])]) };
    if (index === -1) blocks.push(block);
    else blocks[index] = block;
  }
  if (tags.cover) {
    const mime = Buffer.from(tags.cover.mime);
    const cover = tags.cover.bytes;
    const [width, height, depth] = imageInfo(cover);
    const picture = { type: 6, data: Buffer.concat([integer(3), integer(mime.length), mime, integer(0), integer(width), integer(height), integer(depth), integer(0), integer(cover.length), cover]) };
    const index = blocks.findIndex(({ type, data }) => type === 6 && data.length > 4 && data.readUInt32BE() === 3);
    if (index === -1) blocks.push(picture);
    else blocks[index] = picture;
  }
  if (blocks.some(({ data }) => data.length > 0xffffff)) return;
  return { bytes: Buffer.concat([Buffer.from('fLaC'), ...blocks.flatMap(({ type, data }, i) => {
    const header = Buffer.alloc(4);
    header[0] = type | (i === blocks.length - 1 ? 0x80 : 0);
    header.writeUIntBE(data.length, 1, 3);
    return [header, data];
  })]), offset };
}

const commentKey = (value: string) => value.slice(0, value.indexOf('=')).toUpperCase();
function oldComments(data: Buffer): string[] {
  if (data.length < 8) return [];
  let offset = 4 + data.readUInt32LE();
  if (offset + 4 > data.length) return [];
  const count = data.readUInt32LE(offset);
  offset += 4;
  const result: string[] = [];
  for (let index = 0; index < count && offset + 4 <= data.length && index < 10_000; index++) {
    const end = offset + 4 + data.readUInt32LE(offset);
    if (end > data.length) break;
    result.push(data.toString('utf8', offset + 4, end));
    offset = end;
  }
  return result;
}

function imageInfo(bytes: Buffer): number[] {
  if (bytes.length > 26 && bytes.toString('ascii', 12, 16) === 'IHDR') return [bytes.readUInt32BE(16), bytes.readUInt32BE(20), bytes[24] * ({ 2: 3, 4: 2, 6: 4 }[bytes[25] as 2 | 4 | 6] ?? 1)];
  if (bytes.length > 10 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    for (let i = 2; i + 10 < bytes.length && bytes[i] === 0xff;) {
      const marker = bytes[i + 1];
      const length = bytes.readUInt16BE(i + 2);
      if ([0xc0, 0xc1, 0xc2].includes(marker)) return [bytes.readUInt16BE(i + 7), bytes.readUInt16BE(i + 5), bytes[i + 4] * bytes[i + 9]];
      if (length < 2 || marker === 0xda) break;
      i += 2 + length;
    }
  }
  return [0, 0, 0];
}
