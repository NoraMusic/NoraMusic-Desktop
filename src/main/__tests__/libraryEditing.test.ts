import { mkdtemp, mkdir, readFile, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { trackKeyToId, type TrackSummary } from '../../shared';
import { LibraryService, NO_ARTWORK } from '../library/libraryService';
import { audioDetails } from '../library/localFiles';
import { COVER_LIMIT } from '../library/playlistCover';
import { remoteTestStorage } from './testStorage';

const track = (trackId: string): TrackSummary => {
  const key = { kind: 'remote', platform: 'wy', trackId } as const;
  return { id: trackKeyToId(key), key, title: trackId, artists: ['Singer'], artistText: 'Singer', durationMs: null,
    artwork: { kind: 'remote', url: `app://noramusic/catalog-art/${trackId}` } };
};
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGNgAAAAAgABSK+kcQAAAABJRU5ErkJggg==', 'base64');

it('validates playlist edits, stores a scoped cover, and follows the first available artwork again after reset', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nora-playlist-'));
  try {
    const { storage } = remoteTestStorage();
    const changed = vi.fn();
    const notify = vi.fn();
    const artwork = join(root, 'artwork');
    const library = new LibraryService(storage, artwork, changed, notify);
    const first = track('one');
    const second = track('two');
    await library.rememberRemote([{ track: first }, { track: second }]);
    const list = await library.createPlaylist('Original', [first.key, second.key]);
    const other = await library.createPlaylist('Another');
    expect(list.artwork).toEqual(first.artwork);
    await expect(library.updatePlaylist('pl_fav', { name: 'Name' })).rejects.toThrow('自建歌单');
    await expect(library.updatePlaylist(list.id, { name: '  ' })).rejects.toThrow('120');
    await expect(library.updatePlaylist(list.id, { description: 'x'.repeat(2049) })).rejects.toThrow('2048');
    const image = join(root, 'cover.png');
    await writeFile(image, '<svg></svg>');
    await expect(library.stagePlaylistCover(list.id, image)).rejects.toThrow('有效的');
    await truncate(image, COVER_LIMIT + 1);
    await expect(library.stagePlaylistCover(list.id, image)).rejects.toThrow('8 MB');
    await writeFile(image, png);
    const draft = await library.stagePlaylistCover(list.id, image);
    await expect(library.updatePlaylist(other.id, { coverToken: draft.token })).rejects.toThrow('失效');
    await library.updatePlaylist(list.id, { name: 'New title', description: 'New notes', coverToken: draft.token });
    await library.reorderPlaylist(list.id, [second.id, first.id]);
    await expect(library.reorderPlaylist(list.id, [second.id, second.id])).rejects.toThrow('刷新');
    const restored = new LibraryService(storage, artwork, changed, notify);
    await restored.restore();
    expect(restored.playlist(list.id)?.playlist).toMatchObject({
      name: 'New title', description: 'New notes', artwork: draft.artwork, customArtwork: true, trackIds: [second.id, first.id],
    });
    const file = join(artwork, draft.artwork.url.split('/').at(-1)!);
    expect(await readFile(file)).toEqual(png);
    expect((await restored.updatePlaylist(list.id, { coverToken: null })).artwork).toEqual(second.artwork);
    await expect(readFile(file)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(notify).toHaveBeenCalledTimes(5);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('adds and removes a batch of favorites or playlist tracks in one storage write', async () => {
  const { storage } = remoteTestStorage();
  const write = vi.spyOn(storage, 'write');
  const changed = vi.fn();
  const library = new LibraryService(storage, tmpdir(), changed);
  const one = track('1');
  const two = track('2');
  await library.rememberRemote([{ track: one }, { track: two }]);
  const list = await library.createPlaylist('List', [one.key]);
  write.mockClear();
  changed.mockClear();
  expect(await library.addTracksToPlaylist('pl_fav', [one.key, two.key, one.key])).toMatchObject({ changed: 2, skipped: 1, playlist: { trackIds: [one.id, two.id] } });
  expect(write.mock.calls[0][0]).toHaveLength(2);
  expect(await library.addTracksToPlaylist(list.id, [two.key, one.key])).toMatchObject({ changed: 1, skipped: 1, playlist: { trackIds: [two.id, one.id] } });
  expect(await library.removeTracksFromPlaylist(list.id, [two.key, one.key])).toMatchObject({ changed: 2, skipped: 0, playlist: { artwork: NO_ARTWORK, trackIds: [] } });
  expect(await library.removeTracksFromPlaylist('pl_fav', [two.key, one.key])).toMatchObject({ changed: 2, skipped: 0 });
  expect(write).toHaveBeenCalledTimes(4);
  expect(changed).toHaveBeenCalledTimes(4);
});

it('orders newly favorited songs and newly added playlist tracks newest-first and persists across restore', async () => {
  const { storage } = remoteTestStorage();
  const library = new LibraryService(storage, tmpdir(), () => {});
  const one = track('1');
  const two = track('2');
  const three = track('3');
  await library.rememberRemote([{ track: one }, { track: two }, { track: three }]);

  await library.favorite(one.key, true);
  await library.favorite(two.key, true);
  await library.favorite(three.key, true);
  expect(library.snapshot().favoriteTrackIds).toEqual([three.id, two.id, one.id]);
  expect(library.playlist('pl_fav')?.tracks.map((t) => t.id)).toEqual([three.id, two.id, one.id]);

  const list = await library.createPlaylist('Newest First', [one.key]);
  await library.editPlaylist(list.id, two.key, true);
  await library.editPlaylist(list.id, three.key, true);
  expect(library.playlist(list.id)?.tracks.map((t) => t.id)).toEqual([three.id, two.id, one.id]);

  const restored = new LibraryService(storage, tmpdir(), () => {});
  await restored.restore();
  expect(restored.snapshot().favoriteTrackIds).toEqual([three.id, two.id, one.id]);
  expect(restored.playlist('pl_fav')?.tracks.map((t) => t.id)).toEqual([three.id, two.id, one.id]);
  expect(restored.playlist(list.id)?.tracks.map((t) => t.id)).toEqual([three.id, two.id, one.id]);
});

function wave(rate: number, bits: number): Buffer {
  const frameSize = bits / 8;
  const wav = Buffer.alloc(44 + 1000 * frameSize);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * frameSize, 28);
  wav.writeUInt16LE(frameSize, 32);
  wav.writeUInt16LE(bits, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(wav.length - 44, 40);
  return wav;
}

it('rescans changed and new audio, marks missing files, and removes only library records', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nora-rescan-'));
  try {
    const music = join(root, 'music');
    await mkdir(music);
    const firstPath = join(music, 'first.wav');
    const missingPath = join(music, 'gone.wav');
    await writeFile(firstPath, wave(44100, 16));
    await writeFile(missingPath, wave(44100, 16));
    const { storage } = remoteTestStorage();
    const changed = vi.fn();
    const library = new LibraryService(storage, join(root, 'art'), changed);
    const added = await library.importFolder(music);
    const { rootId } = added.local.roots[0];
    const first = added.local.tracks.find(({ title }) => title === 'first')!;
    await library.favorite(first.key, true);
    const list = await library.createPlaylist('Local', [first.key]);
    const newWave = wave(96000, 24);
    await writeFile(firstPath, newWave);
    await writeFile(join(music, 'new.wav'), newWave);
    await rm(missingPath);
    changed.mockImplementationOnce(() => library.cancelScan());
    await expect(library.rescanRoot(rootId)).rejects.toMatchObject({ name: 'AbortError' });
    expect(library.snapshot().local.tracks.find(({ title }) => title === 'gone')?.localFileMissing).toBeUndefined();
    const scanned = await library.rescanRoot();
    expect(scanned.local.tracks).toHaveLength(3);
    expect(scanned.local.tracks.find(({ id }) => id === first.id)).toMatchObject({
      srLabel: expect.stringMatching(/96kHz\/24-bit/), sizeLabel: '3.0 KB', qualityBadge: 'Hi-Res',
      localDisplayPath: 'first.wav', audioSpecs: { sampleRate: 96000, bitsPerSample: 24, channels: 1 },
    });
    expect(scanned.local.tracks.find(({ title }) => title === 'gone')).toMatchObject({ localFileMissing: true });
    const removed = await library.removeRoot(rootId);
    expect(removed.local).toMatchObject({ roots: [], tracks: [] });
    expect(removed.favoriteTrackIds).toEqual([]);
    expect(library.playlist(list.id)?.tracks).toEqual([]);
    expect(await readFile(firstPath)).toEqual(newWave);
    expect(audioDetails('sample.mp3', Math.round(34.2 * 1024 ** 2), {
      tagTypes: [], trackInfo: [], lossless: false, bitrate: 320000,
    })).toMatchObject({ srLabel: 'MP3 · 320 kbps', sizeLabel: '34.2 MB', qualityBadge: 'HQ' });
  } finally { await rm(root, { recursive: true, force: true }); }
});
