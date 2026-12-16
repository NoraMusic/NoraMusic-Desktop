import assert from 'node:assert/strict';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { app, BrowserWindow, Menu, screen } from 'electron';
import { trackKeyToId, type LibrarySnapshot, type PlayerSnapshot, type PlaylistSummary, type Result, type StorageSnapshot, type TrackSummary } from '../src/shared';
import type { LibraryService } from '../src/main/library/libraryService';
import type { PlaybackCoordinator } from '../src/main/playback/playbackCoordinator';
import type { HostBootstrapSnapshot as BootstrapSnapshot } from '../src/main/contracts/plugin';
import { DesktopHost, registerDesktopSchemes } from '../src/main/desktopHost';
import { readPublisher } from '../src/main/plugin/artifact';
import type { DesktopRuntime } from '../src/main/runtime/desktopRuntime';
import type { SourceEpochController } from '../src/main/playback/sourceEpoch';
import { boundedBody, NetworkBroker } from '../src/main/plugin/network';
import { installPluginFixtures, restorePlugins, smokePlugins, SmokePluginNetwork } from './smoke-plugins';
import { OfficialStoreFixtureNetwork, OfficialStoreLiveNetwork, smokeOfficialStore } from './smoke-official-store';
import { soakDesktop } from './smoke-soak';

declare const NORA_SMOKE_OFFICIAL_PUBLISHERS: Array<Parameters<typeof readPublisher>[0]>;

const profile = process.env.NORA_SMOKE_PROFILE!;
const library = join(profile, '样本音乐');
const fileIdPath = join(profile, 'track-id.txt');
const resultPath = join(profile, 'library-state.json');
const relocatedTitle = `已重定位-${basename(profile)}`;
const restoring = process.argv.includes('--restore-smoke');
const officialPreview = process.argv.includes('--official-store-preview');
const officialRestore = process.argv.includes('--restore-official-store');
const officialLive = process.argv.includes('--live-official-store');
const preparingPerformance = process.argv.includes('--prepare-performance');
const desktopLyric = process.argv.includes('--desktop-lyric');
const audioCache = process.argv.includes('--audio-cache');
const soakMinutes = Number(process.argv.find((arg) => arg.startsWith('--soak-minutes='))?.split('=')[1] ?? 0);
const pluginFixtures = process.env.NORA_SMOKE_FIXTURES!;
const desktopRoot = process.env.NORA_SMOKE_DESKTOP!;
app.setPath('userData', profile);
registerDesktopSchemes();

const deadline = setTimeout(() => {
  console.error('NoraMusic desktop smoke test timed out');
  app.exit(1);
}, 65_000 + soakMinutes * 60_000);

