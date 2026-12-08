import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFile, rm, stat } from 'node:fs/promises';
import { cpus, release, totalmem } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

export async function smokePackaged(executable, profile, windowsMedia) {
  const marker = `重启验收-${Date.now()}`;
  const sqliteFile = join(profile, 'desktop', 'library.sqlite');
  // Exercise the packaged migration with a populated, compatible version-zero profile.
  withDatabase(sqliteFile, (db) => db.exec('PRAGMA user_version = 0'));
  let state;
  await withPackaged(executable, profile, async ({ invoke, snapshot }) => {
    const { playlistId, relocatedTitle } = JSON.parse(await readFile(join(profile, 'library-state.json'), 'utf8'));
    assert.equal(snapshot.player.track?.title, relocatedTitle);
    assert.equal(snapshot.player.status, 'paused');
    assert(snapshot.player.positionMs >= 4000);
    assert.equal(snapshot.library.favoriteTrackIds[0], snapshot.player.track.id);
    assert(snapshot.sources.activeSourceId);
    assert.equal(snapshot.sources.lxImporter?.state, 'ready');
    assert(snapshot.sources.sources.every(({ originType }) => originType === 'file' || originType === 'url'));
    withDatabase(`${sqliteFile}.before-v1.sqlite`, (db) => {
      assert.equal(db.prepare('PRAGMA user_version').get().user_version, 0);
      const row = db.prepare("SELECT body FROM documents WHERE namespace = 'playlist' AND item = ?").get(playlistId);
      assert.deepEqual(JSON.parse(row.body).trackIds, [snapshot.player.track.id]);
    }, { readOnly: true });

    const studio = 'com.noramusic.examples.studio';
    await poll(async () => (await invoke('plugins:list')).plugins.some(({ id, state }) => id === studio && state === 'ready'), 'packaged plugin runner');
    const query = await invoke('catalog:search', { requestId: 'packaged-search', scope: { kind: 'plugin', pluginId: studio }, query: 'Nora', cursor: null });
    assert.equal(query.items.length, 2);
    assert.equal(query.items[0].album, '合成音频 · 初版');
    if (windowsMedia) await invoke('player:setMode', { mode: 'repeatOne' });
    await invoke('player:resume');
    await poll(async () => {
      const { player } = await invoke('app:bootstrap');
      assert(!player.error, player.error?.message);
      return player.status === 'playing' && player.positionMs > snapshot.player.positionMs;
    }, 'packaged audio advancing');
    if (windowsMedia) await verifyWindowsMedia(invoke, relocatedTitle);
    await invoke('player:pause');
    const playlist = await invoke('library:createPlaylist', { name: marker });
    await invoke('library:addToPlaylist', { playlistId: playlist.id, key: snapshot.player.track.key });
    assert((await stat(join(profile, 'desktop', 'library.sqlite-wal'))).size > 32, 'Expected committed SQLite WAL frames before the forced exit');
    state = { playlistId: playlist.id, trackId: snapshot.player.track.id, activeSourceId: snapshot.sources.activeSourceId };
  }, { forceQuit: true });
  await withPackaged(executable, profile, async ({ invoke, snapshot }) => {
    assert.equal(snapshot.player.status, 'paused');
    assert.equal(snapshot.player.track?.id, state.trackId);
    assert.equal(snapshot.sources.activeSourceId, state.activeSourceId);
    assert(snapshot.library.favoriteTrackIds.includes(state.trackId));
    const detail = await invoke('library:getPlaylistDetail', { playlistId: state.playlistId });
    assert.equal(detail.playlist.name, marker);
    assert.deepEqual(detail.tracks.map(({ id }) => id), [state.trackId]);
    assert(snapshot.plugins.plugins.some(({ id, installed, version }) =>
      id === 'com.noramusic.examples.studio' && installed && version === '1.0.0'));
  });
  console.log('PASS packaged migration keeps a readable backup of a populated version-zero profile');
  console.log('PASS forced exit and SQLite WAL recovery preserve the playlist, favorites, installed version and active LX');
  console.log('PASS packaged Electron launch, local playback, restored SQLite, QuickJS search and clean exit');
}

function withDatabase(path, read, options = {}) {
  const db = new DatabaseSync(path, options);
  try { return read(db); }
  finally { db.close(); }
}

