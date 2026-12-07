import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { CatalogSearchState, MusicSourceDTO, PluginsSnapshot, SourcesSnapshot } from '../src/shared';
import { NetworkBroker } from '../src/main/plugin/network';
import { OFFICIAL_REPO_ID, OFFICIAL_REPO_URL } from '../src/main/plugin/repositories';
import { EXAMPLES, SmokePluginNetwork, SOURCE_HOST, STUDIO, SESSIONS, type Smoke } from './smoke-plugins';

const ids = [STUDIO, SESSIONS];
const releaseAsset = /^\/mynora-dot\/NoraMusic-Plugins\/releases\/download\/(official-preview(?:-update)?)\/([\w.-]+\.nmp)$/;
const sourceUrl = `${EXAMPLES}/lx/nora-sample.js`;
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
    for (const pluginId of ids) {
      const candidate = officialPlugin(snapshot, pluginId);
      assert.equal(candidate.state, 'notInstalled');
      const installed = officialPlugin(await invoke<PluginsSnapshot>('plugins:installFromStore', { pluginId }), pluginId);
      assert.equal(installed.state, 'installedDisabled');
      assert.equal(installed.version, candidate.version);
      assert.equal(installed.artifactSha256, candidate.artifactSha256);
      assert.equal(installed.installSource, 'store');
      const grants = installed.permissions.filter(({ required }) => required);
      assert.deepEqual(grants.map(({ key }) => key), pluginId === SESSIONS ? ['catalog.read'] : []);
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
    const source = await invoke<MusicSourceDTO>('sources:importFromUrl', { url: sourceUrl });
    assert.equal(source.sourceUrl, sourceUrl);
    assert.deepEqual(source.pendingOrigins, [SOURCE_HOST]);
    await invoke('sources:approveOrigins', { sourceId: source.id, origins: [SOURCE_HOST] });
    const activated = await invoke<SourcesSnapshot>('sources:activate', { sourceId: source.id });
    assert.equal(activated.activeSourceId, source.id);
  }
  await until(async () => {
    const state = await invoke<PluginsSnapshot>('plugins:list');
    return ids.every((id) => officialPlugin(state, id).state === 'ready');
  });
  const sources = await invoke<SourcesSnapshot>('sources:list');
  const active = sources.sources.find(({ id }) => id === sources.activeSourceId);
  assert(active && active.sourceUrl === sourceUrl && active.handshakeStatus === 'ready');
  assert.deepEqual(active.approvedOrigins, [SOURCE_HOST]);

  if (!restarting) {
    console.log('PASS official index, trusted .nmp downloads, explicit catalog authorization and LX activation');
    if (preview) {
      preview.release = 'official-preview-update';
      await verifyOfficialUpdates(invoke);
    }
  }
  const result = await invoke<CatalogSearchState>('catalog:search', {
    requestId: randomUUID(), scope: { kind: 'all' }, query: 'Nora', cursor: null,
  });
  assert(result.finished && !result.partialError, result.partialError?.message);
  assert.deepEqual(result.providers.map(({ pluginId, status }) => [pluginId, status]).sort(), ids.map((id) => [id, 'ready']).sort());
  for (const pluginId of ids) {
    const track = result.items.find(({ providerId }) => providerId === pluginId);
    assert(track?.key.kind === 'remote', `No playable sample from ${pluginId}`);
    const previous = (await read()).player.playId;
    await invoke('player:playTrack', { key: track.key });
    const playing = async (min: number, max = Infinity) => {
      const { player } = await read();
      if (player.error) throw new Error(`${pluginId}: ${player.error.code} ${player.error.message}`);
      return player.playId !== previous && player.track?.id === track.id && player.status === 'playing'
        && player.positionMs >= min && player.positionMs <= max && await audible();
    };
    await until(() => playing(250));
    const { player } = await read();
    assert.equal(player.seekable, true, `LX sample from ${pluginId} must support seeking`);
    const target = 4200;
    assert(player.positionMs < 1500, `Playback from ${pluginId} must begin before the seek target`);
    await invoke('player:seek', { playId: player.playId, positionMs: target });
    await until(() => playing(target, target + 1000));
    await invoke('player:pause');
  }
  if (preview) assert(preview.audioRanges.length >= ids.length && preview.audioRanges.includes('bytes=0-'));
  console.log(`PASS ${restarting ? 'restored ' : ''}official catalogs, audible LX playback and seek from both sources`);
  console.log(JSON.stringify({
    repo: repo.url, source: active.sourceUrl, sourceSha256: active.scriptDigest,
    packages: ids.map((id) => {
      const pkg = officialPlugin(snapshot, id);
      return { id, version: pkg.version, sha256: pkg.artifactSha256 };
    }),
  }));
}

async function verifyOfficialUpdates(invoke: StoreSmoke['invoke']) {
  const candidates = await invoke<PluginsSnapshot>('plugins:syncRepo', { repoId: OFFICIAL_REPO_ID });
  const repo = officialRepo(candidates);
  assert(!repo.lastError, `Official index refresh failed (${repo.lastError})`);
  for (const pluginId of ids) {
    const current = officialPlugin(candidates, pluginId);
    assert(current.hasUpdate, `An official update is required for ${pluginId} ${current.version}`);
    const updated = officialPlugin(await invoke<PluginsSnapshot>('plugins:updatePlugin', { pluginId }), pluginId);
    assert.equal(updated.previousVersion, current.version);
    assert.equal(updated.version, current.candidateVersion);
    assert.notEqual(updated.artifactSha256, current.artifactSha256);
    assert.equal(updated.state, 'ready');
    const restored = officialPlugin(await invoke<PluginsSnapshot>('plugins:rollbackPlugin', { pluginId }), pluginId);
    assert.equal(restored.version, current.version);
    assert.equal(restored.artifactSha256, current.artifactSha256);
    assert.equal(restored.state, 'ready');
  }
  console.log(`PASS verified updates and rollbacks for ${ids.length} official packages`);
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
      if (!this.sawRange) console.log('PASS official LX media upstream HTTPS 206', response.headers.get('content-range'));
      this.sawRange = true;
    }
    return response;
  }

  assertRange() {
    assert(this.sawRange, 'The public LX sample did not return HTTP 206 for playback');
  }
}
