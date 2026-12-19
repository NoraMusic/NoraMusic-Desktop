import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { app, powerMonitor, type BrowserWindow, type WebContents } from 'electron';
import type {
  CatalogScope, CatalogSearchState, DesktopError, DiscoverSnapshot, MusicSourceDTO, PlayerSnapshot, PlaylistDetail, Result,
} from '../src/shared';
import type {
  HostBootstrapSnapshot as BootstrapSnapshot, HostPluginDTO as PluginDTO, HostPluginImportPreflight as PluginImportPreflight,
  HostPluginsSnapshot as PluginsSnapshot, HostSourcesSnapshot as SourcesSnapshot,
} from '../src/main/contracts/plugin';
import { NetworkBroker } from '../src/main/plugin/network';
import { OFFICIAL_REPO_ID } from '../src/main/plugin/repositories';
import { CERU_SOURCE_ID, LUOXUE_SOURCE_ID } from '../src/main/plugin/sourcePackage';

export const STUDIO = 'com.noramusic.examples.studio';
export const SESSIONS = 'com.noramusic.examples.sessions';
const TYPESCRIPT_EXAMPLE = 'com.noramusic.examples.typescript';
export const SOURCE_HOST = 'https://raw.githubusercontent.com';
export const EXAMPLES = `${SOURCE_HOST}/NoraMusic/NoraMusic-Plugins/main/examples`;
export const SOURCE_PERMISSION = 'media.read';
const LOOKUP_PERMISSION = 'sample.lookup';
const LX_IMPORT_FIXTURE_VERSION = '1.1.1';
const REGISTRY = 'https://packages.noramusic.example/registry.json';
const UNAPPROVED_MEDIA_ORIGIN = 'https://unapproved-media.noramusic.example';
const REDIRECT_MEDIA_ORIGIN = 'https://redirect-media.noramusic.example';
const UNAPPROVED_CATALOG_ORIGIN = 'https://unapproved-catalog.noramusic.example';
const PUBLISHER_PERMISSION = 'catalog.read';

export interface Smoke {
  invoke<T>(channel: string, payload?: unknown): Promise<T>;
  call<T>(channel: string, payload?: unknown): Promise<Result<T>>;
  read(): Promise<BootstrapSnapshot>;
  until(predicate: () => Promise<boolean>, expected?: string, timeoutMs?: number): Promise<void>;
  network: SmokePluginNetwork;
  audio: BrowserWindow;
  renderer: WebContents;
}

export async function installPluginFixtures({ invoke, call, network }: Pick<Smoke, 'invoke' | 'call' | 'network'>) {
  const repositories = await invoke<PluginsSnapshot>('plugins:addRepo', { name: 'Nora 测试源', url: REGISTRY });
  const repo = repositories.repos.find(({ url }) => url === REGISTRY);
  assert(repo);
  assert.equal(repo.pluginCount, 2);
  assert.equal(repo.lastError, null);
  const store = await invoke<PluginsSnapshot>('plugins:installFromStore', { pluginId: STUDIO });
  assert.equal(installed(store, STUDIO).state, 'installedDisabled');
  assert.equal(installed(store, STUDIO).installSource, 'store');

  network.selectedFile = join(network.fixtures, 'seed', `${SESSIONS}-1.0.0.nmp`);
  const preflight = await invoke<PluginImportPreflight>('plugins:preflightImport', {
    fileName: `${SESSIONS}-1.0.0.nmp`, kindHint: 'nmp',
  });
  assert.equal(preflight.plugin?.publisherId, 'com.noramusic.examples', preflight.error?.message);
  assert.equal(preflight.plugin?.installSource, 'localSigned');
  const local = await invoke<PluginsSnapshot>('plugins:confirmLocalInstall', { operationId: preflight.operationId });
  assert.equal(installed(local, SESSIONS).state, 'installedDisabled');
  await expectError(call('plugins:setEnabled', { pluginId: SESSIONS, enabled: true }), 'PLUGIN_PERMISSION_REQUIRED');
  const ready = await invoke<PluginsSnapshot>('plugins:setEnabled', {
    pluginId: SESSIONS, enabled: true, grantedPermissionKeys: [PUBLISHER_PERMISSION],
  });
  assert.equal(installed(ready, SESSIONS).state, 'ready');
  assert.equal(installed(ready, SESSIONS).permissions[0].granted, true);
  await invoke('plugins:setEnabled', { pluginId: STUDIO, enabled: true });
  return repo;
}

export async function installSourceFixture(
  { invoke, network }: Pick<Smoke, 'invoke' | 'network'>, pluginId: string, version = '1.0.0',
): Promise<void> {
  const fileName = `${pluginId}-${version}.nmp`;
  network.selectedFile = join(network.fixtures, fileName);
  const draft = await invoke<PluginImportPreflight>('plugins:preflightImport', { fileName, kindHint: 'nmp' });
  assert.equal(draft.plugin?.kind, 'source', draft.error?.message);
  const installedSource = installed(await invoke<PluginsSnapshot>('plugins:confirmLocalInstall', { operationId: draft.operationId }), pluginId);
  assert.equal(installedSource.state, 'installedDisabled');
  assert.equal(installedSource.installSource, version === LX_IMPORT_FIXTURE_VERSION ? 'localUnsigned' : 'localSigned');
}

