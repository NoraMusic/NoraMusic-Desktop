import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { CatalogSearchState, MusicSourceDTO, PlayerSnapshot } from '../src/shared';
import type { HostMusicSourceDTO, HostPluginsSnapshot as PluginsSnapshot, HostSourcesSnapshot as SourcesSnapshot } from '../src/main/contracts/plugin';
import { SHIPHUB_APP_PATH, SHIPHUB_BASE_URL, shipHubPlatform } from '../src/main/distribution/shipHub';
import { compareVersions } from '../src/main/plugin/manifest';
import { NetworkBroker } from '../src/main/plugin/network';
import { OFFICIAL_REPO_ID } from '../src/main/plugin/repositories';
import { CERU_SOURCE_ID, LUOXUE_SOURCE_ID } from '../src/main/plugin/sourcePackage';
import { artifactFiles, EXAMPLES, SmokePluginNetwork, SOURCE_HOST, SOURCE_PERMISSION, STUDIO, SESSIONS, type Smoke } from './smoke-plugins';

const catalogs = [STUDIO, SESSIONS];
const sources = [LUOXUE_SOURCE_ID, CERU_SOURCE_ID];
const shipHubBase = process.env.SHIPHUB_BASE_URL?.trim().replace(/\/+$/, '') || SHIPHUB_BASE_URL;
const shipHubAppUrl = `${shipHubBase}${SHIPHUB_APP_PATH}`;
const storeUrl = new URL(`${shipHubAppUrl}/assets`);
const updateUrl = `${shipHubAppUrl}/updates/latest`;
const detailPrefix = `${storeUrl.pathname}/plugin/`;
const releaseAsset = /^\/NoraMusic\/NoraMusic-Plugins\/releases\/download\/(official-preview(?:-rejected|-update|-importer)?)\/([\w.-]+\.nmp)$/;

type StoreSmoke = Pick<Smoke, 'invoke' | 'call' | 'read' | 'until'> & { audible(): Promise<boolean> };