export async function measurePackaged(executable, profile) {
  const startup = [];
  const localSwitch = [];
  let screen;
  for (let run = 0; run < 10; run++) {
    await withPackaged(executable, profile, async ({ page, snapshot, startupMs }) => {
      assert.equal(snapshot.library.local.tracks.length, 3000);
      assert.equal(snapshot.plugins.plugins.filter(({ installed, desiredEnabled }) => installed && desiredEnabled).length, 2);
      startup.push(startupMs);
      if (run !== 9) return;
      screen = await page.evaluate('({ width: screen.width, height: screen.height, scale: devicePixelRatio })');
      for (const { id, key } of snapshot.library.local.tracks.slice(0, 20)) {
        const ms = await page.evaluate(`(async () => {
          const started = performance.now();
          let stop;
          let timeout;
          try {
            return await new Promise((resolve, reject) => {
              timeout = setTimeout(() => reject(Error('Local playback did not start')), 5000);
              stop = window.noraDesktop.subscribe('player.changed', (state) => {
                if (state.track?.id !== ${JSON.stringify(id)}) return;
                if (state.status === 'playing') resolve(performance.now() - started);
                else if (state.status === 'error') reject(Error(state.error?.message));
              });
              window.noraDesktop.invoke('player:playTrack', { key: ${JSON.stringify(key)} }).then(
                (result) => { if (!result.ok) reject(Error(result.error.message)); }, reject,
              );
            });
          } finally {
            clearTimeout(timeout);
            stop?.();
          }
        })()`);
        assert(Number.isFinite(ms) && ms >= 0, 'Missing playback duration');
        localSwitch.push(Math.round(ms));
      }
    });
  }
  const p95 = (observations) => observations.slice().sort((a, b) => a - b)[Math.ceil(observations.length * 0.95) - 1];
  const startupP95 = p95(startup);
  const localSwitchP95 = p95(localSwitch);
  console.log(JSON.stringify({
    platform: process.platform, architecture: process.arch, release: release(), cpu: cpus()[0]?.model.trim(),
    memoryGiB: Math.round(totalmem() / 1024 ** 3), screen, startupMs: startup, startupP95,
    localSwitchMs: localSwitch, localSwitchP95,
  }));
  assert(startupP95 <= 4000, `Main window startup p95 was ${startupP95} ms`);
  assert(localSwitchP95 <= 500, `Local switch p95 was ${localSwitchP95} ms`);
}

export async function withPackaged(executable, profile, verify, { forceQuit = false, useDefaultProfile = false } = {}) {
  const portFile = join(profile, 'DevToolsActivePort');
  await rm(portFile, { force: true });
  const launchedAt = performance.now();
  const child = spawn(executable, [
    ...(useDefaultProfile ? [] : [`--user-data-dir=${profile}`]),
    '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1',
  ], { stdio: 'inherit', windowsHide: true });
  const exited = new Promise((resolve) => {
    child.once('error', (error) => resolve({ error }));
    child.once('close', (code, signal) => resolve({ code, signal }));
  });
  let page;
  try {
    await Promise.race([openAndVerify(), exited.then(({ code, error }) => { throw error ?? Error(`Packaged app exited (${code})`); })]);
    if (forceQuit) assert(child.kill('SIGKILL'), 'Could not terminate the test process');
    const result = await Promise.race([exited, delay(8_000, {}, { ref: false })]);
    if (forceQuit) assert.equal(result.signal, 'SIGKILL', 'The packaged application should terminate without graceful shutdown');
    else assert.equal(result.code, 0, 'The packaged application should stop cleanly');
  } finally {
    page?.close();
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await exited;
  }

  async function openAndVerify() {
    const port = await poll(async () => {
      const file = await readFile(portFile, 'utf8').catch(() => '');
      return /^\d{1,5}$/.test(file.split('\n')[0]) ? file.split('\n')[0] : undefined;
    }, 'packaged DevTools port');
    const url = await poll(async () => {
      try {
        const result = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1500) }).then((response) => response.json());
        return result.find((target) => target.type === 'page' && target.url.startsWith('app://noramusic/index.html'))?.webSocketDebuggerUrl;
      } catch {
        return undefined;
      }
    }, 'packaged main window');
    const socketUrl = new URL(url);
    assert.equal(socketUrl.host, `127.0.0.1:${port}`);
    page = await connect(url);
    const invoke = async (channel, input) => {
      const expr = `window.noraDesktop.invoke(${JSON.stringify(channel)}, ${JSON.stringify(input)})`;
      const result = await page.evaluate(expr);
      assert(result.ok, result.error?.message);
      return result.data;
    };
    await poll(() => page.evaluate(`!!window.noraDesktop && !!document.querySelector(".app-desktop-root")
      && !document.querySelector("#launch-splash.playing")`), 'packaged React window');
    const snapshot = await invoke('app:bootstrap');
    const startupMs = Math.round(performance.now() - launchedAt);
    await verify({ page, invoke, snapshot, startupMs });
    if (forceQuit) return;
    await invoke('settings:patch', { minimizeToTray: false });
    // Quitting can tear down the target before CDP receives the final IPC reply.
    void invoke('window:close').catch(() => {});
  }
}

