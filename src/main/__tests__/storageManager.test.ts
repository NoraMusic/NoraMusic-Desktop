import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseFile } from 'music-metadata';
import { expect, it } from 'vitest';
import { trackKeyToId, type TrackSummary } from '../../shared';
import { validateIpcRequest } from '../contracts/ipc';
import type { DesktopStorage } from '../library/storage';
import { parseLrc } from '../library/lyrics';
import { SettingsService } from '../settings/settingsService';
import { CacheService, leastRecentlyUsed } from '../storage/cacheService';
import { DownloadService } from '../storage/downloadService';
import { downloadStem, exportLyrics } from '../storage/downloadFormat';

function storage(): DesktopStorage {
  const values = new Map<string, unknown>();
  return {
    read: async <T,>(namespace: string) => [...values.entries()].filter(([key]) => key.startsWith(`${namespace}/`)).map(([, value]) => structuredClone(value) as T),
    write: async (entries) => { for (const entry of entries) {
      const key = `${entry.namespace}/${entry.id}`;
      if (entry.value === undefined) values.delete(key); else values.set(key, structuredClone(entry.value));
    } },
  };
}
const key = { kind: 'remote', platform: 'test', trackId: '12' } as const;
const track: TrackSummary = { id: trackKeyToId(key), key, title: 'Concert: live', artistText: 'Artist', album: 'Album', artists: ['Artist'], durationMs: null, artwork: { kind: 'asset', url: '/placeholder.svg' } };
const lyrics = [{ startMs: 1000, endMs: 1700, text: 'Live', words: [{ startMs: 1000, endMs: 1700, text: 'Live' }] }];
const mpeg = Buffer.concat(Array.from({ length: 16 }, () => Buffer.concat([Buffer.from('fffb9064', 'hex'), Buffer.alloc(413)])));
const resolve = async () => ({ quality: '320k' as const, media: { kind: 'remote' as const, sourceId: 'test', open: async () => new Response(mpeg, { headers: { 'Content-Type': 'audio/mpeg', 'Content-Length': String(mpeg.length) } }) } });

it('streams a download, retains an existing user file, writes tags and a sidecar, and deletes only its own files', async () => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'nora-download-')));
  const db = storage();
  const settings = new SettingsService(db);
  await settings.patch({ downloadLyricFile: true });
  const occupied = join(dir, 'Concert_ live - Artist.mp3');
  await writeFile(occupied, 'existing');
  let finish!: () => void;
  const changed = new Promise<void>((done) => { finish = done; });
  const download = new DownloadService(db, { mediaFor: async () => { throw new Error('Unexpected local lookup'); } }, settings, () => dir, resolve, async () => lyrics, async () => undefined,
    () => { if (download.list().some((task) => ['failed', 'completed'].includes(task.status))) finish(); }, async () => {});
  try {
    await download.add([track], '320k');
    await changed;
    const [task] = download.list();
    expect(task).toMatchObject({ status: 'completed', receivedBytes: mpeg.length, totalBytes: mpeg.length });
    const path = join(dir, 'Concert_ live - Artist (2).mp3');
    expect((await parseFile(path)).common).toMatchObject({ title: track.title, artist: track.artistText, album: track.album });
    expect(parseLrc(await readFile(join(dir, 'Concert_ live - Artist (2).lrc'), 'utf8'))[0].words).toEqual(lyrics[0].words);
    await download.manage(task.id, 'delete');
    await expect(readFile(path)).rejects.toThrow();
    expect(await readFile(occupied, 'utf8')).toBe('existing');
  } finally { await download.close(); await rm(dir, { force: true, recursive: true }); }
});

it('indexes real cache bytes and clears the local copy and the SQLite record', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'nora-cache-')));
  const db = storage();
  const settings = new SettingsService(db);
  let finish!: () => void;
  const updated = new Promise<void>((done) => { finish = done; });
  const cache = new CacheService(db, settings, () => root, () => { if (cache.size) finish(); }, () => false);
  try {
    await cache.restore();
    const result = await resolve();
    const capture = cache.capture(track, result)!;
    await new Response(capture.stream(await result.media.open())).arrayBuffer();
    await updated;
    expect(cache.size).toBe(mpeg.length);
    const cached = await cache.lookup(track);
    expect(await readFile(cached!.media.path)).toEqual(mpeg);
    await cache.clear();
    expect(cache.size).toBe(0);
    expect(await db.read('audio-cache')).toEqual([]);
  } finally { await cache.close(); await rm(root, { force: true, recursive: true }); }
});

it('chooses least recently used files, protects the active file, and sanitizes download names', () => {
  const rows = [{ lastAccess: 4, bytes: 4 }, { lastAccess: 1, bytes: 4 }, { lastAccess: 2, bytes: 4 }];
  expect(leastRecentlyUsed(rows, 8, (row) => row.lastAccess === 1)).toEqual([rows[2]]);
  expect(downloadStem('%t - %u - %d', track, 'flac', 3)).toBe('Concert_ live - 12 - 03');
  expect(downloadStem('CON', track, 'flac')).toBe('_CON');
  expect(validateIpcRequest('storage:setDirectory', {}, { role: 'mini', isMainFrame: true, origin: 'app://noramusic', expectedOrigin: 'app://noramusic' }).ok).toBe(false);
});

it('round trips an SPL line and a Lyricify Lines interval, and writes TTML timing relative to its line', () => {
  const line = {
    startMs: 1000, endMs: 2000, text: 'Still live', translation: '仍在现场',
    words: [{ startMs: 1000, endMs: 1250, text: 'Still ' }, { startMs: 1400, endMs: 1700, text: 'live' }],
  };
  const spl = exportLyrics('spl', [line]);
  expect(spl).toBe('[00:01.000]Still <00:01.250><00:01.400>live<00:01.700>[00:02.000]\n[00:01.000]仍在现场\n');
  expect(parseLrc(spl)).toEqual([line]);
  expect(parseLrc('[00:01.000]Still\n[00:02.000]\n[00:03.000]live')[0].endMs).toBe(2000);
  const lyl = exportLyrics('lyl', [line]);
  expect(lyl).toBe('[type:LyricifyLines]\n[1000,2000]Still live\n');
  expect(parseLrc(lyl)).toEqual([{ startMs: 1000, endMs: 2000, text: 'Still live' }]);
  const ttml = exportLyrics('ttml', [line]);
  expect(ttml).toContain('<p begin="1000ms" end="2000ms" xml:space="preserve">');
  expect(ttml).toContain('<span begin="0ms" end="250ms">Still </span><span begin="400ms" end="700ms">live</span>');
});
