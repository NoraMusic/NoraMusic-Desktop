import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { access, cp, readFile, realpath, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { withPackaged } from './smoke-packaged.mjs';

const run = promisify(execFile);
const require = createRequire(import.meta.url);
const builder = join(dirname(require.resolve('electron-builder/package.json')), 'cli.js');

export async function smokeWindowsInstaller(fixtureProfile) {
  assert.equal(process.platform, 'win32');
  assert.equal(process.arch, 'x64');
  const guid = randomUUID();
  const name = `noramusic-lifecycle-${guid.slice(0, 8)}`;
  const installDir = join(fixtureProfile, 'installed');
  const profile = join(await realpath(process.env.APPDATA), name);
  const exe = join(installDir, `${name}.exe`);
  const uninstaller = join(installDir, `Uninstall ${name}.exe`);
  const registry = `HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${guid}`;
  const installRegistry = `HKCU\\Software\\${guid}`;
  const runRegistry = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
  const reg = join(process.env.WINDIR, 'System32', 'reg.exe');
  const powershell = join(process.env.WINDIR, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const { stdout: shellFolders } = await run(powershell, ['-NoProfile', '-NonInteractive', '-Command', `
    [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
    @{ desktop = [Environment]::GetFolderPath('DesktopDirectory'); programs = [Environment]::GetFolderPath('Programs') } |
      ConvertTo-Json -Compress
  `], { windowsHide: true, timeout: 15_000 });
  const { desktop, programs } = JSON.parse(shellFolders);
  assert(desktop && programs, 'The verifier requires per-user Windows shell folders');
  const desktopLink = join(desktop, `${name}.lnk`);
  const menu = join(programs, name);
  const startLink = join(menu, `${name}.lnk`);
  const uninstallLink = join(menu, `卸载 ${name}.lnk`);
  const launchAtLogin = `"${exe}"`;
  const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  const [major, minor, patch] = version.split('.').map(Number);
  assert([major, minor, patch].every(Number.isSafeInteger));
  const nextVersion = `${major}.${minor}.${patch + 1}`;
  const installers = new Map();
  assert.equal(await exists(profile), false, 'The verifier requires an unused profile');
  assert.equal(await exists(installDir), false, 'The verifier requires an unused install directory');
  assert.equal(await versionInRegistry(), null, 'The verifier requires an unused installer identity');
  assert.equal(await exists(desktopLink), false, 'The verifier requires an unused desktop shortcut');
  assert.equal(await exists(menu), false, 'The verifier requires an unused Start menu folder');
  assert.equal(await registryValue(runRegistry, name), null, 'The verifier requires an unused startup value');

  try {
    for (const buildVersion of [version, nextVersion]) {
      const output = join(fixtureProfile, 'installer-builds', buildVersion);
      await run(process.execPath, [
        builder, '--win', 'nsis', '--x64', '--publish', 'never',
        `--config.directories.output=${output}`, '--config.npmRebuild=false',
        `--config.appId=com.noramusic.lifecycle.${guid.slice(0, 8)}`,
        `--config.productName=${name}`, `--config.nsis.guid=${guid}`,
        `--config.extraMetadata.name=${name}`, `--config.extraMetadata.productName=${name}`,
        `--config.extraMetadata.version=${buildVersion}`,
        `--config.nsis.shortcutName=${name}`, `--config.nsis.menuCategory=${name}`,
        `--config.nsis.uninstallDisplayName=${name}`,
        '--config.nsis.artifactName=installer.exe', '--config.nsis.runAfterFinish=false',
      ], { env: { ...process.env, CSC_IDENTITY_AUTO_DISCOVERY: 'false' }, windowsHide: true, timeout: 180_000 })
        .catch((error) => { throw Error(`NSIS ${buildVersion} build failed\n${error.stdout ?? ''}\n${error.stderr ?? ''}`, { cause: error }); });
      installers.set(buildVersion, join(output, 'installer.exe'));
    }

    await install(version);
    await checkShell({ autoStart: null, desktopShortcut: true });
    await withPackaged(exe, profile, async ({ invoke, snapshot }) => {
      await verifyVersion(invoke, version);
      assert.equal(snapshot.library.local.tracks.length, 0);
      assert.equal(snapshot.library.playlists.filter(({ systemFavorites }) => !systemFavorites).length, 0);
      assert(!snapshot.plugins.plugins.some(({ installed }) => installed));
      assert.equal(snapshot.sources.activeSourceId, null);
    }, { useDefaultProfile: true });
    console.log(`PASS NSIS fresh per-user install and first launch (${version})`);

    // The preceding Electron smoke creates and verifies the fixture through the host's normal commands.
    await cp(join(fixtureProfile, 'desktop'), join(profile, 'desktop'), { recursive: true });
    const fixture = JSON.parse(await readFile(join(fixtureProfile, 'library-state.json'), 'utf8'));
    const title = `安装验收 ${name}`;
    let saved;
    await withPackaged(exe, profile, async ({ invoke, snapshot }) => {
      const track = snapshot.library.local.tracks.find(({ title }) => title === fixture.relocatedTitle);
      assert(track);
      const playlist = await invoke('library:createPlaylist', { name: title });
      await invoke('library:addToPlaylist', { playlistId: playlist.id, key: track.key });
      await invoke('library:setFavorite', { key: track.key, favorite: true });
      saved = { playlistId: playlist.id, track, activeSourceId: snapshot.sources.activeSourceId };
      assert(saved.activeSourceId);
      await checkFixture(invoke, snapshot, version);
    }, { useDefaultProfile: true });

    // Model an existing user who enabled startup and discarded the optional desktop link.
    await run(reg, ['add', runRegistry, '/v', name, '/t', 'REG_SZ', '/d', launchAtLogin], { windowsHide: true, timeout: 5000 });
    await rm(desktopLink);
    await checkShell({ autoStart: launchAtLogin, desktopShortcut: false });
    await install(nextVersion);
    await checkShell({ autoStart: launchAtLogin, desktopShortcut: false });
    await withPackaged(exe, profile, ({ invoke, snapshot }) => checkFixture(invoke, snapshot, nextVersion), { useDefaultProfile: true });
    console.log(`PASS NSIS upgrade ${version} → ${nextVersion} preserves data, enabled startup and a removed desktop shortcut`);

    await uninstall();
    assert(await exists(join(profile, 'desktop', 'library.sqlite')), 'Standard uninstall must preserve the library');
    await install(nextVersion);
    await checkShell({ autoStart: null, desktopShortcut: true });
    await withPackaged(exe, profile, ({ invoke, snapshot }) => checkFixture(invoke, snapshot, nextVersion), { useDefaultProfile: true });
    console.log('PASS NSIS standard uninstall removes the app and reinstall restores its library');

    await install(nextVersion, { updated: true });
    await checkShell({ autoStart: null, desktopShortcut: true });
    console.log('PASS NSIS update flag preserves disabled startup and an existing desktop shortcut');

    await uninstall(true);
    assert.equal(await exists(profile), false, 'Explicit cleanup must remove the verifier profile');
    assert(await exists(join(fixtureProfile, '样本音乐', `${fixture.relocatedTitle}.wav`)), 'The original audio must remain in its library folder');
    console.log('PASS NSIS explicit cleanup removes the app and its profile while preserving the original audio');

    async function checkFixture(invoke, snapshot, expectedVersion) {
      await verifyVersion(invoke, expectedVersion);
      assert.equal(snapshot.sources.activeSourceId, saved.activeSourceId);
      assert(snapshot.library.favoriteTrackIds.includes(saved.track.id));
      const list = await invoke('library:getPlaylistDetail', { playlistId: saved.playlistId });
      assert.equal(list.playlist.name, title);
      assert.deepEqual(list.tracks.map(({ id }) => id), [saved.track.id]);
      const pluginId = 'com.noramusic.examples.studio';
      await waitFor(async () => (await invoke('plugins:list')).plugins.some(({ id, installed, version, state }) =>
        id === pluginId && installed && version === '1.0.0' && state === 'ready'), 'installed catalog runtime');
      const search = await invoke('catalog:search', { query: 'Nora', cursor: null, scope: { kind: 'plugin', pluginId }, requestId: randomUUID() });
      assert.equal(search.items.length, 2);
      await invoke('player:playTrack', { key: saved.track.key });
      await waitFor(async () => {
        const { player } = await invoke('app:bootstrap');
        assert(!player.error, player.error?.message);
        return player.track?.id === saved.track.id && player.status === 'playing' && player.positionMs > 200;
      }, 'installed local playback');
      await invoke('player:pause');
    }
  } finally {
    if (await exists(uninstaller)) await uninstall(true);
  }

  async function install(expectedVersion, { updated = false } = {}) {
    const installer = installers.get(expectedVersion);
    await run(installer, ['/S', '/currentuser', ...(updated ? ['--updated'] : []), `/D=${installDir}`], {
      // NSIS reads everything after /D= as the path, including spaces.
      argv0: `"${installer}"`, windowsVerbatimArguments: true, windowsHide: true, timeout: 90_000,
    });
    await waitFor(async () => (await versionInRegistry()) === expectedVersion, `NSIS registry version ${expectedVersion}`);
    await access(exe);
    await access(uninstaller);
  }

  async function checkShell(expected) {
    const [autoStart, desktopShortcut] = await Promise.all([registryValue(runRegistry, name), exists(desktopLink)]);
    assert.deepEqual({ autoStart, desktopShortcut }, expected, 'NSIS changed the startup or desktop shortcut choice');
    await access(startLink);
    await access(uninstallLink);
  }

  async function uninstall(clearProfile = false) {
    const args = ['/S', '/currentuser', ...(clearProfile ? ['--delete-app-data'] : [])];
    await run(uninstaller, args, { windowsHide: true, timeout: 90_000 });
    await waitFor(async () => (await versionInRegistry()) === null && !await exists(exe) && !await exists(uninstaller)
      && !await registryValue(installRegistry, 'InstallLocation') && !await registryValue(runRegistry, name)
      && !await exists(desktopLink) && !await exists(menu), 'NSIS process, registry and shortcut cleanup');
    if (clearProfile) await waitFor(async () => !await exists(profile), 'NSIS profile cleanup');
  }

  function versionInRegistry() { return registryValue(registry, 'DisplayVersion'); }

  async function registryValue(path, name) {
    try {
      const { stdout } = await run(reg, ['query', path, '/v', name], { windowsHide: true, timeout: 5000 });
      return stdout.split(/\r?\n/).map((line) => line.trim())
        .find((line) => line.startsWith(`${name} `))?.split(/\s+REG_SZ\s+/, 2)[1]?.trim() ?? null;
    } catch (error) {
      if (error.code === 1) return null;
      throw error;
    }
  }
}

async function verifyVersion(invoke, version) {
  const summary = await invoke('diagnostics:exportSummary');
  assert.equal(JSON.parse(summary.content).appVersion, version);
}

async function exists(path) {
  try { await access(path); return true; }
  catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

async function waitFor(check, label) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (await check()) return;
    await delay(100);
  }
  throw Error(`Timed out waiting for ${label}`);
}