export async function smokePlugins(smoke: Smoke): Promise<void> {
  const { invoke, call, until, network, audio, renderer, read } = smoke;
  await verifyTypeScriptExample(invoke, network);
  const repo = await installPluginFixtures(smoke);
  const search = (scope?: CatalogScope, cursor: string | null = null) => searchCatalog(invoke, scope, cursor);
  const first = await search();
  assert(first.nextCursor && first.hasMore);
  assert.deepEqual(first.providers.map(({ pluginId, status, resultCount }) => ({ pluginId, status, resultCount })), [
    { pluginId: SESSIONS, status: 'ready', resultCount: 2 },
    { pluginId: STUDIO, status: 'ready', resultCount: 2 },
  ]);
  const second = await search({ kind: 'all' }, first.nextCursor);
  assert.equal(second.hasMore, false);
  assert.equal(second.items.length, 6);
  assert.equal(new Set(second.items.map(({ id }) => id)).size, 6);
  const { ranks } = await invoke<DiscoverSnapshot>('catalog:getDiscover', { section: 'ranks', scope: { kind: 'all' } });
  assert.equal(ranks.length, 1);
  assert.equal(ranks[0].previewTracks.length, 2);
  const playlistPage = await invoke<PlaylistDetail>('catalog:getPlaylist', { playlistId: ranks[0].playlistId });
  assert.equal(playlistPage.tracks.length, 2);
  assert(playlistPage.nextCursor);
  const lastPage = await invoke<PlaylistDetail>('catalog:getPlaylist', { playlistId: ranks[0].playlistId, cursor: playlistPage.nextCursor });
  assert.equal(lastPage.tracks.length, 1);
  assert.equal(lastPage.nextCursor, null);
  const playlist = { ...playlistPage, tracks: [...playlistPage.tracks, ...lastPage.tracks] };
  assert.equal(playlist.playlist.trackCount, 3);
  const cover = playlist.playlist.artwork.url;
  assert.match(cover, /^app:\/\/noramusic\/catalog-art\/[a-f0-9]{64}$/);
  assert.equal(await imageWidth(renderer, cover), 64);
  assert.equal(network.coverRequests, 1);
  await verifySlowCatalog(invoke, until, renderer, network);
  await verifyReplacedSearch({ invoke, call, until, renderer, network });
  const sharedTrackId = await verifySharedTrack(invoke, read);
  await verifyCatalogLimits(invoke, network);
  const track = second.items.find(({ id }) => id === sharedTrackId);
  assert(track, 'The shared track must still be playable after a single-provider search');
  await verifySourcePackages(smoke, track);

  const fileName = 'test-lx-source.js';
  network.selectedFile = join(network.fixtures, fileName);
  const lx = await invoke<PluginImportPreflight>('plugins:preflightImport', { fileName, kindHint: 'js' });
  assert.equal(lx.fileKind, 'lx_js');
  const source = await invoke<MusicSourceDTO>('sources:importFromFile', { fileName });
  assert.equal(source.scriptDigest, lx.sourceDraft?.scriptDigest);
  assert.deepEqual(lx.sourceDraft?.pendingOrigins, []);
  assert.deepEqual(source.pendingOrigins, []);
  const fromUrl = await invoke<MusicSourceDTO>('sources:importFromUrl', { url: `${EXAMPLES}/lx/nora-sample-alternate.js` });
  assert.notEqual(fromUrl.scriptDigest, source.scriptDigest);
  assert.equal(fromUrl.originType, 'url');
  const sources = await invoke<SourcesSnapshot>('sources:activate', { sourceId: source.id });
  assert.equal(sources.activeSourceId, source.id);
  assert.deepEqual(sources.sources.find(({ id }) => id === source.id)?.platforms.sort(), ['kw', 'tx']);

  await invoke('player:playTrack', { key: track.key });
  await until(async () => {
    const { player } = await read();
    if (player.error) throw new Error(`LX playback: ${player.error.code} ${player.error.message}`);
    return player.status === 'playing' && player.positionMs > 300 && audio.webContents.isCurrentlyAudible();
  });
  assert(network.audioRanges.includes('bytes=0-'), 'Chromium should request audio through the upstream Range path');
  const { player } = await read();
  assert.equal(player.seekable, true);
  await invoke('player:seek', { playId: player.playId, positionMs: 4300 });
  await until(async () => (await read()).player.positionMs >= 4300);
  await verifyOnlineSleepRecovery(smoke);
  const lookup = await invoke<MusicSourceDTO>('sources:importFromUrl', { url: `${EXAMPLES}/lx/nora-sample-lookup.js` });
  const nextTrack = second.items.find(({ providerId }) => providerId === STUDIO)!;
  assert.deepEqual(lookup.pendingOrigins, []);
  await invoke('sources:deactivate', { sourceId: source.id });
  await invoke('sources:activate', { sourceId: lookup.id });
  const lookupsBeforeApproval = network.lookupRequests;
  const denied = await expectError(call('player:playTrack', { key: nextTrack.key }), 'PLUGIN_PERMISSION_REQUIRED');
  assert.equal(denied.targetId, lookup.id);
  assert.equal(network.lookupRequests, lookupsBeforeApproval);
  const apiPermission = (await invoke<SourcesSnapshot>('sources:list')).sources.find(({ id }) => id === lookup.id);
  assert.deepEqual(apiPermission?.pendingOrigins, [SOURCE_HOST]);
  const confirmDomain = "document.querySelector('.player-error-banner .btn.primary')";
  await until(() => renderer.executeJavaScript(`${confirmDomain}?.textContent.trim() === '确认音源域名'`), 'the LX domain consent button');
  await renderer.executeJavaScript(`${confirmDomain}.click()`);
  await until(() => renderer.executeJavaScript(`document.querySelector('#modal-shell').innerText.includes(${JSON.stringify(SOURCE_HOST)})`),
    'the requested API origin in the consent dialog');
  await renderer.executeJavaScript("document.querySelector('#modal-shell .btn.primary').click()");
  await until(async () => (await read()).sources.sources.find(({ id }) => id === lookup.id)?.approvedOrigins.includes(SOURCE_HOST) === true);

  const unusedSource = await invoke<MusicSourceDTO>('sources:importFromUrl', { url: `${EXAMPLES}/lx/nora-sample-refresh.js` });
  await verifyLxSwitch({ invoke, call, until, network, audio, read }, lookup.id, fromUrl.id, nextTrack, unusedSource.id);
  const checkedSource = await invoke<MusicSourceDTO>('sources:testSource', { sourceId: fromUrl.id });
  assert.equal(checkedSource.lastTest?.status, 'sample_ok');
  await invoke('sources:deactivate');
  await until(async () => (await read()).player.status === 'paused' && !audio.webContents.isCurrentlyAudible());
  await expectError(call('player:resume'), 'SOURCE_REQUIRED');
  await invoke('sources:activate', { sourceId: lookup.id });
  await verifySleepCancelsLookup(smoke, nextTrack);
  const beforeMedia = network.unapprovedMediaRequests;
  try {
    network.lookupMode = 'unapproved';
    const playing = await invoke<PlayerSnapshot>('player:playTrack', { key: nextTrack.key });
    await until(async () => {
      const { player } = await read();
      if (player.error) throw new Error(`Cross-origin LX audio: ${player.error.code} ${player.error.message}`);
      return player.playId === playing.playId && player.status === 'playing' && player.positionMs > 250
        && audio.webContents.isCurrentlyAudible();
    }, 'audible LX playback across media origins');
    assert(network.unapprovedMediaRequests > beforeMedia);
    const afterMedia = (await read()).sources.sources.find(({ id }) => id === lookup.id);
    assert.deepEqual(afterMedia?.pendingOrigins, []);
    assert.deepEqual(afterMedia?.approvedOrigins, [SOURCE_HOST]);
  } finally {
    network.lookupMode = 'approved';
  }
  console.log('PASS an authenticated LX lookup requires API consent and plays across media origins without new consent');

  const refresh = await invoke<MusicSourceDTO>('sources:importFromUrl', { url: `${EXAMPLES}/lx/nora-sample-refresh.js` });
  await invoke('sources:deactivate', { sourceId: lookup.id });
  await invoke('sources:activate', { sourceId: refresh.id });
  const offset = network.audioPaths.length;
  await invoke('player:playTrack', { key: track.key });
  await until(async () => {
    const { player } = await read();
    if (player.error) throw new Error(`Playback refresh: ${player.error.code} ${player.error.message}`);
    return player.track?.id === track.id && player.status === 'playing' && player.positionMs > 250
      && audio.webContents.isCurrentlyAudible();
  });
  assert.deepEqual(network.audioPaths.slice(offset, offset + 2).map((path) => path.split('/').at(-1)), ['tone-expired.wav', 'tone.wav']);
  console.log('PASS expired upstream URL triggers one LX refresh and playback recovers');
  await invoke('sources:deactivate', { sourceId: refresh.id });
  await invoke('sources:activate', { sourceId: source.id });
  await verifyNonSeekablePlayback(smoke, track);
  await verifyPlaylistPlayback(smoke, playlist, nextTrack);
  console.log('PASS signed NMP store and local install, two catalog providers, pagination, discovery, playlist and audible LX Range playback');

  const revoked = await invoke<PluginsSnapshot>('plugins:revokePermission', {
    pluginId: SESSIONS, permissionKey: PUBLISHER_PERMISSION,
  });
  assert.equal(installed(revoked, SESSIONS).state, 'installedDisabled');
  assert.equal(installed(revoked, SESSIONS).permissions[0].granted, false);
  assert.deepEqual((await search()).providers.map(({ pluginId }) => pluginId), [STUDIO]);
  assert.notEqual(await imageWidth(renderer, cover), 64, 'A revoked provider cover should fall back to the placeholder');
  assert.equal(network.coverRequests, 1);
  const initialArtifacts = await artifactFiles();
  assert.deepEqual(initialArtifacts, installedArtifactFiles(revoked));

  const assertStudio = async (version: string, album: string) => {
    const list = await invoke<PluginsSnapshot>('plugins:list');
    assert.equal(installed(list, STUDIO).version, version);
    assert.equal(installed(list, STUDIO).state, 'ready');
    const result = await search({ kind: 'plugin', pluginId: STUDIO });
    assert.equal(result.items.length, 2);
    assert(result.items.every((item) => item.album === album));
  };
  network.stage = 'broken';
  await invoke('plugins:syncRepo', { repoId: repo.id });
  network.artifactFailure = 'unavailable';
  await expectError(call('plugins:updatePlugin', { pluginId: STUDIO }), 'PLUGIN_UPDATE_FAILED');
  network.artifactFailure = 'digest';
  await expectError(call('plugins:updatePlugin', { pluginId: STUDIO }), 'PLUGIN_SIGNATURE_INVALID');
  network.artifactFailure = undefined;
  await assertStudio('1.0.0', '合成音频 · 初版');

  for (const [stage, expected] of [
    ['bad-signature', 'PLUGIN_SIGNATURE_INVALID'],
    ['broken', 'PLUGIN_UPDATE_FAILED'],
  ] as const) {
    network.stage = stage;
    await invoke('plugins:syncRepo', { repoId: repo.id });
    await expectError(call('plugins:updatePlugin', { pluginId: STUDIO }), expected);
    await assertStudio('1.0.0', '合成音频 · 初版');
    assert.deepEqual(await artifactFiles(), initialArtifacts, `${stage} must not leave an unreferenced package`);
  }
  network.stage = 'other-publisher';
  const otherPublisher = await invoke<PluginsSnapshot>('plugins:syncRepo', { repoId: repo.id });
  assert.equal(installed(otherPublisher, STUDIO).hasUpdate, false);
  const downloads = network.artifactRequests;
  await expectError(call('plugins:updatePlugin', { pluginId: STUDIO }), 'PLUGIN_UPDATE_FAILED');
  assert.equal(network.artifactRequests, downloads, 'A trusted but different publisher must not become an update candidate');
  await assertStudio('1.0.0', '合成音频 · 初版');
  network.stage = 'timeout';
  await invoke('plugins:syncRepo', { repoId: repo.id });
  const before = new Set(pluginRunnerPids());
  const pendingUpdate = expectError(call('plugins:updatePlugin', { pluginId: STUDIO }), 'PLUGIN_UPDATE_FAILED');
  void pendingUpdate.catch(() => {});
  let candidate: number | undefined;
  await until(async () => {
    candidate = pluginRunnerPids().find((pid) => !before.has(pid));
    return candidate !== undefined;
  });
  assert.deepEqual(await artifactFiles(), initialArtifacts, 'The unverified candidate must stay out of the artifact cache');
  await assertStudio('1.0.0', '合成音频 · 初版');
  await pendingUpdate;
  await until(async () => !pluginRunnerPids().includes(candidate!));
  assert.deepEqual(await artifactFiles(), initialArtifacts, 'A timed-out update must not leave an unreferenced package');
  console.log('PASS unresponsive candidates leave no cached package, their process exits, and the installed version serves queries');

  const uninstalled = await invoke<PluginsSnapshot>('plugins:uninstallPlugin', { pluginId: STUDIO, clearData: false });
  const remainingArtifacts = installedArtifactFiles(uninstalled);
  assert.deepEqual(await artifactFiles(), remainingArtifacts);
  network.stage = 'broken';
  await invoke('plugins:syncRepo', { repoId: repo.id });
  await expectError(call('plugins:installFromStore', { pluginId: STUDIO }), 'UNKNOWN');
  const failedReinstall = await invoke<PluginsSnapshot>('plugins:list');
  assert.equal(failedReinstall.plugins.find(({ id }) => id === STUDIO)?.state, 'notInstalled');
  assert.deepEqual(await artifactFiles(), remainingArtifacts, 'A failed retained-data migration must not leave a package');
  network.stage = 'seed';
  await invoke('plugins:syncRepo', { repoId: repo.id });
  const reinstalled = await invoke<PluginsSnapshot>('plugins:installFromStore', { pluginId: STUDIO });
  assert.equal(installed(reinstalled, STUDIO).state, 'installedDisabled');
  assert.deepEqual(await artifactFiles(), initialArtifacts);
  await invoke('plugins:setEnabled', { pluginId: STUDIO, enabled: true });

  network.stage = 'upgrade';
  await invoke('plugins:syncRepo', { repoId: repo.id });
  await expectError(call('plugins:updatePlugin', { pluginId: STUDIO }), 'PLUGIN_PERMISSION_REQUIRED');
  const waitingForApproval = installed(await invoke<PluginsSnapshot>('plugins:list'), STUDIO);
  assert.equal(waitingForApproval.version, '1.0.0');
  assert.equal(waitingForApproval.state, 'ready');
  assert.equal(waitingForApproval.permissions.find(({ key }) => key === PUBLISHER_PERMISSION)?.isNewInCandidate, true);
  assert.deepEqual(await artifactFiles(), initialArtifacts);
  // The successful migration requires v1 KV. Do not search first because v1 would initialize missing data.
  const approved = { pluginId: STUDIO, approveNewPermissions: true };
  await verifyFailedUpgradeCommit(smoke, waitingForApproval, approved, initialArtifacts);
  const upgraded = await invoke<PluginsSnapshot>('plugins:updatePlugin', approved);
  assert.equal(installed(upgraded, STUDIO).previousVersion, '1.0.0');
  assert.deepEqual(await artifactFiles(), [...initialArtifacts, artifactFile(installed(upgraded, STUDIO))].sort());
  await assertStudio('1.1.0', '合成音频 · 已迁移');
  console.log('PASS bad packages and failed retained-data migrations leave no cache entries, while a valid upgrade uses the retained KV');

  // Simulate a package left behind by an older build that cached candidates before validation.
  const leftover = await readFile(join(network.fixtures, 'broken', `${STUDIO}-1.1.0.nmp`));
  const digest = createHash('sha256').update(leftover).digest('hex');
  await writeFile(join(artifactDirectory(), `${digest}.nmp`), leftover, { flag: 'wx' });

  // Give the restarted app a source saved by 0.1.2 with an outstanding CDN prompt.
  const db = new DatabaseSync(join(app.getPath('userData'), 'desktop', 'library.sqlite'));
  try {
    db.exec('PRAGMA busy_timeout = 3000');
    const result = db.prepare(`
      UPDATE documents SET body = json_set(json_remove(body, '$.pendingApiOriginsOnly'),
        '$.dto.pendingOrigins', json_array(?), '$.dto.approvedOrigins', json_array(?),
        '$.dto.handshakeStatus', 'needsPermission')
      WHERE namespace = 'lxSource' AND item = ?
    `).run(UNAPPROVED_MEDIA_ORIGIN, SOURCE_HOST, source.id);
    assert.equal(result.changes, 1);
  } finally {
    db.close();
  }
}