void app.whenReady().then(async () => {
  if (process.argv.includes('--live-https')) {
    await verifyProductionHttps();
    clearTimeout(deadline);
    app.exit(0);
    return;
  }
  Menu.setApplicationMenu(null);
  await mkdir(library, { recursive: true });
  const dataDir = join(profile, 'desktop');
  if (!officialPreview && !officialRestore && !officialLive) {
    if (!desktopLyric && !audioCache) {
      const pluginDir = join(dataDir, 'plugins');
      await mkdir(pluginDir, { recursive: true });
      await writeFile(join(pluginDir, 'trusted-publishers.json'), await readFile(join(pluginFixtures, 'trusted-publishers.json')));
    }
    if (!restoring) {
      await writeFile(join(library, '本地测试.wav'), testTone());
      await writeFile(join(library, '本地测试.lrc'), '[00:00.50]开头\n[00:04.50]跳转');
    }
  }
  const preview = officialPreview || officialRestore ? new OfficialStoreFixtureNetwork(pluginFixtures) : undefined;
  if (preview && officialRestore) preview.listOffline = true;
  const fixtureNetwork = preview ?? new SmokePluginNetwork(pluginFixtures);
  const live = officialLive ? new OfficialStoreLiveNetwork() : undefined;
  const publishers = preview || live ? NORA_SMOKE_OFFICIAL_PUBLISHERS.map(readPublisher) : undefined;
  const dialog = {
    pickFolder: async () => library,
    pickFile: async () => fixtureNetwork.selectedFile,
  };
  const host = new DesktopHost(desktopRoot, dataDir, dialog, false, live ?? fixtureNetwork, publishers, {
    cache: join(profile, 'test-cache'), download: join(profile, 'test-downloads'),
  });
  try {
    await host.start();
    const main = BrowserWindow.getAllWindows().find((window) => window.getBounds().width > 720)!;
    const renderer = main.webContents;
    if (renderer.isLoadingMainFrame()) await new Promise<void>((done) => renderer.once('did-finish-load', done));
    const call = <T>(channel: string, payload?: unknown): Promise<Result<T>> =>
      renderer.executeJavaScript(
        `window.noraDesktop.invoke(${JSON.stringify(channel)}, ${JSON.stringify(payload)})`,
      );
    const invoke = async <T>(channel: string, payload?: unknown): Promise<T> => {
      const result = await call<T>(channel, payload);
      assert(result.ok, result.ok ? undefined : `${channel}: ${result.error.code} ${result.error.message}`);
      return result.data;
    };
    const read = () => invoke<BootstrapSnapshot>('app:bootstrap');
    const audio = BrowserWindow.getAllWindows().find((window) => window.webContents.getURL().startsWith('app://audio/'))
      ?? BrowserWindow.getAllWindows().find((window) => window.getBounds().width === 1)!;
    const verify = { invoke, call, renderer, audio, network: fixtureNetwork, read, until };
    await until(async () => await renderer.executeJavaScript('document.querySelector(".app-desktop-root") !== null'), 'React window mount');

    if (audioCache) {
      const { library, playback } = host as unknown as { library: LibraryService; playback: PlaybackCoordinator };
      const key = { kind: 'remote', platform: 'wy', trackId: '987654321' } as const;
      const tone = testTone();
      const ranges: Array<string | undefined> = [];
      let resolutions = 0;
      playback.setResolver(async () => {
        resolutions++;
        if (restoring) throw new Error('Offline');
        return { quality: 'flac', media: { kind: 'remote', sourceId: 'fixture', open: async ({ method, range }) => {
          if (method === 'GET') ranges.push(range);
          const match = /^bytes=(\d+)-(\d*)$/.exec(range ?? '');
          const start = Number(match?.[1] ?? 0);
          const end = Math.min(tone.length - 1, Number(match?.[2] || tone.length - 1));
          const headers = new Headers({ 'Content-Type': 'audio/wav', 'Accept-Ranges': 'bytes', 'Content-Length': String(end - start + 1) });
          if (range) headers.set('Content-Range', `bytes ${start}-${end}/${tone.length}`);
          return new Response(method === 'HEAD' ? null : tone.subarray(start, end + 1), { status: range ? 206 : 200, headers });
        } } };
      });
      const cached = () => invoke<StorageSnapshot>('storage:read');
      const playing = async () => {
        const { player } = await read();
        assert.equal(player.error, null);
        return player.status === 'playing' && player.positionMs > 200;
      };
      await invoke('player:setVolume', { volume: 0 });
      if (!restoring) {
        await library.rememberRemote([{ track: { key, id: trackKeyToId(key), title: 'Cache test', artistText: 'Test',
          artists: ['Test'], durationMs: 8000, artwork: { kind: 'asset', url: '/placeholder.svg' } } }]);
        await invoke('player:playTrack', { key });
        await until(playing, 'stream playback');
        await until(async () => (await cached()).cacheBytes === tone.length, 'complete cached audio');
        assert.equal(resolutions, 1);
        assert.deepEqual(ranges, ['bytes=0-']);
        await invoke('player:pause');
        console.log('PASS one Chromium Range GET populates the audio cache');
      } else {
        assert.equal((await cached()).cacheBytes, tone.length);
        await invoke('player:resume');
        await until(playing, 'offline playback after restart');
        const state = await invoke<StorageSnapshot>('storage:clearCache', {});
        assert.equal(state.pendingCacheBytes, tone.length);
        const { player } = await read();
        await invoke('player:seek', { playId: player.playId, positionMs: 4200 });
        await until(async () => (await read()).player.positionMs >= 4200, 'seeking while clearing cache');
        assert.equal(resolutions, 0);
        playback.interrupt();
        await until(async () => (await cached()).cacheBytes === 0, 'deferred removal');
        console.log('PASS SQLite restart, offline resume, seek during clear, and removal on release');
      }
    } else if (desktopLyric) {
      const library = await invoke<LibrarySnapshot>('library:importLocalFolder');
      const track = library.local.tracks.find(({ title }) => title === '本地测试');
      assert(track);
      await invoke('player:setVolume', { volume: 0 });
      await invoke('player:playTrack', { key: track.key });
      await until(async () => (await read()).lyrics.lines.length > 0, 'local lyric timeline');
      await invoke('player:pause');
      await verifyDesktopLyric(main, read, invoke);
    } else if (preview || live) {
      await smokeOfficialStore({
        ...verify, audible: async () => audio.webContents.isCurrentlyAudible(),
      }, { preview, restarting: officialRestore });
    } else if (soakMinutes > 0) {
      // Counts are read only by the test app, keeping the production IPC surface unchanged.
      type Probe = {
        media: { leases: Map<string, unknown> };
        runtime: Pick<DesktopRuntime, 'topics'>;
        sources: { epoch: SourceEpochController };
      };
      const probe = host as unknown as Probe;
      await soakDesktop(verify, soakMinutes, () => ({
        leases: probe.media.leases.size,
        resolutions: probe.sources.epoch.pendingCount(),
        subscriptions: probe.runtime.topics.listenerCount(),
        windows: BrowserWindow.getAllWindows().length,
      }));
    } else if (preparingPerformance) {
      await installPluginFixtures(verify);
      const fixture = testTone(2);
      for (let from = 1; from < 3000; from += 32) {
        const paths = Array.from({ length: Math.min(32, 3000 - from) },
          (_, index) => join(library, `${String(from + index).padStart(4, '0')}.wav`));
        await Promise.all(paths.map((path) => writeFile(path, fixture)));
      }
      const state = await invoke<LibrarySnapshot>('library:importLocalFolder');
      assert.equal(state.local.tracks.length, 3000);
      console.log('Prepared a temporary library with 3,000 local tracks and two enabled catalog plugins');
    } else if (restoring) {
      const snapshot = await read();
      const saved = JSON.parse(await readFile(resultPath, 'utf8'));
      assert.equal(snapshot.player.status, 'paused');
      assert.equal(snapshot.player.track?.title, relocatedTitle);
      assert.equal(snapshot.player.track?.id, await readFile(fileIdPath, 'utf8'));
      assert(snapshot.player.positionMs >= 4000);
      assert.equal(snapshot.settings.themeMode, 'dark');
      assert.equal(snapshot.library.favoriteTrackIds[0], snapshot.player.track?.id);
      assert.equal(snapshot.library.local.tracks.length, saved.trackCount);
      assert.equal(snapshot.library.playlists.find(({ id }) => id === saved.playlistId)?.trackCount, 1);
      assert.equal(snapshot.queue.upcoming[0]?.track.id, snapshot.player.track?.id);
      assert.equal(snapshot.lyrics.lines[1]?.text, '跳转');
      await invoke('player:resume');
      await until(async () => (await read()).player.status === 'playing');
      assert((await read()).player.positionMs >= 4000);
      console.log('PASS real Electron restart, SQLite state, lyrics and resume from saved position');
      await restorePlugins(verify);
    } else {
      // These plugin checks exercise fresh source requests and consent, independently of offline playback.
      await invoke('settings:patch', { autoCache: false });
      await smokePlugins(verify);
      const snapshot = await invoke<LibrarySnapshot>('library:importLocalFolder');
      const track = snapshot.local.tracks.find(({ title }) => title === '本地测试');
      assert(track?.key.kind === 'local');
      const imported = await invoke<LibrarySnapshot>('library:importLocalFolder');
      assert.deepEqual(imported.local.tracks.map(({ id }) => id).sort(), snapshot.local.tracks.map(({ id }) => id).sort());
      for (const file of snapshot.local.tracks.filter(({ id }) => id !== track.id)) await verifyLocal(file);
      if (snapshot.local.tracks.length === 4) console.log('PASS offline MP3, AAC/M4A and FLAC audible playback');
      const moved = join(profile, '迁移后.wav');
      const original = join(library, '本地测试.wav');
      await rename(original, moved);
      const missing = await call('player:playTrack', { key: track.key });
      assert(!missing.ok);
      assert.equal(missing.error.code, 'LOCAL_FILE_MISSING');
      const relinked = join(library, `${relocatedTitle}.wav`);
      await rename(moved, relinked);
      await rename(join(library, '本地测试.lrc'), join(library, `${relocatedTitle}.lrc`));
      fixtureNetwork.selectedFile = relinked;
      const relocated = await invoke<LibrarySnapshot>('library:relocateLocalFile', { fileId: track.key.fileId });
      const current = relocated.local.tracks.find(({ id }) => id === track.id);
      assert(current && !current.localFileMissing);
      const playlistFile = join(profile, '导入歌单.m3u8');
      await writeFile(playlistFile, `#EXTM3U\n${relinked}\nmissing.flac\n`);
      fixtureNetwork.selectedFile = playlistFile;
      const fileImport = await invoke<{ playlist: PlaylistSummary; unmatched: number }>('library:importPlaylist');
      assert.deepEqual(fileImport.playlist.trackIds, [track.id]);
      assert.equal(fileImport.unmatched, 1);
      await invoke('library:setFavorite', { key: track.key, favorite: true });
      const playlist = await invoke<PlaylistSummary>('library:createPlaylist', { name: '测试收藏歌单' });
      await invoke('library:addToPlaylist', { playlistId: playlist.id, key: track.key });
      await invoke('settings:patch', { themeMode: 'dark' });
      await verifyLocal(current);
      await invoke('queue:enqueueNext', { key: track.key });
      const { player } = await read();
      assert.equal(player.seekable, true);
      await invoke('player:seek', { playId: player.playId, positionMs: 4200 });
      await until(async () => (await read()).player.positionMs >= 4200);
      await verifyAudioCrash(verify);
      await invoke('window:toggleMiniMode', { open: true });
      await invoke('window:showMain');
      assert.equal((await read()).windowState.miniMode, false);
      await invoke('window:toggleDesktopLyric', { open: true });
      await invoke('window:setDesktopLyricLocked', { locked: true });
      assert.equal((await read()).windowState.desktopLyricLocked, true);
      await invoke('window:setDesktopLyricLocked', { locked: false });
      await invoke('window:toggleDesktopLyric', { open: false });
      await invoke('player:pause');
      assert.equal((await read()).player.status, 'paused');
      await writeFile(fileIdPath, track.id);
      await writeFile(resultPath, JSON.stringify({ trackCount: snapshot.local.tracks.length, playlistId: playlist.id, relocatedTitle }));
      console.log('PASS real Electron directory import, deduplication, relocation, audible playback, seek, favorites, playlist, queue and window switch');
    }
    async function verifyLocal(track: TrackSummary): Promise<void> {
      await invoke<PlayerSnapshot>('player:playTrack', { key: track.key });
      await until(async () => {
        const { player } = await read();
        if (player.error) throw new Error(`Local ${track.title}: ${player.error.message}`);
        return player.track?.id === track.id && player.status === 'playing' && player.positionMs > 250
          && audio.webContents.isCurrentlyAudible();
      });
    }
  } finally {
    await host.stop();
  }
  clearTimeout(deadline);
  app.exit(0);
}).catch((error) => {
  clearTimeout(deadline);
  console.error(error);
  app.exit(1);
});

