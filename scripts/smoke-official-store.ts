import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { CatalogSearchState, PlayerSnapshot } from '../src/shared';
import type { HostMusicSourceDTO, HostPluginsSnapshot as PluginsSnapshot, HostSourcesSnapshot as SourcesSnapshot } from '../src/main/contracts/plugin';
import { NetworkBroker } from '../src/main/plugin/network';
import { OFFICIAL_REPO_ID, OFFICIAL_REPO_URL } from '../src/main/plugin/repositories';
import { CERU_SOURCE_ID, LUOXUE_SOURCE_ID } from '../src/main/plugin/sourcePackage';
import { artifactFiles, EXAMPLES, SmokePluginNetwork, SOURCE_HOST, SOURCE_PERMISSION, STUDIO, SESSIONS, type Smoke } from './smoke-plugins';

const catalogs = [STUDIO, SESSIONS];
const sources = [LUOXUE_SOURCE_ID, CERU_SOURCE_ID];
const ids = [...catalogs, ...sources];
const releaseAsset = /^\/NoraMusic\/NoraMusic-Plugins\/releases\/download\/(official-preview(?:-rejected|-update)?)\/([\w.-]+\.nmp)$/;
const mediaUrl = `${EXAMPLES}/demo-media/tone.wav`;

type StoreSmoke = Pick<Smoke, 'invoke' | 'call' | 'read' | 'until'> & { audible(): Promise<boolean> };

export async function smokeOfficialStore(
  smoke: StoreSmoke, { preview, restarting = false }: { preview?: OfficialStoreFixtureNetwork; restarting?: boolean },
): Promise<void> {
  const { invoke, call, until, read, audible } = smoke;
  const initial = await invoke<PluginsSnapshot>('plugins:list');
  officialRepo(initial);
  if (!restarting) {
    await until(async () => {
      const repo = officialRepo(await invoke<PluginsSnapshot>('plugins:list'));
      return Boolean(repo.lastError) || Number.isFinite(Date.parse(repo.lastSync));
    });
  }
  const snapshot = await invoke<PluginsSnapshot>('plugins:list');
  const repo = officialRepo(snapshot);
  assert(!repo.lastError, `Official index refresh failed (${repo.lastError})`);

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
      assert.deepEqual(grants.map(({ key }) => key), kind === 'source' ? [SOURCE_PERMISSION] : pluginId === SESSIONS ? ['catalog.read'] : []);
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
    await invoke('sources:activate', { sourceId: CERU_SOURCE_ID });
  }
  await until(async () => {
    const state = await invoke<PluginsSnapshot>('plugins:list');
    return ids.every((id) => officialPlugin(state, id).state === 'ready');
  });
  const activeSnapshot = await invoke<SourcesSnapshot>('sources:list');
  const active = activeSnapshot.sources.find(({ id }) => id === activeSnapshot.activeSourceId);
  assert(active && active.id === CERU_SOURCE_ID && active.handshakeStatus === 'ready');
  assert.deepEqual(active.approvedOrigins, [SOURCE_HOST]);

  const result = await invoke<CatalogSearchState>('catalog:search', {
    requestId: randomUUID(), scope: { kind: 'all' }, query: 'Nora', cursor: null,
  });
  assert(result.finished && !result.partialError, result.partialError?.message);
  assert.deepEqual(result.providers.map(({ pluginId, status }) => [pluginId, status]).sort(), catalogs.map((id) => [id, 'ready']).sort());
  if (!restarting) {
    console.log('PASS official index, trusted .nmp downloads and explicit authorization for catalogs and music sources');
    if (preview) {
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
    }
  }
  for (const sourceId of sources) {
    const selected = await invoke<SourcesSnapshot>('sources:activate', { sourceId });
    assert.equal(selected.activeSourceId, sourceId);
    assert.equal(selected.sources.find(({ id }) => id === sourceId)?.originType, 'plugin');
    for (const pluginId of catalogs) await playSample(pluginId);
  }
  if (preview) assert(preview.audioRanges.length >= sources.length * catalogs.length && preview.audioRanges.includes('bytes=0-'));
  console.log(`PASS ${restarting ? 'restored ' : ''}official LX and Ceru packages play and seek across both catalogs`);
  const finalState = await invoke<PluginsSnapshot>('plugins:list');
  console.log(JSON.stringify({
    repo: repo.url, activeSource: (await read()).sources.activeSourceId,
    packages: ids.map((id) => {
      const pkg = officialPlugin(finalState, id);
      return { id, version: pkg.version, sha256: pkg.artifactSha256 };
    }),
  }));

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
      await invoke('sources:activate', { sourceId: pluginId });
      const playing = await startSample(STUDIO);
      const before = await read();
      assert.equal(before.sources.activeSourceId, pluginId);
      const failed = await call('plugins:updatePlugin', { pluginId });
      assert(!failed.ok && failed.error.code === 'PLUGIN_UPDATE_FAILED');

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
        await invoke('sources:activate', { sourceId: pluginId });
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
      assert.equal(afterUpdate.sourceEpoch, before.sourceEpoch + Number(pluginId === before.activeSourceId));
      if (playing) await resumed(playing, offset, 'tone-alternate.wav');

      const rollbackOffset = network.audioPaths.length;
      const restored = officialPlugin(await invoke<PluginsSnapshot>('plugins:rollbackPlugin', { pluginId }), pluginId);
      assert.equal(restored.version, current.version);
      assert.equal(restored.artifactSha256, current.artifactSha256);
      assert.equal(restored.state, 'ready');
      const afterRollback = (await read()).sources;
      assert.equal(afterRollback.activeSourceId, before.activeSourceId);
      assert.equal(afterRollback.sourceEpoch, afterUpdate.sourceEpoch + Number(pluginId === before.activeSourceId));
      if (playing) {
        await resumed(playing, rollbackOffset, 'tone.wav');
        await invoke('player:pause');
      }

      async function resumed(check: Awaited<ReturnType<typeof startSample>>, requestOffset: number, file: string) {
        await until(async () => network.audioPaths.slice(requestOffset).some((path) => path.endsWith(`/${file}`))
          && await check(seekTarget), `${pluginId} to resume at the saved position using ${file}`, 2500);
      }
    }
    console.log(`PASS ${ids.length} official packages update and roll back, and active sources resume through the matching version`);
  }
}