async function verifySourcePackages(
  smoke: Smoke, track: CatalogSearchState['items'][number],
): Promise<void> {
  const { invoke, call, until, read, audio, network } = smoke;
  const empty = await invoke<SourcesSnapshot>('sources:list');
  assert.deepEqual(empty.sources, []);
  assert.equal(empty.installHint?.kind, 'source');
  assert.equal(empty.installHint?.repoId, OFFICIAL_REPO_ID);
  assert.deepEqual(empty.installHint?.pluginIds, [LUOXUE_SOURCE_ID, CERU_SOURCE_ID]);
  const repos = await invoke<PluginsSnapshot>('plugins:syncRepo', { repoId: empty.installHint.repoId });
  const official = repos.repos.find(({ id }) => id === empty.installHint?.repoId);
  assert(official?.official && !official.enabled && official.lastError);
  const missing = await expectError(call('player:playTrack', { key: track.key }), 'SOURCE_REQUIRED');
  assert.equal(missing.action, 'openPlugins');
  assert.equal(missing.targetId, OFFICIAL_REPO_ID);
  const noAdapter = await expectError(call('sources:importFromUrl', { url: `${EXAMPLES}/lx/nora-sample.js` }), 'SOURCE_REQUIRED');
  assert.equal(noAdapter.action, 'openPlugins');

  for (const [id, protocol] of [[LUOXUE_SOURCE_ID, 'lx'], [CERU_SOURCE_ID, 'ceru']] as const) {
    await installSourceFixture(smoke, id);
    const installedSnapshot = await invoke<SourcesSnapshot>('sources:list');
    assert.equal(installedSnapshot.installHint, undefined);
    const pending = installedSnapshot.sources.find((source) => source.id === id);
    assert.equal(pending?.pluginId, id);
    assert.equal(pending?.protocol, protocol);
    assert.equal(pending?.pluginState, 'installedDisabled');
    assert.equal(pending?.originType, 'plugin');
    assert.equal(installedSnapshot.activeSourceId, null);
    await expectError(call('sources:activate', { sourceId: id }), 'PLUGIN_PERMISSION_REQUIRED');
    await expectError(call('plugins:setEnabled', { pluginId: id, enabled: true }), 'PLUGIN_PERMISSION_REQUIRED');
    const grantedPermissionKeys = id === CERU_SOURCE_ID ? [SOURCE_PERMISSION, LOOKUP_PERMISSION] : [SOURCE_PERMISSION];
    await invoke('plugins:setEnabled', { pluginId: id, enabled: true, grantedPermissionKeys });
  }
  const unselected = await expectError(call('player:playTrack', { key: track.key }), 'SOURCE_REQUIRED');
  assert.equal(unselected.action, 'chooseSource');
  await invoke('sources:activate', { sourceId: CERU_SOURCE_ID });
  const lookupsBeforeTest = network.lookupRequests;
  const cancellationsBeforeTest = network.lookupCancellations;
  const beforeTestPids = new Set(pluginRunnerPids());
  network.lookupMode = 'stall';
  const diagnostic = expectError(call('sources:testSource', { sourceId: CERU_SOURCE_ID }), 'CANCELLED');
  void diagnostic.catch(() => {});
  let testPid: number | undefined;
  try {
    await until(async () => {
      testPid = pluginRunnerPids().find((pid) => !beforeTestPids.has(pid));
      return network.lookupRequests === lookupsBeforeTest + 1 && testPid !== undefined;
    }, 'the stalled music source test');
  } finally { network.lookupMode = 'approved'; }

  const requests = network.audioPaths.length;
  const previousPlayId = (await read()).player.playId;
  const pendingPlay = invoke<PlayerSnapshot>('player:playTrack', { key: track.key });
  void pendingPlay.catch(() => {});
  await until(async () => {
    const { player } = await read();
    if (player.error) throw new Error(`Ceru playback: ${player.error.code} ${player.error.message}`);
    return player.playId !== previousPlayId && player.status === 'playing' && audio.webContents.isCurrentlyAudible();
  }, 'audible playback during the stalled music source test', 4_000);
  const playing = await pendingPlay;
  assert.equal(network.lookupRequests, lookupsBeforeTest + 2);
  assert.equal(network.lookupCancellations, cancellationsBeforeTest);
  const before = await read();
  await invoke('plugins:setEnabled', { pluginId: LUOXUE_SOURCE_ID, enabled: false });
  const continuing = await read();
  assert.equal(continuing.sources.sourceEpoch, before.sources.sourceEpoch);
  assert.equal(continuing.sources.activeSourceId, CERU_SOURCE_ID);
  assert.equal(continuing.player.playId, playing.playId);
  assert.equal(continuing.player.status, 'playing');
  const revoked = await invoke<PluginsSnapshot>('plugins:revokePermission', {
    pluginId: CERU_SOURCE_ID, permissionKey: SOURCE_PERMISSION,
  });
  assert.equal(installed(revoked, CERU_SOURCE_ID).state, 'installedDisabled');
  await diagnostic;
  await until(async () => network.lookupCancellations === cancellationsBeforeTest + 1 && !pluginRunnerPids().includes(testPid!),
    'the music source test request to cancel and its process to exit');
  await until(async () => {
    const { player, sources } = await read();
    return sources.activeSourceId === null && player.status === 'paused' && player.playId === playing.playId
      && !audio.webContents.isCurrentlyAudible();
  });
  assert(network.audioPaths.length > requests);
  console.log('PASS a stalled source test leaves playback responsive, and revocation cancels the test and playback');
  await expectError(call('player:resume'), 'SOURCE_REQUIRED');
  assert.equal((await searchCatalog(invoke)).providers.length, 2);

  await invoke('plugins:setEnabled', { pluginId: CERU_SOURCE_ID, enabled: true, grantedPermissionKeys: [SOURCE_PERMISSION] });
  await invoke('sources:activate', { sourceId: CERU_SOURCE_ID });
  const mediaConnections = network.unapprovedMediaRequests;
  const started = network.lookupRequests;
  const cancelled = network.lookupCancellations;
  try {
    network.lookupMode = 'unapproved';
    const denied = await expectError(call('player:playTrack', { key: track.key }), 'PLUGIN_PERMISSION_REQUIRED');
    assert.equal(denied.targetId, CERU_SOURCE_ID);
    assert.equal(network.unapprovedMediaRequests, mediaConnections);

    network.lookupMode = 'stall';
    const request = expectError(call('player:playTrack', { key: track.key }), 'CANCELLED');
    void request.catch(() => {});
    await until(async () => network.lookupRequests === started + 2);
    await invoke('plugins:revokePermission', { pluginId: CERU_SOURCE_ID, permissionKey: LOOKUP_PERMISSION });
    await request;
    await until(async () => network.lookupCancellations === cancelled + 1);
    assert.equal((await read()).sources.activeSourceId, null);
    assert.equal((await read()).player.status, 'paused');
  } finally { network.lookupMode = 'approved'; }

  await invoke('plugins:setEnabled', { pluginId: CERU_SOURCE_ID, enabled: true, grantedPermissionKeys: [LOOKUP_PERMISSION] });
  await invoke('sources:activate', { sourceId: CERU_SOURCE_ID });
  await invoke('plugins:setEnabled', { pluginId: LUOXUE_SOURCE_ID, enabled: true });
  console.log('PASS source store hint, consent, selection, media origin checks, and revocation of affected playback and lookup');

  const retiredUrl = `${EXAMPLES}/lx/nora-sample.js`;
  const retired = await invoke<MusicSourceDTO>('sources:importFromUrl', { url: retiredUrl });
  assert((await read()).sources.sources.some(({ id }) => id === retired.id));
  await invoke('plugins:uninstallPlugin', { pluginId: LUOXUE_SOURCE_ID });
  assert.equal((await read()).sources.activeSourceId, CERU_SOURCE_ID);
  await installSourceFixture(smoke, LUOXUE_SOURCE_ID, LX_IMPORT_FIXTURE_VERSION);
  const disabled = await read();
  assert.equal(disabled.sources.lxImporter?.state, 'installedDisabled');
  assert.deepEqual(disabled.sources.activeSourceIds, [CERU_SOURCE_ID]);
  assert.deepEqual(disabled.sources.sources.map(({ id }) => id), [CERU_SOURCE_ID]);
  assert.deepEqual(installed(disabled.plugins, LUOXUE_SOURCE_ID).permissions, []);
  assert(installed(disabled.plugins, CERU_SOURCE_ID).installed);
  assert.deepEqual((await invoke<SourcesSnapshot>('sources:activate', { sourceId: CERU_SOURCE_ID })).activeSourceIds, [CERU_SOURCE_ID]);
  await expectError(call('sources:importFromUrl', { url: `${EXAMPLES}/lx/nora-sample-alternate.js` }), 'SOURCE_REQUIRED');

  const { renderer } = smoke;
  await renderer.executeJavaScript(`document.querySelector('#nav-settings').click()`);
  await clickButton('音乐源');
  await until(() => shows('洛雪音源插件未启用'), 'the disabled LX-only settings');
  const runnerPids = new Set(pluginRunnerPids());
  await clickButton('启用洛雪音源插件');
  await until(() => shows('导入洛雪音源'), 'the enabled LX importer settings');
  assert(pluginRunnerPids().every((pid) => runnerPids.has(pid)), 'Enabling the import-only package must not start a plugin guest');
  assert.deepEqual((await read()).sources.sources.map(({ id }) => id), [CERU_SOURCE_ID]);
  assert.equal((await read()).sources.lxImporter?.state, 'ready');
  assert.equal(await shows('Nora LX 示例音源'), false);
  await clickButton('导入洛雪音源');
  await until(() => shows('选择本地 .js 文件'), 'the local LX import dialog');
  await clickButton('HTTPS 链接');
  await until(() => shows('洛雪脚本链接'), 'the HTTPS LX import form');
  assert.equal(await shows('填入 LX 示例链接'), false);
  await clickButton('取消');
  await expectError(call('sources:activate', { sourceId: LUOXUE_SOURCE_ID }), 'SOURCE_REQUIRED');
  await expectError(call('sources:importFromUrl', { url: retiredUrl }), 'SOURCE_UNSUPPORTED_PLATFORM');
  await invoke('plugins:uninstallPlugin', { pluginId: CERU_SOURCE_ID });
  console.log('PASS the LX importer starts without a guest, hides the retired sample and preserves the enabled Ceru source');

  function shows(text: string): Promise<boolean> {
    return renderer.executeJavaScript(`document.body.innerText.includes(${JSON.stringify(text)})`);
  }

  async function clickButton(label: string): Promise<void> {
    const clicked = await renderer.executeJavaScript(`(() => {
      const button = [...document.querySelectorAll('button')].find((item) => item.textContent.trim() === ${JSON.stringify(label)});
      if (!button) return false;
      button.click();
      return true;
    })()`);
    assert(clicked, `Missing button: ${label}`);
  }
}