async function until(predicate: () => Promise<boolean>, expected = 'desktop behavior', timeoutMs = 8_000): Promise<void> {
  const untilMs = Date.now() + timeoutMs;
  while (Date.now() < untilMs) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  throw new Error(`Timed out waiting for ${expected}`);
}

async function verifyDesktopLyric(
  main: BrowserWindow,
  read: () => Promise<BootstrapSnapshot>,
  invoke: (channel: string, payload?: unknown) => Promise<unknown>,
): Promise<void> {
  const renderer = main.webContents;
  await renderer.executeJavaScript('document.querySelector("#nav-settings").click()');
  await until(() => renderer.executeJavaScript('!!document.querySelector(".set-nav")'), 'settings navigation');
  await renderer.executeJavaScript(`
    [...document.querySelectorAll('.set-nav button')].find((button) => button.textContent.trim() === '歌词').click()
  `);
  const lyricSwitch = '[role="switch"][aria-label="开启桌面歌词"]';
  await until(() => renderer.executeJavaScript(`!!document.querySelector('${lyricSwitch}')`), 'lyric settings');
  await renderer.executeJavaScript(`document.querySelector('${lyricSwitch}').click()`);
  await until(() => renderer.executeJavaScript(`document.querySelector('${lyricSwitch}').getAttribute('aria-checked') === 'true'`), 'lyric switch on');
  assert.equal(await renderer.executeJavaScript('document.querySelectorAll("#desktop-lyric").length'), 0);
  assert(await renderer.executeJavaScript('!!document.querySelector(".lrc-preview-stage")'));

  const lyricWindows = () => BrowserWindow.getAllWindows()
    .filter((win) => win.webContents.getURL().endsWith('?role=lyric'));
  await until(async () => lyricWindows().length > 0, 'standalone lyric navigation');
  const [lyric, duplicate] = lyricWindows();
  assert(lyric && !duplicate, 'Expected exactly one standalone lyric window');
  assert(lyric.isAlwaysOnTop());
  const workArea = screen.getDisplayMatching(main.getBounds()).workArea;
  const bounds = lyric.getBounds();
  assert(bounds.y + bounds.height <= workArea.y + workArea.height);
  assert(bounds.y + bounds.height / 2 > workArea.y + workArea.height / 2);
  const view = lyric.webContents;
  await until(() => view.executeJavaScript('!!document.querySelector(".dl-main")'), 'standalone lyric render');
  for (const themeMode of ['light', 'dark'] as const) {
    await invoke('settings:patch', { themeMode });
    await until(() => view.executeJavaScript(`document.documentElement.dataset.theme === '${themeMode}'`), `${themeMode} lyric theme`);
    const corner = await lyric.capturePage({ x: 0, y: 0, width: 8, height: 8 }, { stayHidden: true });
    assert(!corner.isEmpty(), 'Expected a captured lyric frame');
    assert(corner.toBitmap().every((byte, index) => index % 4 !== 3 || byte === 0), `${themeMode} lyric window should have a transparent corner`);
  }

  await invoke('settings:patch', { lrcColor: '#335577', lrcWeight: '800', lrcAlwaysSongInfo: false });
  await renderer.executeJavaScript(`
    [...document.querySelectorAll('.set-card button')].find((button) => button.textContent.trim() === '应用到桌面歌词').click()
  `);
  await until(() => view.executeJavaScript(`
    getComputedStyle(document.querySelector('.dl-main')).color === 'rgb(51, 85, 119)'
      && getComputedStyle(document.querySelector('.dl-main')).fontWeight === '800'
      && !document.querySelector('.dl-song-info')
  `), 'custom style in the standalone lyric window');

  await view.executeJavaScript(`document.querySelector('[aria-label="锁定桌面歌词"]').click()`);
  await until(async () => (await read()).windowState.desktopLyricLocked, 'lyric lock');
  await until(() => renderer.executeJavaScript('document.querySelector("#pb-dlyric").getAttribute("aria-label") === "解锁桌面歌词"'), 'playback dock unlock button');
  await renderer.executeJavaScript('document.querySelector("#pb-dlyric").click()');
  await until(async () => !(await read()).windowState.desktopLyricLocked, 'lyric unlock from the playback dock');
  assert((await read()).windowState.desktopLyricVisible);
  await renderer.executeJavaScript(`document.querySelector('${lyricSwitch}').click()`);
  await until(async () => !(await read()).windowState.desktopLyricVisible, 'lyric switch off');
  console.log('PASS standalone desktop lyrics, transparent light and dark windows, applied style and dock unlock');
}