export async function smokeOfficialStore(
  smoke: StoreSmoke, { preview, restarting = false }: { preview?: OfficialStoreFixtureNetwork; restarting?: boolean },
): Promise<void> {
  const { invoke, call, until, read, audible } = smoke;
  const ids = preview ? [...catalogs, ...sources] : [LUOXUE_SOURCE_ID];
  if (preview) await invoke('settings:patch', { autoCache: false });
  const initial = await invoke<PluginsSnapshot>('plugins:list');
  officialRepo(initial);
  await until(async () => {
    const repo = officialRepo(await invoke<PluginsSnapshot>('plugins:list'));
    return restarting
      ? Boolean(repo.lastError)
      : Boolean(repo.lastError) || Number.isFinite(Date.parse(repo.lastSync));
  });
  const snapshot = await invoke<PluginsSnapshot>('plugins:list');
  const repo = officialRepo(snapshot);
  if (restarting) {
    assert(repo.lastError?.includes('已保留上次有效结果。'), repo.lastError ?? undefined);
    assert.equal(repo.pluginCount, ids.length);
  } else {
    assert(!repo.lastError, `Official index refresh failed (${repo.lastError})`);
  }

  if (!restarting) {
    const profile = await read();
    assert(profile.plugins.plugins.every(({ installed }) => !installed));
    assert.equal(profile.sources.activeSourceId, null);
    assert.equal(profile.sources.installHint?.repoId, OFFICIAL_REPO_ID);
    for (const pluginId of ids) {
      const candidate = officialPlugin(snapshot, pluginId);
      const kind = sources.includes(pluginId) ? 'source' : 'catalog';
      assert.equal(candidate.kind, kind);
      assert.equal(candidate.state, 'notInstalled');
      const installed = officialPlugin(await invoke<PluginsSnapshot>('plugins:installFromStore', { pluginId }), pluginId);
      assert.equal(installed.state, 'installedDisabled');
      assert.equal(installed.version, candidate.version);
      assert.equal(installed.artifactSha256, candidate.artifactSha256);
      assert.equal(installed.installSource, 'store');
      const grants = installed.permissions.filter(({ required }) => required);
      const resolver = kind === 'source' && (pluginId !== LUOXUE_SOURCE_ID || preview);
      assert.deepEqual(grants.map(({ key }) => key), resolver ? [SOURCE_PERMISSION] : pluginId === SESSIONS ? ['catalog.read'] : []);
      if (grants.length) {
        const denied = await call('plugins:setEnabled', { pluginId, enabled: true });
        assert(!denied.ok && denied.error.code === 'PLUGIN_PERMISSION_REQUIRED');
        for (const grant of grants) {
          assert.equal(grant.granted, false);
          assert.deepEqual(grant.origins, [SOURCE_HOST]);
        }
      }
      const enabled = await invoke<PluginsSnapshot>('plugins:setEnabled', {
        pluginId, enabled: true, grantedPermissionKeys: grants.map(({ key }) => key),
      });
      assert.equal(officialPlugin(enabled, pluginId).state, 'ready');
    }
    assert.equal((await read()).sources.activeSourceId, null);
    if (preview) await invoke('sources:activate', { sourceId: CERU_SOURCE_ID });
  }
  await until(async () => {
    const state = await invoke<PluginsSnapshot>('plugins:list');
    return ids.every((id) => officialPlugin(state, id).state === 'ready');
  });
  const activeSnapshot = await invoke<SourcesSnapshot>('sources:list');
  if (!preview) {
    assert.equal(activeSnapshot.lxImporter?.state, 'ready');
    assert.deepEqual(activeSnapshot.sources, []);
    assert.equal(activeSnapshot.activeSourceId, null);
    console.log('PASS the official LX importer is signed, enabled and empty in a clean profile');
    return;
  }
  if (!restarting) {
    const active = activeSnapshot.sources.find(({ id }) => id === activeSnapshot.activeSourceId);
    assert(active && active.id === CERU_SOURCE_ID && active.handshakeStatus === 'ready');
    assert.deepEqual(active.approvedOrigins, [SOURCE_HOST]);
  }

  const result = await invoke<CatalogSearchState>('catalog:search', {
    requestId: randomUUID(), scope: { kind: 'all' }, query: 'Nora', cursor: null,
  });
  assert(result.finished && !result.partialError, result.partialError?.message);
  assert.deepEqual(result.providers.map(({ pluginId, status }) => [pluginId, status]).sort(), catalogs.map((id) => [id, 'ready']).sort());
  if (!restarting) {
    console.log('PASS official index, trusted .nmp downloads and explicit authorization for catalogs and music sources');
    const before = (await read()).sources;
    const rangeCount = preview.audioRanges.length;
    for (const sourceId of sources) {
      const probe = await invoke<HostMusicSourceDTO>('sources:testSource', { sourceId });
      assert.equal(probe.lastTest?.status, 'sample_ok', probe.lastTest?.message);
    }
    assert.deepEqual(preview.audioRanges.slice(rangeCount), ['bytes=0-0', 'bytes=0-0']);
    const tested = (await read()).sources;
    assert.equal(tested.activeSourceId, before.activeSourceId);
    assert.equal(tested.sourceEpoch, before.sourceEpoch);
    console.log('PASS both official music source tests read a sample without changing the active source');
    preview.release = 'official-preview-rejected';
    await verifyRejectedSourceUpdates();
    preview.release = 'official-preview-update';
    await verifyOfficialUpdates(preview);

    for (const sourceId of sources) {
      const selected = await prioritizeSource(sourceId);
      assert.equal(selected.activeSourceId, sourceId);
      assert.equal(selected.sources.find(({ id }) => id === sourceId)?.originType, 'plugin');
      for (const pluginId of catalogs) await playSample(pluginId);
    }
    assert(preview.audioRanges.length >= sources.length * catalogs.length && preview.audioRanges.includes('bytes=0-'));
    await verifyLxImporterUpdate(preview);
  } else {
    assert.equal(activeSnapshot.lxImporter?.state, 'ready');
    const active = activeSnapshot.sources.find(({ id }) => id === activeSnapshot.activeSourceId);
    assert(active?.originType === 'url' && active.pluginId === LUOXUE_SOURCE_ID);
    for (const pluginId of catalogs) await playSample(pluginId);
    console.log('PASS the signed LX importer restores user selection and both catalogs play through the imported script');
  }
  const finalState = await invoke<PluginsSnapshot>('plugins:list');
  console.log(JSON.stringify({
    repo: repo.url, activeSource: (await read()).sources.activeSourceId,
    packages: ids.map((id) => {
      const pkg = officialPlugin(finalState, id);
      return { id, version: pkg.version, sha256: pkg.artifactSha256 };
    }),
  }));

  async function prioritizeSource(sourceId: string) {
    const enabled = await invoke<SourcesSnapshot>('sources:activate', { sourceId });
    if (enabled.activeSourceId === sourceId) return enabled;
    const sourceIds = [sourceId, ...enabled.activeSourceIds.filter((id) => id !== sourceId)];
    return await invoke<SourcesSnapshot>('sources:reorderActive', { sourceIds });
  }

  async function verifyLxImporterUpdate(network: OfficialStoreFixtureNetwork) {
    const source = await invoke<MusicSourceDTO>('sources:importFromUrl', { url: `${EXAMPLES}/lx/nora-sample-lookup.js` });
    await invoke('sources:deactivate');
    await invoke('sources:activate', { sourceId: source.id });
    const sample = result.items.find(({ providerId }) => providerId === STUDIO);
    assert(sample);
    const paused = await call('player:playTrack', { key: sample.key });
    assert(!paused.ok && paused.error.code === 'PLUGIN_PERMISSION_REQUIRED');
    await invoke('sources:approveOrigins', { sourceId: source.id, origins: [SOURCE_HOST] });
    network.release = 'official-preview-importer';
    await invoke('plugins:syncRepo', { repoId: OFFICIAL_REPO_ID });
    const updated = officialPlugin(await invoke<PluginsSnapshot>('plugins:updatePlugin', { pluginId: LUOXUE_SOURCE_ID }), LUOXUE_SOURCE_ID);
    assert.equal(updated.version, '1.1.0');
    assert.equal(updated.previousVersion, '1.0.0');
    assert.equal(updated.state, 'ready');
    assert.deepEqual(updated.permissions, []);
    const { sources: after } = await read();
    assert.equal(after.lxImporter?.state, 'ready');
    assert.equal(after.activeSourceId, source.id);
    assert.deepEqual(after.activeSourceIds, [source.id]);
    assert(after.sources.some(({ id }) => id === CERU_SOURCE_ID));
    assert.deepEqual(after.sources.find(({ id }) => id === source.id)?.approvedOrigins, [SOURCE_HOST]);
    for (const pluginId of catalogs) await playSample(pluginId);
    console.log('PASS a signed update converts the legacy LX resolver to the importer and preserves the selected user script and its grants');
  }

  async function startSample(pluginId: string) {
    const track = result.items.find(({ providerId }) => providerId === pluginId);
    assert(track?.key.kind === 'remote', `No playable sample from ${pluginId}`);
    const started = await invoke<PlayerSnapshot>('player:playTrack', { key: track.key });
    const playing = async (min: number, max = Infinity) => {
      const { player } = await read();
      if (player.error) throw new Error(`${pluginId}: ${player.error.code} ${player.error.message}`);
      return player.playId === started.playId && player.track?.id === track.id && player.status === 'playing'
        && player.positionMs >= min && player.positionMs <= max && await audible();
    };
    await until(() => playing(250), `audible sample from ${pluginId}`);
    return playing;
  }

  async function playSample(pluginId: string) {
    const playing = await startSample(pluginId);
    const { player } = await read();
    assert.equal(player.seekable, true, `Sample from ${pluginId} must support seeking`);
    const target = 4200;
    assert(player.positionMs < 1500, `Playback from ${pluginId} must begin before the seek target`);
    await invoke('player:seek', { playId: player.playId, positionMs: target });
    await until(() => playing(target, target + 1000));
    await invoke('player:pause');
  }

  async function verifyRejectedSourceUpdates() {
    const candidates = await invoke<PluginsSnapshot>('plugins:syncRepo', { repoId: OFFICIAL_REPO_ID });
    assert(!officialRepo(candidates).lastError);
    const cached = await artifactFiles();
    for (const [pluginId, errorCode] of [
      [LUOXUE_SOURCE_ID, 'SOURCE_INIT_TIMEOUT'],
      [CERU_SOURCE_ID, 'SOURCE_RESOLVE_FAILED'],
    ] as const) {
      const current = officialPlugin(candidates, pluginId);
      assert(current.hasUpdate);
      await prioritizeSource(pluginId);
      const playing = await startSample(STUDIO);
      const before = await read();
      assert.equal(before.sources.activeSourceId, pluginId);
      const failed = await call('plugins:updatePlugin', { pluginId });
      assert(!failed.ok && failed.error.code === errorCode,
        failed.ok ? `${pluginId} accepted an invalid update` : `${pluginId}: ${failed.error.code} ${failed.error.message}`);

      const after = await read();
      const retained = officialPlugin(after.plugins, pluginId);
      assert.equal(retained.lastError?.code, errorCode);
      assert.equal(retained.version, current.version);
      assert.equal(retained.artifactSha256, current.artifactSha256);
      assert.equal(retained.previousVersion, current.previousVersion);
      assert.equal(retained.state, 'ready');
      assert.deepEqual(retained.permissions, current.permissions);
      assert.deepEqual(after.sources, before.sources);
      assert.deepEqual(await artifactFiles(), cached);
      await until(async () => {
        assert.equal((await read()).player.playId, before.player.playId);
        return playing(before.player.positionMs + 250);
      }, `${pluginId} continuing to play after the rejected update`);
      await playSample(SESSIONS);
    }
    console.log('PASS rejected LX and Ceru updates preserve the installed version, selection and audible playback');
  }

  async function verifyOfficialUpdates(network: OfficialStoreFixtureNetwork) {
    const candidates = await invoke<PluginsSnapshot>('plugins:syncRepo', { repoId: OFFICIAL_REPO_ID });
    const repo = officialRepo(candidates);
    assert(!repo.lastError, `Official index refresh failed (${repo.lastError})`);
    for (const pluginId of ids) {
      const current = officialPlugin(candidates, pluginId);
      assert(current.hasUpdate, `An official update is required for ${pluginId} ${current.version}`);
      let playing: Awaited<ReturnType<typeof startSample>> | undefined;
      const seekTarget = 3000;
      if (sources.includes(pluginId)) {
        await prioritizeSource(pluginId);
        playing = await startSample(STUDIO);
        const { player } = await read();
        await invoke('player:seek', { playId: player.playId, positionMs: seekTarget });
        const atPosition = playing;
        await until(() => atPosition(seekTarget));
      }
      const before = (await read()).sources;
      const offset = network.audioPaths.length;
      const updated = officialPlugin(await invoke<PluginsSnapshot>('plugins:updatePlugin', { pluginId }), pluginId);
      assert.equal(updated.previousVersion, current.version);
      assert.equal(updated.version, current.candidateVersion);
      assert.notEqual(updated.artifactSha256, current.artifactSha256);
      assert.equal(updated.state, 'ready');
      const afterUpdate = (await read()).sources;
      assert.equal(afterUpdate.activeSourceId, before.activeSourceId);
      assert.equal(afterUpdate.sourceEpoch, before.sourceEpoch + Number(before.activeSourceIds.includes(pluginId)));
      if (playing) await resumed(playing, offset, 'tone-alternate.wav');

      const rollbackOffset = network.audioPaths.length;
      const restored = officialPlugin(await invoke<PluginsSnapshot>('plugins:rollbackPlugin', { pluginId }), pluginId);
      assert.equal(restored.version, current.version);
      assert.equal(restored.artifactSha256, current.artifactSha256);
      assert.equal(restored.state, 'ready');
      const afterRollback = (await read()).sources;
      assert.equal(afterRollback.activeSourceId, before.activeSourceId);
      assert.equal(afterRollback.sourceEpoch, afterUpdate.sourceEpoch + Number(before.activeSourceIds.includes(pluginId)));
      if (playing) {
        await resumed(playing, rollbackOffset, 'tone.wav');
        await invoke('player:pause');
      }

      async function resumed(check: Awaited<ReturnType<typeof startSample>>, requestOffset: number, file: string) {
        try {
          await until(async () => network.audioPaths.slice(requestOffset).some((path) => path.endsWith(`/${file}`))
            && await check(seekTarget), `${pluginId} to resume at the saved position using ${file}`, 2500);
        } catch (error) {
          const { player } = await read();
          throw new Error(`${pluginId} after version switch: ${player.status} at ${player.positionMs} ms. `
            + `Requests: ${network.audioPaths.slice(requestOffset).join(', ')}`, { cause: error });
        }
      }
    }
    console.log(`PASS ${ids.length} official packages update and roll back, and active sources resume through the matching version`);
  }
}