async function verifyFailedUpgradeCommit(
  { call, invoke, network }: Smoke,
  current: PluginDTO,
  approved: { pluginId: string; approveNewPermissions: boolean },
  initialArtifacts: string[],
) {
  const bytes = await readFile(join(network.fixtures, 'upgrade', `${STUDIO}-1.1.0.nmp`));
  const digest = createHash('sha256').update(bytes).digest('hex');
  const db = new DatabaseSync(join(app.getPath('userData'), 'desktop', 'library.sqlite'));
  try {
    // Reject the migrated KV after SQLite has attempted to replace the active version in the same transaction.
    db.exec(`
      PRAGMA busy_timeout = 3000;
      CREATE TRIGGER smoke_reject_candidate_kv BEFORE INSERT ON documents
      WHEN NEW.namespace = 'pluginKV' AND NEW.item = '${STUDIO}:${digest}'
      BEGIN SELECT RAISE(ABORT, 'test plugin commit failure'); END;
    `);
    await expectError(call('plugins:updatePlugin', approved), 'PLUGIN_UPDATE_FAILED');
    const row = db.prepare("SELECT json_extract(body, '$.active.digest') AS digest FROM documents WHERE namespace = 'plugin' AND item = ?")
      .get(STUDIO);
    assert.equal(row?.digest, current.artifactSha256);
    db.exec('DROP TRIGGER smoke_reject_candidate_kv');
  } finally {
    db.close();
  }
  assert.deepEqual(await artifactFiles(), initialArtifacts, 'A rejected transaction must remove its unreferenced package');
  const active = installed(await invoke<PluginsSnapshot>('plugins:list'), STUDIO);
  assert.equal(active.version, current.version);
  assert.equal(active.state, 'ready');
  console.log('PASS SQLite rollback leaves the current version ready and removes the unreferenced package');
}

