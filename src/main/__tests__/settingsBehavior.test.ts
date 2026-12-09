import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { activeLyricIndex } from '../../shared/lyrics';
import { normalizeAccelerator } from '../../shared/shortcuts';
import { validateIpcRequest } from '../contracts/ipc';
import { parseLrc } from '../library/lyrics';
import type { DesktopStorage } from '../library/storage';
import { BackgroundService } from '../settings/backgroundService';
import { SettingsService } from '../settings/settingsService';
import { prepareLegacySettings } from '../settings/migrateLegacySettings';
import { audioCoverUrl, createRendererProtocol } from '../windows/appResources';
import type { RemoteArtwork } from '../catalog/remoteArtwork';
import { remoteTestStorage } from './testStorage';

it('migrates existing preferences once without overwriting settings or storing credentials', async () => {
  const { storage, rows } = remoteTestStorage();
  await storage.write([{ namespace: 'settings', id: 'active', value: { lrcWordByWord: true, crossfade: true } }]);
  const settings = new SettingsService(storage);
  await settings.restore();
  const bands = [1, 0, -2, 0, 3, 4, 0, -1, 0, 0];
  const state = await settings.migrateLegacy(() => prepareLegacySettings({
    bgSrc: '/assets/desktop/cover-2.jpg', bgFileName: 'fake-name', bgEnabled: true, bgOpacity: 40,
    proEqOn: true, proEqVals: bands, proEqPreset: '自用', customEqPresets: { 自用: bands, 无效: [14] },
    lrcWordByWord: false, crossfade: false, lrcAnim: false, aiOrbEnabled: false, cacheQualityCap: 'hires',
    proxyMode: 'https', proxyPass: 'legacy-secret', aiApiKey: 'legacy-secret',
    cloudServerUrl: 'https://user:legacy-secret@sync.example.org', downloadDir: 'relative-path',
    accessToken: 'legacy-secret', outputDevice: 'invented-device', downloadedTrackIds: ['invented-track'],
  }));
  expect(state).toMatchObject({
    bgEnabled: true, bgFileName: '海岸公路', bgOpacity: 40, proEqOn: true, proEqVals: bands, proEqPreset: '自用',
    customEqPresets: { 自用: bands }, lrcWordByWord: true, crossfade: true, lrcAnim: false, aiShowOrb: false,
    cacheQualityCap: 'flac24bit', cloudServerUrl: '', downloadDir: '',
  });
  expect(state.customEqPresets).not.toHaveProperty('无效');
  expect(JSON.stringify([...rows.values()])).not.toMatch(/legacy-secret|invented-|fake-name/);
  const restored = new SettingsService(storage);
  await restored.restore();
  expect(await restored.migrateLegacy(async () => { throw new Error('migration already completed'); })).toEqual(state);
});

it('stores an imported video, serves only the current video with Range, and cleans up replaced files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nora-bg-'));
  try {
    const settings = new SettingsService({ write: async () => {} } as unknown as DesktopStorage);
    const dir = join(root, 'backgrounds');
    const service = new BackgroundService(dir, settings);
    const video = join(root, 'video.mp4');
    await writeFile(video, Buffer.from('000000106674797069736f6d00000000', 'hex'));
    const state = await service.import(video);
    const protocol = createRendererProtocol(root, root, {} as RemoteArtwork, { directory: dir, current: () => settings.snapshot().bgSrc });
    const response = await protocol(new Request(`app://noramusic${state.bgSrc}`, { headers: { range: 'bytes=4-7' } }));
    expect(response.status).toBe(206);
    expect(response.headers.get('Content-Range')).toBe('bytes 4-7/16');
    expect(response.headers.get('Content-Security-Policy')).toContain("connect-src 'none'");
    expect(await response.text()).toBe('ftyp');
    await service.clear();
    expect(await readdir(dir)).toEqual([]);
    expect((await protocol(new Request(`app://noramusic${state.bgSrc}`))).status).toBe(404);
    await writeFile(video, 'fake video contents');
    await expect(service.import(video)).rejects.toThrow('扩展名');
    expect(await readdir(dir)).toEqual([]);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('keeps precise timing and translation for Enhanced LRC, decoded KRC, QRC and YRC', () => {
  const lines = parseLrc('[offset:100]\n[00:01.00]<00:01.00>Hi <00:01.50>all<00:02.00>\n[00:01.00]你好\n[2000,500]<0,250,0>甲<250,250,0>乙\n[3000,800]世(3000,400)界(3400,400)\n[4000,500](4000,500,0)词');
  expect(lines.map(({ startMs, text }) => [startMs, text])).toEqual([[900, 'Hi all'], [1900, '甲乙'], [2900, '世界'], [3900, '词']]);
  expect(lines[0].translation).toBe('你好');
  expect(lines.map(({ words }) => words?.[0].endMs)).toEqual([1400, 2150, 3300, 4400]);
  expect(activeLyricIndex(lines, 899)).toBe(-1);
  expect(activeLyricIndex(lines, 1000)).toBe(0);
  expect(activeLyricIndex(lines, 2650)).toBe(-1);
});

it('canonicalizes shortcuts and restricts setting commands and media artwork origins', () => {
  expect(normalizeAccelerator('shift+Cmd+ArrowUp', true)).toBe('Command+Shift+Up');
  expect(normalizeAccelerator('Alt+CommandOrControl+Space', false)).toBe('Control+Alt+Space');
  expect(normalizeAccelerator('Ctrl+control+K', true)).toBeNull();
  expect(audioCoverUrl('https://elsewhere.example/assets/desktop/cover-1.jpg')).toBeUndefined();
  expect(audioCoverUrl('/assets/desktop/cover-1.jpg')).toMatch(/^app:\/\/audio\/cover\//);
  for (const role of ['mini', 'lyric'] as const) {
    const context = { role, isMainFrame: true, origin: 'app://noramusic', expectedOrigin: 'app://noramusic' };
    expect(validateIpcRequest('settings:importBackground', undefined, context).ok).toBe(false);
    expect(validateIpcRequest('lyrics:refresh', { playId: null }, context).ok).toBe(false);
    expect(validateIpcRequest('settings:patch', { lrcStatusBar: true }, context).ok).toBe(false);
  }
});