function officialRepo(snapshot: PluginsSnapshot) {
  const repo = snapshot.repos.find(({ id }) => id === OFFICIAL_REPO_ID);
  assert(repo?.official && repo.url === storeUrl.href, 'The ShipHub official store is missing');
  return repo;
}

function officialPlugin(snapshot: PluginsSnapshot, pluginId: string) {
  const plugin = snapshot.plugins.find(({ id }) => id === pluginId);
  assert(plugin?.official && plugin.repoId === OFFICIAL_REPO_ID, `Missing verified official package ${pluginId}`);
  return plugin;
}

type NetworkRequest = Parameters<NetworkBroker['request']>[0];
type FixtureEntry = {
  id: string;
  kind: 'catalog' | 'source';
  version: string;
  publisherId: string;
  name: string;
  description: string;
  minAppVersion: string;
  icon?: string;
  sizeBytes: number;
  sha256: string;
  url: string;
};

function isStoreList(url: URL): boolean {
  return url.origin === storeUrl.origin && url.pathname === storeUrl.pathname;
}

export class OfficialStoreFixtureNetwork extends SmokePluginNetwork {
  release = 'official-preview';
  listOffline = false;

  override async request(options: NetworkRequest): Promise<Response> {
    const url = new URL(options.url);
    const detail = url.origin === storeUrl.origin && url.pathname.startsWith(detailPrefix);
    if (isStoreList(url) || detail) {
      options.signal?.throwIfAborted();
      options.authorize(url.origin);
      if (!detail) {
        assert.equal(url.searchParams.get('category'), 'plugin');
        assert.equal(url.searchParams.get('platform'), shipHubPlatform(process.platform));
        assert(url.searchParams.get('app_version'));
        assert.equal(url.searchParams.get('include_shared'), 'false');
        if (this.listOffline) return new Response(null, { status: 503 });
      }
      const { entries } = JSON.parse(await readFile(join(this.fixtures, this.release, 'registry.json'), 'utf8')) as {
        entries: FixtureEntry[];
      };
      const latest = new Map<string, FixtureEntry>();
      for (const entry of entries) {
        const previous = latest.get(entry.id);
        if (!previous || compareVersions(entry.version, previous.version) > 0) latest.set(entry.id, entry);
      }
      if (detail) {
        const entry = latest.get(decodeURIComponent(url.pathname.slice(detailPrefix.length)));
        if (!entry) return new Response(null, { status: 404 });
        return Response.json({
          code: 0, data: { version: entry.version, size_bytes: entry.sizeBytes, sha256: entry.sha256, download_url: entry.url },
        });
      }
      const items = [...latest.values()].map((entry) => ({
        id: entry.id, name: entry.name, version: entry.version, description: entry.description, tags: [entry.kind],
        compatibility: { min_app_version: entry.minAppVersion },
        payload: { kind: entry.kind, publisher: entry.publisherId, icon_svg: entry.icon },
        artifact: { size_bytes: entry.sizeBytes, sha256: entry.sha256 },
      }));
      return Response.json({ code: 0, data: { items, total: items.length, page: 1, page_size: items.length } });
    }
    if (`${url.origin}${url.pathname}` === updateUrl) {
      return Response.json({ code: 0, data: { has_update: false } });
    }
    const asset = url.origin === 'https://github.com' ? releaseAsset.exec(url.pathname) : null;
    if (asset && !url.search) {
      options.signal?.throwIfAborted();
      options.authorize(url.origin);
      return new Response(new Uint8Array(await readFile(join(this.fixtures, asset[1], asset[2]))));
    }
    return super.request(options);
  }
}

export class OfficialStoreLiveNetwork extends NetworkBroker {
  override async request(options: NetworkRequest): Promise<Response> {
    if (isStoreList(new URL(options.url))) {
      try {
        const response = await super.request(options);
        if (!response.ok) console.error(`ShipHub plugin list returned HTTP ${response.status}`);
        return response;
      } catch (error) {
        console.error('ShipHub plugin list request failed', error instanceof Error ? error.message : error);
        throw error;
      }
    }
    return super.request(options);
  }
}
