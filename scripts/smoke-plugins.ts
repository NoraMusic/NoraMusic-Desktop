import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { app, powerMonitor, type BrowserWindow, type WebContents } from 'electron';
import type {
  BootstrapSnapshot, CatalogScope, CatalogSearchState, DesktopError, DiscoverSnapshot, MusicSourceDTO,
  PlayerSnapshot, PlaylistDetail, PluginDTO, PluginImportPreflight, PluginsSnapshot, Result, SourcesSnapshot,
} from '../src/shared';
import { NetworkBroker } from '../src/main/plugin/network';

export const STUDIO = 'com.noramusic.examples.studio';
export const SESSIONS = 'com.noramusic.examples.sessions';
const TYPESCRIPT_EXAMPLE = 'com.noramusic.examples.typescript';
export const SOURCE_HOST = 'https://raw.githubusercontent.com';
export const EXAMPLES = `${SOURCE_HOST}/mynora-dot/NoraMusic-Plugins/main/examples`;
const REGISTRY = 'https://packages.noramusic.example/registry.json';
const UNAPPROVED_MEDIA_ORIGIN = 'https://unapproved-media.noramusic.example';
const UNAPPROVED_CATALOG_ORIGIN = 'https://unapproved-catalog.noramusic.example';
const PUBLISHER_PERMISSION = 'catalog.read';

export interface Smoke {
  invoke<T>(channel: string, payload?: unknown): Promise<T>;
  call<T>(channel: string, payload?: unknown): Promise<Result<T>>;
  read(): Promise<BootstrapSnapshot>;
  until(predicate: () => Promise<boolean>): Promise<void>;
  network: SmokePluginNetwork;
  audio: BrowserWindow;
  renderer: WebContents;
}