async function verifyAudioCrash({ audio, read, invoke }: Pick<Parameters<typeof smokePlugins>[0], 'audio' | 'read' | 'invoke'>) {
  const before = await read();
  const oldId = audio.webContents.id;
  const oldPid = audio.webContents.getOSProcessId();
  audio.webContents.forcefullyCrashRenderer();
  await until(async () => audio.isDestroyed() && (await read()).player.status === 'paused', 'audio renderer crash recovery');
  const paused = await read();
  assert.equal(paused.player.playId, before.player.playId);
  assert.equal(paused.player.track?.id, before.player.track?.id);
  assert(paused.player.positionMs >= before.player.positionMs);
  assert.equal(paused.player.seekable, false);
  assert.deepEqual(paused.queue, before.queue);

  await invoke('player:resume');
  await until(async () => {
    const { player } = await read();
    if (player.status !== 'playing' || player.playId !== before.player.playId) return false;
    assert(player.positionMs >= paused.player.positionMs, 'The replacement renderer must start at the saved position');
    const replacement = BrowserWindow.getAllWindows().find((win) => win.webContents.getURL().startsWith('app://audio/'));
    return !!replacement && replacement.webContents.id !== oldId && replacement.webContents.getOSProcessId() !== oldPid
      && replacement.webContents.isCurrentlyAudible();
  }, 'playback from a replacement audio renderer');
  console.log('PASS crashing the audio renderer preserves the position and queue, and resume plays from a new process');
}

