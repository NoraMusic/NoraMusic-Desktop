import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { CatalogSearchState, LibrarySnapshot, MusicSourceDTO, PlayerSnapshot, TrackSummary } from '../src/shared';
import { LUOXUE_SOURCE_ID } from '../src/main/plugin/sourcePackage';
import { EXAMPLES, installPluginFixtures, installSourceFixture, pluginRunnerPids, type Smoke } from './smoke-plugins';

interface Resources {
  leases: number;
  resolutions: number;
  subscriptions: number;
  windows: number;
}

export async function soakDesktop(smoke: Smoke, minutes: number, resources: () => Resources): Promise<void> {
  const { invoke, until, read, audio } = smoke;
  await installPluginFixtures(smoke);
  const library = await invoke<LibrarySnapshot>('library:importLocalFolder');
  const local = library.local.tracks.find(({ title }) => title === '本地测试');
  assert(local);
  const sessions = 'com.noramusic.examples.sessions';
  await installSourceFixture(smoke, LUOXUE_SOURCE_ID, '1.1.0');
  await invoke('plugins:setEnabled', { pluginId: LUOXUE_SOURCE_ID, enabled: true });
  const source = await invoke<MusicSourceDTO>('sources:importFromUrl', { url: `${EXAMPLES}/lx/nora-sample-alternate.js` });
  await invoke('plugins:setEnabled', { pluginId: LUOXUE_SOURCE_ID, enabled: false });
  const initial = resources();
  let cycles = 0;
  let nextReport = 0;
  const started = performance.now();
  const end = started + minutes * 60_000;
  do {
    const playing = await play(local);
    assert.equal((await read()).lyrics.lines[0]?.text, '开头');
    assert.equal(resources().leases, 1);
    await invoke('plugins:setEnabled', { pluginId: sessions, enabled: false });
    await until(async () => pluginRunnerPids().length <= 1);
    assert.equal((await read()).player.playId, playing.playId);
    assert.equal((await read()).player.status, 'playing');
    const isolated = await search();
    assert.equal(isolated.providers.length, 1);
    await invoke('plugins:setEnabled', { pluginId: sessions, enabled: true });
    const catalog = await search();
    assert.equal(catalog.partialError, null);
    assert.equal(catalog.providers.length, 2);
    const remote = catalog.items.find(({ providerId }) => providerId === sessions);
    assert(remote);

    await invoke('plugins:setEnabled', { pluginId: LUOXUE_SOURCE_ID, enabled: true });
    await invoke('sources:activate', { sourceId: source.id });
    await play(remote);
    assert.equal(resources().leases, 1);
    assert.equal(resources().resolutions, 0);
    assert(pluginRunnerPids().length <= 3);
    await invoke('window:toggleMiniMode', { open: true });
    await invoke('window:toggleDesktopLyric', { open: true });
    await invoke('window:setDesktopLyricLocked', { locked: true });
    await invoke('window:setDesktopLyricLocked', { locked: false });
    await invoke('window:toggleDesktopLyric', { open: false });
    await invoke('window:showMain');
    await invoke('sources:deactivate');
    await invoke('plugins:setEnabled', { pluginId: LUOXUE_SOURCE_ID, enabled: false });
    await until(async () => (await read()).player.status === 'paused' && !audio.webContents.isCurrentlyAudible());
    await until(async () => pluginRunnerPids().length <= 2);
    const after = resources();
    assert.equal(after.leases, 0);
    assert.equal(after.resolutions, 0);
    assert.equal(after.subscriptions, initial.subscriptions);
    assert(after.windows <= initial.windows + 2);

    cycles++;
    const now = performance.now();
    if (now >= nextReport || now >= end) {
      console.log(`SOAK ${cycles} cycles in ${Math.round((now - started) / 1000)}s, ${pluginRunnerPids().length} runners, ${after.leases} retained media leases, ${after.subscriptions} subscriptions`);
      nextReport = now + 60_000;
    }
    if (now < end) await delay(Math.min(16_000, end - now));
  } while (performance.now() < end);
  console.log(`PASS ${cycles} cycles of playback, lyrics, catalog enable/disable, and LX media cleanup`);

  function search() {
    return invoke<CatalogSearchState>('catalog:search', { query: 'Nora', scope: { kind: 'all' }, requestId: randomUUID(), cursor: null });
  }

  async function play(track: TrackSummary) {
    const playing = await invoke<PlayerSnapshot>('player:playTrack', { key: track.key });
    await until(async () => {
      const { player } = await read();
      assert(!player.error, player.error?.message);
      return player.playId === playing.playId && player.status === 'playing' && audio.webContents.isCurrentlyAudible();
    });
    return playing;
  }
}