export async function installPluginFixtures({ invoke, call, network }: Pick<Smoke, 'invoke' | 'call' | 'network'>) {
  const repositories = await invoke<PluginsSnapshot>('plugins:addRepo', { name: 'Nora 测试源', url: REGISTRY });
  const [repo] = repositories.repos;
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
  const playlist = await invoke<PlaylistDetail>('catalog:getPlaylist', { playlistId: ranks[0].playlistId });
  assert.equal(playlist.tracks.length, 3);
  assert.equal(playlist.playlist.trackCount, 3);
  const cover = playlist.playlist.artwork.url;
  assert.match(cover, /^app:\/\/noramusic\/catalog-art\/[a-f0-9]{64}$/);
  assert.equal(await imageWidth(renderer, cover), 64);
  assert.equal(network.coverRequests, 1);
  await verifySlowCatalog(invoke, until, renderer, network);
  await verifyReplacedSearch({ invoke, call, until, renderer, network });
  const sharedTrackId = await verifySharedTrack(invoke, read);
  await verifyCatalogLimits(invoke, network);

  const fileName = 'nora-sample.js';
  network.selectedFile = join(network.fixtures, fileName);
  const lx = await invoke<PluginImportPreflight>('plugins:preflightImport', { fileName, kindHint: 'js' });
  assert.equal(lx.fileKind, 'lx_js');
  const source = await invoke<MusicSourceDTO>('sources:importFromFile', { fileName });
  assert.equal(source.scriptDigest, lx.sourceDraft?.scriptDigest);
  assert.deepEqual(source.pendingOrigins, [SOURCE_HOST]);
  const fromUrl = await invoke<MusicSourceDTO>('sources:importFromUrl', { url: `${EXAMPLES}/lx/nora-sample-alternate.js` });
  assert.notEqual(fromUrl.scriptDigest, source.scriptDigest);
  assert.equal(fromUrl.originType, 'url');
  await expectError(call('sources:activate', { sourceId: source.id }), 'PLUGIN_PERMISSION_REQUIRED');
  await invoke('sources:approveOrigins', { sourceId: source.id, origins: [SOURCE_HOST] });
  const sources = await invoke<SourcesSnapshot>('sources:activate', { sourceId: source.id });
  assert.equal(sources.activeSourceId, source.id);
  assert.deepEqual(sources.sources.find(({ id }) => id === source.id)?.platforms.sort(), ['kw', 'tx']);

  const track = second.items.find(({ id }) => id === sharedTrackId);
  assert(track, 'The shared track must still be playable after a single-provider search');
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
  await invoke('sources:approveOrigins', { sourceId: fromUrl.id, origins: [SOURCE_HOST] });
  const lookup = await invoke<MusicSourceDTO>('sources:importFromUrl', { url: `${EXAMPLES}/lx/nora-sample-lookup.js` });
  await invoke('sources:approveOrigins', { sourceId: lookup.id, origins: [SOURCE_HOST] });
  const nextTrack = second.items.find(({ providerId }) => providerId === STUDIO)!;
  await verifyLxSwitch({ invoke, call, until, network, audio, read }, lookup.id, fromUrl.id, nextTrack);
  const checkedSource = await invoke<MusicSourceDTO>('sources:testSource', { sourceId: fromUrl.id });
  assert.equal(checkedSource.lastTest?.status, 'sample_ok');
  await invoke('sources:deactivate');
  await until(async () => (await read()).player.status === 'paused' && !audio.webContents.isCurrentlyAudible());
  await expectError(call('player:resume'), 'SOURCE_REQUIRED');
  await invoke('sources:activate', { sourceId: lookup.id });
  await verifySleepCancelsLookup(smoke, nextTrack);
  network.lookupMode = 'unapproved';
  const denied = await expectError(call('player:playTrack', { key: nextTrack.key }), 'PLUGIN_PERMISSION_REQUIRED');
  assert.equal(denied.targetId, lookup.id);
  const newPermission = (await invoke<SourcesSnapshot>('sources:list')).sources.find(({ id }) => id === lookup.id);
  assert.deepEqual(newPermission?.pendingOrigins, [UNAPPROVED_MEDIA_ORIGIN]);
  assert.equal(network.unapprovedMediaRequests, 0);
  console.log('PASS an LX lookup of an unapproved media origin requests consent before any media connection');

  const refresh = await invoke<MusicSourceDTO>('sources:importFromUrl', { url: `${EXAMPLES}/lx/nora-sample-refresh.js` });
  await invoke('sources:approveOrigins', { sourceId: refresh.id, origins: [SOURCE_HOST] });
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
  await invoke('sources:activate', { sourceId: source.id });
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
) {
  const active = await invoke<SourcesSnapshot>('sources:activate', { sourceId: oldSourceId });
  const started = network.lookupRequests;
  const cancelled = network.lookupCancellations;
  const offset = network.audioPaths.length;
  network.lookupMode = 'stall';
  const pending = expectError(call('player:playTrack', { key: track.key }), 'CANCELLED');
  void pending.catch(() => {});
  try {
    await until(async () => network.lookupRequests > started);
    assert.equal((await read()).player.status, 'resolving');
    const switched = await invoke<SourcesSnapshot>('sources:activate', { sourceId: newSourceId });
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
  console.log('PASS switching LX cancels an active lookup and starts playback using the new source');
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
    return player.status === 'playing' && player.playId === before.player.playId
      && player.positionMs >= suspended.player.positionMs && audio.webContents.isCurrentlyAudible();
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
  await until(async () => (await read()).player.status === 'playing' && audio.webContents.isCurrentlyAudible());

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

export async function restorePlugins({ invoke, until }: Smoke): Promise<void> {
  await until(async () => installed(await invoke<PluginsSnapshot>('plugins:list'), STUDIO).state === 'ready');
  const state = await invoke<PluginsSnapshot>('plugins:list');
  assert.equal(installed(state, STUDIO).version, '1.1.0');
  assert.equal(installed(state, STUDIO).previousVersion, '1.0.0');
  assert.equal((await artifactFiles()).length, 3, 'Startup should prune the orphan and keep the two active and one rollback package');
  assert.equal(installed(state, SESSIONS).state, 'installedDisabled');
  assert.equal(installed(state, SESSIONS).permissions[0].granted, false);
  assert.equal(state.repos[0].pluginCount, 2);
  const sources = await invoke<SourcesSnapshot>('sources:list');
  assert(sources.activeSourceId);
  assert.deepEqual(sources.sources.find(({ id }) => id === sources.activeSourceId)?.approvedOrigins, [SOURCE_HOST]);
  const migrated = await searchCatalog(invoke);
  assert.deepEqual(migrated.providers.map(({ pluginId }) => pluginId), [STUDIO]);
  assert.equal(migrated.items[0]?.album, '合成音频 · 已迁移');
  const rolledBack = await invoke<PluginsSnapshot>('plugins:rollbackPlugin', { pluginId: STUDIO });
  assert.equal(installed(rolledBack, STUDIO).version, '1.0.0');
  assert.equal((await searchCatalog(invoke)).items[0]?.album, '合成音频 · 初版');
  assert.deepEqual(await artifactFiles(), installedArtifactFiles(rolledBack));
  console.log('PASS restart restores plugin and LX state, removes a legacy orphan, and preserves the rollback package and KV');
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

async function artifactFiles(): Promise<string[]> {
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
    if (url === `${EXAMPLES}/demo-media/lookup.json`) {
      this.lookupRequests++;
      if (this.lookupMode === 'stall') {
        try { await delay(8500, undefined, { signal }); }
        finally { if (signal?.aborted) this.lookupCancellations++; }
      }
      const base = this.lookupMode === 'unapproved' ? UNAPPROVED_MEDIA_ORIGIN : `${EXAMPLES}/demo-media`;
      return Response.json({ url: `${base}/tone.wav` });
    }
    if (url === `${EXAMPLES}/demo-media/cover.png`) {
      this.coverRequests++;
      return await read('cover.png', 'image/png');
    }
    if (url === `${EXAMPLES}/demo-media/tone-expired.wav`) {
      this.audioPaths.push(parsed.pathname);
      return new Response(null, { status: 403 });
    }
    if (url === `${EXAMPLES}/demo-media/tone.wav` || url === `${EXAMPLES}/demo-media/tone-alternate.wav`) {
      assert.equal(headers?.accept, 'audio/wav', 'The LX media request must carry its declared header');
      this.audioPaths.push(parsed.pathname);
      const tone = await readFile(join(this.fixtures, 'tone.wav'));
      const range = headers?.range;
      if (range) this.audioRanges.push(range);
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