async function verifyTypeScriptExample(invoke: Smoke['invoke'], network: SmokePluginNetwork) {
  const fileName = `${TYPESCRIPT_EXAMPLE}-1.0.0.nmp`;
  network.selectedFile = join(network.fixtures, fileName);
  const preflight = await invoke<PluginImportPreflight>('plugins:preflightImport', { fileName, kindHint: 'nmp' });
  assert.equal(preflight.plugin?.id, TYPESCRIPT_EXAMPLE, preflight.error?.message);
  assert.equal(preflight.plugin?.installSource, 'localSigned');
  const added = await invoke<PluginsSnapshot>('plugins:confirmLocalInstall', { operationId: preflight.operationId });
  assert.equal(installed(added, TYPESCRIPT_EXAMPLE).state, 'installedDisabled');
  const enabled = await invoke<PluginsSnapshot>('plugins:setEnabled', { pluginId: TYPESCRIPT_EXAMPLE, enabled: true });
  assert.equal(installed(enabled, TYPESCRIPT_EXAMPLE).state, 'ready');
  const result = await searchCatalog(invoke, { kind: 'plugin', pluginId: TYPESCRIPT_EXAMPLE });
  assert.equal(result.partialError, null);
  assert.deepEqual(result.items.map(({ title }) => title), ['Nora 正弦波']);
  const discovery = await invoke<DiscoverSnapshot>('catalog:getDiscover', {
    section: 'recommend', scope: { kind: 'plugin', pluginId: TYPESCRIPT_EXAMPLE },
  });
  assert.deepEqual(discovery.playlists.map(({ name }) => name), ['Nora TypeScript 示例选集']);
  const detail = await invoke<PlaylistDetail>('catalog:getPlaylist', { playlistId: discovery.playlists[0].id });
  assert.deepEqual(detail.tracks.map(({ id }) => id), [result.items[0].id]);
  await invoke('plugins:uninstallPlugin', { pluginId: TYPESCRIPT_EXAMPLE, clearData: true });
  console.log('PASS compiled TypeScript SDK sample installs as a signed .nmp and serves search and playlist data');
}

export function pluginRunnerPids() {
  return app.getAppMetrics().filter(({ type, name }) => type === 'Utility' && name === 'NoraMusic plugin runner').map(({ pid }) => pid);
}

async function verifySlowCatalog(invoke: Smoke['invoke'], until: Smoke['until'], renderer: WebContents, network: SmokePluginNetwork) {
  const requestId = randomUUID();
  await renderer.executeJavaScript(`window.noraSmokeFastCatalog = false;
    window.noraSmokeStopCatalog = window.noraDesktop.subscribe('catalog.searchChanged', (state) => {
      if (state.requestId === ${JSON.stringify(requestId)} && !state.finished
          && state.providers.some((provider) => provider.status === 'loading')
          && state.items.some((item) => item.providerId === ${JSON.stringify(STUDIO)})) {
        window.noraSmokeFastCatalog = true;
      }
    });
    void 0;`);
  network.stallCatalog = true;
  const options = { scope: { kind: 'all' }, cursor: null, query: 'Nora' };
  const pending = invoke<CatalogSearchState>('catalog:search', { ...options, requestId });
  // Keep the promise handled while waiting for the independent progress event.
  void pending.catch(() => {});
  try {
    await until(async () => await renderer.executeJavaScript('window.noraSmokeFastCatalog'));
    const result = await pending;
    assert.equal(result.partialError?.code, 'CATALOG_PARTIAL_ERROR');
    assert.equal(result.providers.find(({ pluginId }) => pluginId === SESSIONS)?.status, 'error');
    assert.equal(result.items.length, 2);
  } finally {
    network.stallCatalog = false;
    await renderer.executeJavaScript('window.noraSmokeStopCatalog()');
  }
  const retried = await invoke<CatalogSearchState>('catalog:search', {
    ...options, requestId: randomUUID(), retryPluginId: SESSIONS,
  });
  assert.equal(retried.partialError, null);
  assert.equal(retried.items.length, 4);
  console.log('PASS progressive search, timed-out provider isolation and independent retry');
}

async function verifyReplacedSearch({ invoke, call, until, renderer, network }: Pick<Smoke, 'invoke' | 'call' | 'until' | 'renderer' | 'network'>) {
  const oldId = randomUUID();
  const newId = randomUUID();
  await renderer.executeJavaScript(`window.noraSmokeSearchEvents = [];
    window.noraSmokeStopSearch = window.noraDesktop.subscribe('catalog.searchChanged', (state) => {
      if ([${JSON.stringify(oldId)}, ${JSON.stringify(newId)}].includes(state.requestId)) {
        window.noraSmokeSearchEvents.push({ id: state.requestId, finished: state.finished });
      }
    });
    void 0;`);
  const started = network.catalogStalls;
  const cancelled = network.catalogCancellations;
  network.stallCatalog = true;
  const pending = expectError(call('catalog:search', {
    query: 'Nora', scope: { kind: 'plugin', pluginId: SESSIONS }, cursor: null, requestId: oldId,
  }), 'CANCELLED');
  void pending.catch(() => {});
  try {
    await until(async () => network.catalogStalls > started);
    const current = await invoke<CatalogSearchState>('catalog:search', {
      query: '节拍', scope: { kind: 'plugin', pluginId: STUDIO }, cursor: null, requestId: newId,
    });
    await pending;
    await until(async () => network.catalogCancellations > cancelled);
    await until(async () => await renderer.executeJavaScript(
      `window.noraSmokeSearchEvents.some(({ id, finished }) => id === ${JSON.stringify(newId)} && finished)`));
    const events: { id: string; finished: boolean }[] = await renderer.executeJavaScript('window.noraSmokeSearchEvents');
    assert(!events.some(({ id, finished }) => id === oldId && finished), 'A cancelled search must not publish final results');
    assert.deepEqual(current.items.map(({ title, providerId }) => ({ title, providerId })), [
      { title: 'Nora 节拍示例', providerId: STUDIO },
    ]);
  } finally {
    network.stallCatalog = false;
    await renderer.executeJavaScript('window.noraSmokeStopSearch()');
  }
  console.log('PASS replacing a query cancels the old provider request and publishes only the new final result');
}