async function verifyWindowsMedia(invoke, title) {
  const readPlayer = async () => (await invoke('app:bootstrap')).player;
  const initial = await readPlayer();
  await invoke('player:seek', { playId: initial.playId, positionMs: 0 });
  await invoke('settings:patch', { minimizeToTray: true });
  const close = await invoke('window:close');
  assert.equal(close.hiddenToTray, true, 'Windows should keep playback alive in the tray');

  await sendMediaCommand('Pause', title);
  await poll(async () => (await readPlayer()).status === 'paused', 'Windows media pause');
  await sendMediaCommand('Play', title);
  await poll(async () => (await readPlayer()).status === 'playing', 'Windows media resume');
  const { player, queue } = await invoke('app:bootstrap');
  await sendMediaCommand('Next', title);
  await poll(async () => {
    const after = await invoke('app:bootstrap');
    return after.player.playId !== player.playId && after.queue.upcoming.length === queue.upcoming.length - 1
      && after.player.status === 'playing';
  }, 'Windows media next consuming the queue');
  await invoke('window:showMain');
  console.log('PASS Windows native media session pause, resume and next in the shared queue while in the tray');
}

async function sendMediaCommand(action, title) {
  const script = fileURLToPath(new URL('./smoke-win-media.ps1', import.meta.url));
  const executable = join(process.env.WINDIR ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const source = await readFile(script, 'utf8');
  const command = `& {\n${source}\n} -Action $env:NORA_MEDIA_SMOKE_ACTION -TrackTitle $env:NORA_MEDIA_SMOKE_TITLE`;
  await new Promise((resolve, reject) => {
    const helper = spawn(executable, [
      '-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(command, 'utf16le').toString('base64'),
    ], {
      env: { ...process.env, NORA_MEDIA_SMOKE_ACTION: action, NORA_MEDIA_SMOKE_TITLE: title },
      stdio: 'inherit', windowsHide: true, timeout: 10_000,
    });
    helper.once('error', reject);
    helper.once('close', (code) => code === 0 ? resolve() : reject(Error(`Windows media ${action} failed (${code})`)));
  });
}

async function poll(read, label) {
  const end = Date.now() + 12_000;
  while (Date.now() < end) {
    const value = await read();
    if (value) return value;
    await delay(40);
  }
  throw Error(`Timed out waiting for ${label}`);
}

async function connect(url) {
  const socket = new WebSocket(url);
  const closed = new Promise((resolve) => socket.addEventListener('close', resolve, { once: true }));
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', () => reject(Error('Could not open packaged DevTools socket')), { once: true });
  });
  let sequence = 0;
  return {
    close: () => socket.close(),
    async evaluate(expression) {
      const id = ++sequence;
      const response = await Promise.race([closed.then(() => { throw Error('Packaged DevTools socket closed'); }), new Promise((resolve, reject) => {
        const timeout = setTimeout(() => { cleanup(); reject(Error('Packaged CDP request timed out')); }, 6000);
        const cleanup = () => { clearTimeout(timeout); socket.removeEventListener('message', receive); };
        const receive = ({ data }) => {
          const message = JSON.parse(data);
          if (message.id !== id) return;
          cleanup();
          if (message.error || message.result?.exceptionDetails) reject(Error(message.error?.message ?? message.result.exceptionDetails.exception?.description ?? 'Packaged renderer error'));
          else resolve(message.result?.result?.value);
        };
        socket.addEventListener('message', receive);
        socket.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
      })]);
      return response;
    },
  };
}