function officialRepo(snapshot: PluginsSnapshot) {
  const repo = snapshot.repos.find(({ id }) => id === OFFICIAL_REPO_ID);
  assert(repo?.official && repo.url === OFFICIAL_REPO_URL,
    'The official store is missing. Build the desktop app with the expected public publisher records.');
  return repo;
}

function officialPlugin(snapshot: PluginsSnapshot, pluginId: string) {
  const plugin = snapshot.plugins.find(({ id }) => id === pluginId);
  assert(plugin?.official && plugin.repoId === OFFICIAL_REPO_ID, `Missing verified official package ${pluginId}`);
  return plugin;
}

type NetworkRequest = Parameters<NetworkBroker['request']>[0];

export class OfficialStoreFixtureNetwork extends SmokePluginNetwork {
  release = 'official-preview';
  indexReads = 0;

  override async request(options: NetworkRequest): Promise<Response> {
    const url = new URL(options.url);
    if (url.href === OFFICIAL_REPO_URL) {
      options.signal?.throwIfAborted();
      options.authorize(url.origin);
      this.indexReads++;
      return Response.json(JSON.parse(await readFile(join(this.fixtures, this.release, 'registry.json'), 'utf8')));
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
  private sawRange = false;

  override async request(options: NetworkRequest): Promise<Response> {
    if (options.url === OFFICIAL_REPO_URL) {
      try {
        const response = await super.request(options);
        if (!response.ok && response.status !== 304) console.error(`Official index returned HTTP ${response.status}`);
        return response;
      } catch (error) {
        console.error('Official index request failed', error instanceof Error ? error.message : error);
        throw error;
      }
    }
    const response = await super.request(options);
    if (options.url === mediaUrl && response.status === 206 && /^bytes \d+-\d+\/\d+$/.test(response.headers.get('content-range') ?? '')) {
      if (!this.sawRange) console.log('PASS official music source upstream HTTPS 206', response.headers.get('content-range'));
      this.sawRange = true;
    }
    return response;
  }

  assertRange() {
    assert(this.sawRange, 'The public music sample did not return HTTP 206 for playback');
  }
}