async function verifySharedTrack(invoke: Smoke['invoke'], read: Smoke['read']) {
  const run = (scope: CatalogScope) => invoke<CatalogSearchState>('catalog:search', {
    query: '试听一', scope, cursor: null, requestId: randomUUID(),
  });
  const merged = await run({ kind: 'all' });
  assert.equal(merged.items.length, 1);
  const [track] = merged.items;
  assert.deepEqual(merged.providers.map(({ resultCount }) => resultCount), [1, 1]);
  assert.deepEqual(track.providerIds?.slice().sort(), [SESSIONS, STUDIO]);
  assert.deepEqual(track.qualities?.slice().sort(), ['128k', '320k']);
  const first = await run({ kind: 'plugin', pluginId: SESSIONS });
  await invoke('library:setFavorite', { key: first.items[0].key, favorite: true });
  try {
    const second = await run({ kind: 'plugin', pluginId: STUDIO });
    assert.equal(second.items[0]?.id, track.id);
    const { library } = await read();
    const favorites = library.playlists.find(({ systemFavorites }) => systemFavorites);
    assert.deepEqual(favorites?.trackIds.filter((id) => id === second.items[0].id), [track.id]);
  } finally {
    await invoke('library:setFavorite', { key: track.key, favorite: false });
  }
  console.log('PASS duplicate track results merge across two providers and share one favorite');
  return track.id;
}

async function verifyCatalogLimits(invoke: Smoke['invoke'], network: SmokePluginNetwork) {
  for (const [query, code] of [
    ['Nora unauthorized origin', 'PLUGIN_PERMISSION_REQUIRED'],
    ['Nora oversized response', 'UNKNOWN'],
  ] as const) {
    const result = await invoke<CatalogSearchState>('catalog:search', {
      scope: { kind: 'all' }, cursor: null, query, requestId: randomUUID(),
    });
    assert.equal(result.partialError?.code, 'CATALOG_PARTIAL_ERROR');
    assert.equal(result.providers.find(({ pluginId }) => pluginId === SESSIONS)?.error?.code, code);
    assert.equal(result.providers.find(({ pluginId }) => pluginId === STUDIO)?.status, 'empty');
  }
  assert.equal(network.unapprovedCatalogConnections, 0);
  assert.equal(network.oversizedCatalogReads, 1);
  const healthy = await searchCatalog(invoke);
  assert.equal(healthy.partialError, null);
  assert.equal(healthy.items.length, 4);
  console.log('PASS catalog authorization and response size limits isolate a provider and allow subsequent searches');
}

async function verifyLxSwitch(
  { invoke, call, until, network, audio, read }: Omit<Smoke, 'renderer'>,
  oldSourceId: string,
  newSourceId: string,
  track: CatalogSearchState['items'][number],
  unusedSourceId: string,
) {
  await invoke('sources:activate', { sourceId: oldSourceId });
  const active = await invoke<SourcesSnapshot>('sources:activate', { sourceId: newSourceId });
  assert.deepEqual(active.activeSourceIds, [oldSourceId, newSourceId]);
  const started = network.lookupRequests;
  const cancelled = network.lookupCancellations;
  const offset = network.audioPaths.length;
  network.lookupMode = 'stall';
  const pending = expectError(call('player:playTrack', { key: track.key }), 'CANCELLED');
  void pending.catch(() => {});
  try {
    await until(async () => network.lookupRequests > started);
    assert.equal((await read()).player.status, 'resolving');
    const afterRemoval = await invoke<SourcesSnapshot>('sources:removeSource', { sourceId: unusedSourceId });
    assert.equal(afterRemoval.activeSourceId, oldSourceId);
    assert.equal(afterRemoval.sourceEpoch, active.sourceEpoch);
    assert.equal(network.lookupRequests, started + 1);
    assert.equal(network.lookupCancellations, cancelled);
    const switched = await invoke<SourcesSnapshot>('sources:reorderActive', { sourceIds: [newSourceId, oldSourceId] });
    assert.equal(switched.activeSourceId, newSourceId);
    assert(switched.sourceEpoch > active.sourceEpoch);
    await pending;
    await until(async () => network.lookupCancellations > cancelled);
    await until(async () => {
      const { player } = await read();
      if (player.error) throw new Error(`Playback after changing LX: ${player.error.code} ${player.error.message}`);
      return player.track?.id === track.id && player.status === 'playing' && player.positionMs > 250
        && audio.webContents.isCurrentlyAudible();
    });
    const requests = network.audioPaths.slice(offset);
    assert(requests.length > 0 && requests.every((path) => path.endsWith('/tone-alternate.wav')));
  } finally {
    network.lookupMode = 'approved';
  }
  console.log('PASS removing an unrelated source preserves the active lookup, then switching cancels it and uses the replacement');
}

async function verifyOnlineSleepRecovery({ invoke, until, network, audio, read }: Smoke) {
  const before = await read();
  powerMonitor.emit('suspend');
  const suspended = await read();
  assert.equal(suspended.player.status, 'paused');
  assert.equal(suspended.player.playId, before.player.playId);
  assert.equal(suspended.player.track?.id, before.player.track?.id);
  assert(suspended.player.positionMs >= before.player.positionMs);
  assert.equal(suspended.player.seekable, false);
  await until(async () => !audio.webContents.isCurrentlyAudible());

  const requests = network.audioPaths.length;
  powerMonitor.emit('resume');
  const awake = await read();
  assert.deepEqual(awake.player, suspended.player);
  assert.equal(awake.sources.activeSourceId, before.sources.activeSourceId);
  assert.equal(network.audioPaths.length, requests);
  await invoke('player:resume');
  await until(async () => {
    const { player } = await read();
    if (player.status !== 'playing' || player.playId !== before.player.playId) return false;
    assert(player.positionMs >= suspended.player.positionMs, 'Playback must begin at the saved position');
    return audio.webContents.isCurrentlyAudible();
  });
  assert(network.audioPaths.length > requests, 'Resume should open a new upstream media request');
  console.log('PASS power notifications pause online playback and resume from the same position on a new stream');
}

async function verifySleepCancelsLookup(
  { call, until, network, read }: Smoke,
  track: CatalogSearchState['items'][number],
) {
  const started = network.lookupRequests;
  const cancelled = network.lookupCancellations;
  network.lookupMode = 'stall';
  const play = expectError(call('player:playTrack', { key: track.key }), 'CANCELLED');
  void play.catch(() => {});
  try {
    await until(async () => network.lookupRequests > started);
    powerMonitor.emit('suspend');
    await play;
    await until(async () => network.lookupCancellations > cancelled);
    powerMonitor.emit('resume');
    const { player } = await read();
    assert.equal(player.status, 'paused');
    assert.equal(player.track?.id, track.id);
    assert.equal(network.lookupRequests, started + 1);
  } finally {
    network.lookupMode = 'approved';
  }
  console.log('PASS suspend cancels an in-flight LX lookup without automatically restarting it on wake');
}

async function verifyPlaylistPlayback(
  { invoke, call, until, network, read, audio }: Smoke,
  playlist: PlaylistDetail,
  nextTrack: CatalogSearchState['items'][number],
) {
  const payload = { playlistId: playlist.playlist.id };
  const beforePages = network.playlistContinuations;
  await invoke('player:playPlaylist', payload);
  const queued = await read();
  assert.equal(network.playlistContinuations, beforePages + 1);
  assert.deepEqual([queued.queue.current, ...queued.queue.upcoming].map((item) => item?.track.id), playlist.tracks.map(({ id }) => id));
  await until(async () => {
    const { player } = await read();
    return player.playId === queued.player.playId && player.status === 'playing' && player.seekable
      && audio.webContents.isCurrentlyAudible();
  });

  try {
    network.playlistMode = 'unavailable';
    await expectError(call('player:playPlaylist', payload), 'UNKNOWN');
    const failed = await read();
    assert.equal(failed.player.playId, queued.player.playId);
    assert.deepEqual(failed.queue, queued.queue);

    const started = network.playlistContinuations;
    const cancelled = network.playlistCancellations;
    network.playlistMode = 'stall';
    const superseded = expectError(call('player:playPlaylist', payload), 'CANCELLED');
    void superseded.catch(() => {});
    await until(async () => network.playlistContinuations > started);
    assert.deepEqual((await read()).queue, queued.queue);
    const selected = await invoke<PlayerSnapshot>('player:playTrack', { key: nextTrack.key });
    await superseded;
    await until(async () => network.playlistCancellations > cancelled);
    assert.equal((await read()).player.playId, selected.playId);
    assert.equal((await read()).player.track?.id, nextTrack.id);
  } finally {
    network.playlistMode = 'approved';
  }
  console.log('PASS playlist playback queues all pages, preserves the queue on failure, and cancels a superseded load');
}