async function verifyProductionHttps(): Promise<void> {
  const origin = 'https://raw.githubusercontent.com';
  const network = new NetworkBroker();
  const response = await network.request({
    url: `${origin}/nodejs/node/v22.12.0/LICENSE`,
    signal: AbortSignal.timeout(8000),
    headers: { range: 'bytes=0-127' },
    authorize: (actual) => assert.equal(actual, origin),
  });
  assert.equal(response.status, 206);
  assert.match(response.headers.get('content-range') ?? '', /^bytes 0-127\/\d+$/);
  assert.equal((await boundedBody(response, 128)).length, 128);
  console.log('PASS production HTTPS broker connects to a public origin and preserves an actual upstream Range response');
}

function testTone(seconds = 8): Buffer {
  const rate = 16_000;
  const samples = seconds * rate;
  const pcm = Buffer.alloc(44 + samples * 2);
  pcm.write('RIFF', 0);
  pcm.writeUInt32LE(pcm.length - 8, 4);
  pcm.write('WAVEfmt ', 8);
  pcm.writeUInt32LE(16, 16);
  pcm.writeUInt16LE(1, 20);
  pcm.writeUInt16LE(1, 22);
  pcm.writeUInt32LE(rate, 24);
  pcm.writeUInt32LE(rate * 2, 28);
  pcm.writeUInt16LE(2, 32);
  pcm.writeUInt16LE(16, 34);
  pcm.write('data', 36);
  pcm.writeUInt32LE(samples * 2, 40);
  for (let index = 0; index < samples; index++) pcm.writeInt16LE(Math.round(2300 * Math.sin(2 * Math.PI * 440 * index / rate)), 44 + index * 2);
  return pcm;
}