async function verifyNonSeekablePlayback(
  { invoke, call, until, network, read, audio }: Smoke,
  track: CatalogSearchState['items'][number],
) {
  network.ignoreAudioRanges = true;
  const requests = network.audioRanges.length;
  try {
    const started = await invoke<PlayerSnapshot>('player:playTrack', { key: track.key });
    await until(async () => {
      const { player } = await read();
      if (player.error) throw new Error(`Non-seekable audio: ${player.error.code} ${player.error.message}`);
      return player.playId === started.playId && player.status === 'playing' && player.positionMs > 350
        && audio.webContents.isCurrentlyAudible();
    }, 'audible playback without Range');
    assert(network.audioRanges.slice(requests).includes('bytes=0-'), 'The upstream must have ignored an actual Range request');
    const { player } = await read();
    assert.equal(player.seekable, false);
    assert(player.unseekableReason);
    await expectError(call('player:seek', { playId: player.playId, positionMs: 4200 }), 'MEDIA_UNSEEKABLE');
    await until(async () => {
      const { player } = await read();
      if (player.error) throw new Error(`Non-seekable audio: ${player.error.code} ${player.error.message}`);
      return player.status === 'ended';
    }, 'the non-seekable track to end', 12_000);
    const initialOpens = network.audioPaths.length;
    await invoke('player:resume');
    await until(async () => {
      const { player } = await read();
      if (player.error) throw new Error(`Restarting non-seekable audio: ${player.error.code} ${player.error.message}`);
      if (player.status !== 'playing') return false;
      assert(player.positionMs < 2000, 'Replay must start near the beginning');
      return player.playId === started.playId && audio.webContents.isCurrentlyAudible();
    }, 'audible replay without Range');
    assert(network.audioPaths.length > initialOpens, 'Replay should open a new upstream request');
  } finally {
    network.ignoreAudioRanges = false;
  }
  console.log('PASS audio with no upstream Range support plays and can restart, while seek stays disabled');
}

export async function restorePlugins(smoke: Smoke): Promise<void> {
  const { invoke, until } = smoke;
  await until(async () => installed(await invoke<PluginsSnapshot>('plugins:list'), STUDIO).state === 'ready');
  const state = await invoke<PluginsSnapshot>('plugins:list');
  assert.equal(installed(state, STUDIO).version, '1.1.0');
  assert.equal(installed(state, STUDIO).previousVersion, '1.0.0');
  assert.equal((await artifactFiles()).length, 4, 'Startup should prune the orphan and keep the three active and one rollback package');
  assert.equal(installed(state, SESSIONS).state, 'installedDisabled');
  assert.equal(installed(state, SESSIONS).permissions[0].granted, false);
  assert.equal(state.repos.find(({ url }) => url === REGISTRY)?.pluginCount, 2);
  const sources = await invoke<SourcesSnapshot>('sources:list');
  assert(sources.activeSourceId);
  assert.deepEqual(sources.lxImporter, { pluginId: LUOXUE_SOURCE_ID, state: 'ready', importOnly: true });
  const script = sources.sources.find(({ id }) => id === sources.activeSourceId);
  assert(script?.pluginId === LUOXUE_SOURCE_ID && script.originType === 'file');
  assert.deepEqual(script.pendingOrigins, []);
  assert.deepEqual(script.approvedOrigins, [SOURCE_HOST]);
  const migrated = await searchCatalog(invoke);
  assert.deepEqual(migrated.providers.map(({ pluginId }) => pluginId), [STUDIO]);
  assert.equal(migrated.items[0]?.album, '合成音频 · 已迁移');
  const rolledBack = await invoke<PluginsSnapshot>('plugins:rollbackPlugin', { pluginId: STUDIO });
  assert.equal(installed(rolledBack, STUDIO).version, '1.0.0');
  assert.equal((await searchCatalog(invoke)).items[0]?.album, '合成音频 · 初版');
  assert.deepEqual(await artifactFiles(), installedArtifactFiles(rolledBack));
  console.log('PASS restart restores plugin and LX state, removes a legacy orphan, and preserves the rollback package and KV');

  await verifyLastSourceRemoval(smoke, script, migrated.items[0]);
}

async function verifyLastSourceRemoval(
  smoke: Smoke, script: SourcesSnapshot['sources'][number], track: CatalogSearchState['items'][number],
) {
  const { invoke, call, read, until, audio } = smoke;
  const { player } = await read();
  assert(player.track?.key.kind === 'local');
  const local = await invoke<PlayerSnapshot>('player:playTrack', { key: player.track.key });
  const localStillPlaying = async (after: number) => {
    const { player } = await read();
    return player.playId === local.playId && player.status === 'playing'
      && player.positionMs > after && audio.webContents.isCurrentlyAudible();
  };
  await until(() => localStillPlaying(0), 'audible local playback before removing the last source');
  const positionBeforeRemoval = (await read()).player.positionMs;
  await invoke('plugins:uninstallPlugin', { pluginId: LUOXUE_SOURCE_ID });
  const empty = await read();
  assert.deepEqual(empty.sources.sources, []);
  assert.equal(empty.sources.activeSourceId, null);
  assert.equal(empty.sources.installHint?.repoId, OFFICIAL_REPO_ID);
  await until(() => localStillPlaying(positionBeforeRemoval), 'local playback to continue after removing the last music source');
  const missing = await expectError(call('player:playTrack', { key: track.key }), 'SOURCE_REQUIRED');
  assert.equal(missing.action, 'openPlugins');
  assert.equal(missing.targetId, OFFICIAL_REPO_ID);

  await installSourceFixture(smoke, LUOXUE_SOURCE_ID, LX_IMPORT_FIXTURE_VERSION);
  assert.deepEqual((await read()).sources.sources, []);
  await invoke('plugins:setEnabled', { pluginId: LUOXUE_SOURCE_ID, enabled: true });
  const restored = (await read()).sources;
  assert.equal(restored.activeSourceId, null);
  assert.deepEqual(restored.sources.find(({ id }) => id === script.id), { ...script, active: false });
  await invoke('sources:activate', { sourceId: script.id });
  const resumed = await invoke<PlayerSnapshot>('player:resume');
  await until(async () => {
    const { player } = await read();
    return player.playId === resumed.playId && player.track?.id === track.id && player.status === 'playing'
      && player.positionMs > 250 && audio.webContents.isCurrentlyAudible();
  }, 'audible playback through the recovered LX script');

  await invoke('plugins:uninstallPlugin', { pluginId: LUOXUE_SOURCE_ID });
  await until(async () => {
    const { player, sources } = await read();
    return sources.activeSourceId === null && sources.installHint?.repoId === OFFICIAL_REPO_ID
      && player.playId === resumed.playId && player.status === 'paused' && !audio.webContents.isCurrentlyAudible();
  }, 'online playback to stop when its LX adapter is removed');
  console.log('PASS removing the last source restores the store hint, preserves local playback and LX settings, and stops affected online playback');

  // The packaged and installer checks reuse this profile with an active imported source.
  await installSourceFixture(smoke, LUOXUE_SOURCE_ID, LX_IMPORT_FIXTURE_VERSION);
  await invoke('plugins:setEnabled', { pluginId: LUOXUE_SOURCE_ID, enabled: true });
  await invoke('sources:activate', { sourceId: script.id });
  const paused = await invoke<PlayerSnapshot>('player:playTrack', { key: player.track.key });
  await until(async () => (await read()).player.status === 'playing');
  await invoke('player:seek', { playId: paused.playId, positionMs: player.positionMs });
  await until(async () => (await read()).player.positionMs >= player.positionMs);
  await invoke('player:pause');
}

async function searchCatalog(invoke: Smoke['invoke'], scope: CatalogScope = { kind: 'all' }, cursor: string | null = null) {
  return await invoke<CatalogSearchState>('catalog:search', { scope, cursor, query: 'Nora', requestId: randomUUID() });
}

function installed(state: PluginsSnapshot, pluginId: string) {
  const result = state.plugins.find(({ id, installed }) => id === pluginId && installed);
  assert(result, `Expected installed package: ${pluginId}`);
  return result;
}

function artifactFile(plugin: PluginDTO): string {
  return `${plugin.artifactSha256}.nmp`;
}

function installedArtifactFiles(state: PluginsSnapshot): string[] {
  return state.plugins.filter((plugin) => plugin.installed).map(artifactFile).sort();
}

function artifactDirectory(): string {
  return join(app.getPath('userData'), 'desktop', 'plugins', 'artifacts');
}

export async function artifactFiles(): Promise<string[]> {
  return (await readdir(artifactDirectory())).sort();
}

function imageWidth(renderer: WebContents, url: string): Promise<number> {
  return renderer.executeJavaScript(`new Promise((resolve) => {
    const image = new Image();
    image.onload = () => resolve(image.naturalWidth);
    image.onerror = () => resolve(0);
    image.src = ${JSON.stringify(url)} + '?smoke=' + Math.random();
  })`);
}

async function expectError(action: Promise<Result<unknown>>, code: DesktopError['code']) {
  const response = await action;
  assert(!response.ok, `Expected ${code}`);
  assert.equal(response.error.code, code, response.error.message);
  return response.error;
}

type Request = Parameters<NetworkBroker['request']>[0];
export class SmokePluginNetwork extends NetworkBroker {
  stage = 'seed';
  selectedFile?: string;
  readonly audioRanges: string[] = [];
  readonly audioPaths: string[] = [];
  ignoreAudioRanges = false;
  coverRequests = 0;
  stallCatalog = false;
  catalogStalls = 0;
  catalogCancellations = 0;
  playlistMode: 'approved' | 'stall' | 'unavailable' = 'approved';
  playlistContinuations = 0;
  playlistCancellations = 0;
  lookupMode: 'approved' | 'stall' | 'unapproved' = 'approved';
  lookupRequests = 0;
  lookupCancellations = 0;
  unapprovedMediaRequests = 0;
  unapprovedCatalogConnections = 0;
  oversizedCatalogReads = 0;
  artifactRequests = 0;
  artifactFailure?: 'unavailable' | 'digest';

  constructor(readonly fixtures: string) { super(); }

  override async request(options: Request): Promise<Response> {
    const { url, authorize, signal, method, headers } = options;
    signal?.throwIfAborted();
    const parsed = new URL(url);
    if (parsed.origin === UNAPPROVED_MEDIA_ORIGIN) this.unapprovedMediaRequests++;
    authorize(parsed.origin);
    if (parsed.origin === UNAPPROVED_CATALOG_ORIGIN) this.unapprovedCatalogConnections++;
    const read = async (file: string, mime: string) =>
      new Response(new Uint8Array(await readFile(join(this.fixtures, file))), { headers: { 'Content-Type': mime } });
    if (url === REGISTRY) return await read(join(this.stage, 'registry.json'), 'application/json');
    if (parsed.origin === new URL(REGISTRY).origin && /^\/[a-z-]+\/[\w.-]+\.nmp$/.test(parsed.pathname)) {
      this.artifactRequests++;
      if (this.artifactFailure === 'unavailable') return new Response(null, { status: 503 });
      if (this.artifactFailure === 'digest') return new Response('truncated artifact');
      return await read(parsed.pathname.slice(1), 'application/octet-stream');
    }
    if (url === `${EXAMPLES}/catalog-sessions/catalog.json`) {
      if (this.stallCatalog) {
        this.catalogStalls++;
        try { await delay(8500, undefined, { signal }); }
        finally { if (signal?.aborted) this.catalogCancellations++; }
      }
      return await read('catalog.json', 'application/json');
    }
    if (url === `${EXAMPLES}/catalog-sessions/catalog.json?continuation=1`) {
      this.playlistContinuations++;
      if (this.playlistMode === 'unavailable') return new Response(null, { status: 503 });
      if (this.playlistMode === 'stall') {
        try { await delay(8500, undefined, { signal }); }
        finally { if (signal?.aborted) this.playlistCancellations++; }
      }
      return await read('catalog.json', 'application/json');
    }
    if (url === `${EXAMPLES}/catalog-sessions/oversized.json`) {
      this.oversizedCatalogReads++;
      return new Response(new Uint8Array(512 * 1024 + 1));
    }
    if (url === `${EXAMPLES}/lx/nora-sample.js`) return await read('nora-sample.js', 'text/javascript');
    if (url === `${EXAMPLES}/lx/nora-sample-alternate.js`) return await read('nora-sample-alternate.js', 'text/javascript');
    if (url === `${EXAMPLES}/lx/nora-sample-refresh.js`) return await read('nora-sample-refresh.js', 'text/javascript');
    if (url === `${EXAMPLES}/lx/nora-sample-lookup.js`) return await read('nora-sample-lookup.js', 'text/javascript');
    const lxLookup = url === `${EXAMPLES}/demo-media/lx-lookup.json`;
    if (lxLookup || url === `${EXAMPLES}/demo-media/lookup.json`) {
      if (lxLookup && (headers?.['x-api-key'] !== 'fixture-key' || headers['x-request-id'] !== 'fixture-request')) {
        return new Response(null, { status: 401 });
      }
      this.lookupRequests++;
      if (this.lookupMode === 'stall') {
        try { await delay(8500, undefined, { signal }); }
        finally { if (signal?.aborted) this.lookupCancellations++; }
      }
      const base = this.lookupMode === 'unapproved' ? UNAPPROVED_MEDIA_ORIGIN : `${EXAMPLES}/demo-media`;
      return Response.json({ url: `${lxLookup ? base.replace('https:', 'http:') : base}/tone.wav` });
    }
    if (url === `${EXAMPLES}/demo-media/cover.png`) {
      this.coverRequests++;
      return await read('cover.png', 'image/png');
    }
    if (url === `${EXAMPLES}/demo-media/tone-expired.wav`) {
      this.audioPaths.push(parsed.pathname);
      return new Response(null, { status: 403 });
    }
    if (url === `${UNAPPROVED_MEDIA_ORIGIN}/tone.wav`) {
      // Have the fixture broker apply the media policy again at the redirect target.
      return await this.request({ ...options, url: `${REDIRECT_MEDIA_ORIGIN}/tone.wav` });
    }
    if (url === `${EXAMPLES}/demo-media/tone.wav` || url === `${EXAMPLES}/demo-media/tone-alternate.wav`
      || url === `${REDIRECT_MEDIA_ORIGIN}/tone.wav`) {
      assert.equal(headers?.accept, 'audio/wav', 'The media request must carry its declared header');
      this.audioPaths.push(parsed.pathname);
      const tone = await readFile(join(this.fixtures, 'tone.wav'));
      const range = headers?.range;
      if (range) this.audioRanges.push(range);
      if (this.ignoreAudioRanges) {
        return new Response(method === 'HEAD' ? null : new Uint8Array(tone), {
          headers: { 'Content-Type': 'audio/wav', 'Content-Length': String(tone.length) },
        });
      }
      const match = /^bytes=(\d+)-(\d*)$/.exec(range ?? '');
      const start = match ? Number(match[1]) : 0;
      const end = match?.[2] ? Math.min(Number(match[2]), tone.length - 1) : tone.length - 1;
      const responseHeaders = new Headers({ 'Content-Type': 'audio/wav', 'Accept-Ranges': 'bytes' });
      if ((range && !match) || start > end) {
        responseHeaders.set('Content-Range', `bytes */${tone.length}`);
        return new Response(null, { status: 416, headers: responseHeaders });
      }
      const bytes = tone.subarray(start, end + 1);
      responseHeaders.set('Content-Length', String(bytes.length));
      if (range) responseHeaders.set('Content-Range', `bytes ${start}-${end}/${tone.length}`);
      return new Response(method === 'HEAD' ? null : new Uint8Array(bytes), {
        status: range ? 206 : 200, headers: responseHeaders,
      });
    }
    throw new Error(`Unexpected smoke network request: ${url}`);
  }
}
