import { randomUUID } from 'node:crypto';
import { mkdir, readdir, unlink, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { DiscoverSection, Quality, SourcesSnapshot, TrackSummary } from '../../shared';
import type {
  HostMusicSourceDTO, HostPluginDTO as PluginDTO, HostPluginImportPreflight as PluginImportPreflight,
  HostPluginsSnapshot as PluginsSnapshot,
} from '../contracts/plugin';
import type { DesktopStorage, StorageEntry } from '../library/storage';
import type { ShipHubClient } from '../distribution/shipHub';
import { HostError, errorResult, record, text } from '../runtime/hostError';
import { inspectArtifact, MAX_ARTIFACT, readBoundedFile, readPublisher, type NmpArtifact, type PublisherKey } from './artifact';
import { compareVersions, LUOXUE_SOURCE_ID, type CatalogMethod, type NmpManifest, type NmpProviderDeclaration } from './manifest';
import { boundedBody, httpsUrl, requestHeaders, type NetworkBroker, type RequestHeaderPolicy } from './network';
import { PermissionLedger, type PermissionRecord } from './permissions';
import { OFFICIAL_REPO_ID, Repositories, type RegistryEntry } from './repositories';
import { ShipHubPluginStore } from './shipHubStore';
import { GuestRunner, type GuestRpc, type GuestTransportFactory } from './runnerClient';
import type { CatalogProvider, CatalogService } from '../catalog/catalogService';
import { inspectLx } from './lxMetadata';
import { resolveSourcePackage, sourceTrackRequest, validateSourceReady } from './sourcePackage';
import type { RemoteMedia } from '../playback/mediaBroker';

interface Version {
  manifest: NmpManifest;
  icon?: string;
  customUi?: PluginDTO['customUi'];
  digest: string;
  principal: string;
  keyId?: string;
  publisherName: string;
  origin: PluginDTO['installSource'];
}

interface Installation {
  active: Version;
  previous?: Version;
  previousRepoId?: string;
  repoId: string;
  enabled: boolean;
  grants: PermissionRecord[];
}

interface Staged {
  bytes: Buffer;
  artifact: NmpArtifact;
  expires: number;
}

interface Live {
  installation: Installation;
  artifact: NmpArtifact;
  runner?: GuestRunner;
  state: PluginDTO['state'];
  lastError?: PluginDTO['lastError'];
  kv: Record<string, unknown>;
  writes: Promise<unknown>;
  switching: boolean;
  dispose?: () => void;
  idle?: ReturnType<typeof setTimeout>;
  starting?: Promise<GuestRunner>;
  generation: number;
  playback: AbortController;
}

interface Options {
  storage: DesktopStorage;
  root: string;
  version: string;
  network: NetworkBroker;
  transport: GuestTransportFactory;
  catalog: CatalogService;
  changed: (value: PluginsSnapshot) => void;
  sourceInvalidated: (pluginId: string, replacementReady: boolean) => void;
  keys?: Map<string, PublisherKey>;
  officialPublishers?: readonly PublisherKey[];
  shipHub?: ShipHubClient;
  platform?: NodeJS.Platform;
}

const KV_LIMIT = 2 * 1024 * 1024;
const MAX_RUNNERS = 4;
const EMPTY_KV = () => Object.create(null) as Record<string, unknown>;

export class PluginService {
  private readonly live = new Map<string, Live>();
  private readonly drafts = new Map<string, Staged & { senderId: number }>();
  private readonly lxDrafts = new Map<number, { fileName: string; bytes: Buffer; expires: number }>();
  private readonly candidates = new Map<string, Staged & { entry: RegistryEntry }>();
  private readonly keys: Map<string, PublisherKey>;
  private readonly repos: Repositories;
  private readonly runners = new Set<GuestRunner>();
  private readonly retained = new Map<string, { principal: string; schema: number; value: Record<string, unknown> }>();
  private tail: Promise<unknown> = Promise.resolve();
  private readonly shutdown = new AbortController();

  constructor(private readonly options: Options) {
    this.keys = options.keys ?? new Map();
    for (const key of options.officialPublishers ?? []) this.keys.set(key.keyId, key);
    const official = options.shipHub && new ShipHubPluginStore(options.shipHub, options.version, options.platform ?? process.platform);
    this.repos = new Repositories(options.storage, options.network, options.version, this.shutdown.signal, official);
  }

  async restore(): Promise<void> {
    await this.loadPublisherKeys();
    const [installed, values, retained] = await Promise.all([
      this.options.storage.read<Installation>('plugin'),
      this.options.storage.read<{ key: string; value: Record<string, unknown> }>('pluginKV'),
      this.options.storage.read<{ id: string; principal: string; schema: number; value: Record<string, unknown> }>('pluginRetainedKV'),
      this.repos.restore(),
    ]);
    for (const { id, ...value } of retained) this.retained.set(id, value);
    const kv = new Map(values.map(({ key, value }) => [key, value]));
    for (const installation of installed) {
      const { active: version, enabled } = installation;
      let artifact: NmpArtifact;
      try { artifact = await this.load(version); }
      catch (error) {
        const invalid = this.makeLive(installation, { manifest: version.manifest, digest: version.digest, principal: version.principal, source: '' }, EMPTY_KV());
        invalid.state = 'invalid';
        invalid.lastError = errorResult(error);
        this.live.set(version.manifest.id, invalid);
        continue;
      }
      const normalizedInstallation: Installation = version.principal === artifact.principal
        ? installation
        : {
            ...installation,
            active: { ...version, principal: artifact.principal },
            grants: installation.grants.map((grant) =>
              grant.principal === version.principal ? { ...grant, principal: artifact.principal } : grant
            ),
          };
      const live = this.makeLive(normalizedInstallation, artifact, kv.get(kvKey(version)) ?? EMPTY_KV());
      this.live.set(version.manifest.id, live);
      if (enabled && version.manifest.kind === 'catalog') {
        const platforms = artifact.manifest.providers?.flatMap(({ platforms }) => platforms) ?? [];
        this.options.catalog.trackProviderStartup(platforms, this.activateLive(live, true));
      }
      if (enabled && artifact.manifest.source && new PermissionLedger(normalizedInstallation.grants).requiredGranted(
        artifact.manifest.id, artifact.principal, artifact.manifest.permissions ?? [],
      )) live.state = 'ready';
    }
    await this.pruneArtifacts();
    this.changed();
  }

  list(): PluginsSnapshot {
    const repos = this.repos.list();
    const plugins = [...this.live.values()].map((live) => this.describe(live));
    const installed = new Map(plugins.map((plugin) => [plugin.id, plugin]));
    const store: PluginDTO[] = [];
    for (const id of new Set(this.repos.entries().map((entry) => entry.id))) {
      const current = installed.get(id);
      const item = this.repos.find(id, current?.repoId) ?? this.repos.find(id);
      if (!item) continue;
      const metadata = {
        id, name: item.name, short: shortPluginName(item.name, item.kind), icon: item.icon ?? current?.icon, publisherId: item.publisherId,
        publisherName: (item.keyId ? this.keys.get(item.keyId)?.name : undefined) ?? item.publisherId, repoId: item.repoId,
        official: item.repoId === OFFICIAL_REPO_ID, kind: item.kind, minAppVersion: item.minAppVersion,
        tags: item.tags ?? [], description: item.description,
      };
      const listing: PluginDTO = {
        ...metadata, version: current?.version ?? item.version, installed: !!current,
        storeVersion: item.version, hasUpdate: current?.hasUpdate ?? false, candidateVersion: current?.candidateVersion,
        desiredEnabled: current?.desiredEnabled ?? false, state: current?.state ?? 'notInstalled',
        installSource: 'store', artifactSha256: item.sha256 ?? '',
        apiVersion: item.apiVersion, permissions: [], supportedInV1: supported(item.kind),
      };
      if (!current) plugins.push(listing);
      store.push(listing);
    }
    return { plugins, repos, store };
  }

  readStoreIcon(id: string) { return this.repos.readStoreIcon(id); }

  lxImporter(): SourcesSnapshot['lxImporter'] {
    const live = this.live.get(LUOXUE_SOURCE_ID);
    if (live?.artifact.manifest.source?.mode === 'import') {
      return { pluginId: LUOXUE_SOURCE_ID, state: live.state, importOnly: true };
    }
  }

  playbackSources(): HostMusicSourceDTO[] {
    return [...this.live.values()].flatMap((live) => {
      const { manifest, principal, digest } = live.artifact;
      const source = manifest.source;
      if (!source || source.mode === 'import') return [];
      const { state, installation } = live;
      const ledger = new PermissionLedger(installation.grants);
      const approved = (permission: { key: string }) =>
        ledger.status(manifest.id, principal, manifest.permissions ?? [], permission.key) === 'granted';
      const approvedOrigins = new Set<string>();
      const pendingOrigins = new Set<string>();
      for (const permission of manifest.permissions ?? []) {
        const list = approved(permission) ? approvedOrigins : permission.required ? pendingOrigins : undefined;
        permission.origins?.forEach((origin) => list?.add(origin));
      }
      const handshakeStatus = state === 'faulted' || state === 'invalid' ? 'failed'
        : pendingOrigins.size ? 'needsPermission' : state === 'ready' ? 'ready' : 'untested';
      return [{
        id: manifest.id, pluginId: manifest.id, pluginState: state, name: manifest.name, short: shortPluginName(manifest.name, manifest.kind),
        protocol: source.protocol === 'lx' ? 'lx' : 'ceru', supportedInV1: true, version: manifest.version,
        author: installation.active.publisherName, description: manifest.description ?? '', originType: 'plugin', scriptDigest: digest,
        active: false, handshakeStatus, approvedOrigins: [...approvedOrigins].sort(), pendingOrigins: [...pendingOrigins].sort(),
        platforms: Object.keys(source.platforms), qualities: [...new Set(Object.values(source.platforms).flat())],
      }];
    });
  }

  async preparePlaybackSource(id: string, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    const live = this.requirePlaybackSource(id);
    const playback = live.playback.signal;
    try {
      await this.ensureRunner(live);
      playback.throwIfAborted();
      signal.throwIfAborted();
    } finally { this.scheduleIdle(live); }
  }

  preflightPlaybackSource(id: string, track: TrackSummary, quality: Quality, binding?: Record<string, unknown>): void {
    const live = this.require(id);
    const { manifest, principal } = live.artifact;
    const source = manifest.source;
    if (!source || source.mode === 'import') throw new HostError('SOURCE_REQUIRED', '请先选用一个音乐源。', true, 'chooseSource');
    const permissions = manifest.permissions ?? [];
    const ledger = new PermissionLedger(live.installation.grants);
    if (!ledger.requiredGranted(id, principal, permissions)
      || ledger.status(id, principal, permissions, source.mediaPermission) !== 'granted') throw requiredPermission(id);
    this.requirePlaybackSource(id);
    sourceTrackRequest(source, id, track, quality, binding);
  }

  async resolvePlaybackSource(
    id: string, track: TrackSummary, preferred: Quality, binding: Record<string, unknown> | undefined, signal: AbortSignal,
  ): Promise<{ media: RemoteMedia; quality: Quality }> {
    const live = this.requirePlaybackSource(id);
    const playback = live.playback.signal;
    const cancelled = AbortSignal.any([signal, playback]);
    try {
      cancelled.throwIfAborted();
      const runner = await this.ensureRunner(live);
      return await this.resolveMedia(live, runner, track, preferred, binding, cancelled, playback);
    } finally { this.scheduleIdle(live); }
  }

  async testPlaybackSource(
    id: string, sample: TrackSummary | undefined, binding: Record<string, unknown> | undefined, signal: AbortSignal,
  ): Promise<Quality | undefined> {
    const live = this.requirePlaybackSource(id);
    const cancelled = AbortSignal.any([signal, live.playback.signal, this.shutdown.signal]);
    cancelled.throwIfAborted();
    // The source service admits one test at a time. Its runner is scoped to the test.
    const runner = new GuestRunner(this.options.transport, this.rpcFor(live));
    try {
      await this.handshake(live, runner, cancelled);
      cancelled.throwIfAborted();
      if (!sample) return;
      const { media, quality } = await this.resolveMedia(live, runner, sample, 'flac24bit', binding, cancelled, cancelled);
      const response = await media.open({ method: 'GET', range: 'bytes=0-0', signal: cancelled });
      await response.body?.cancel().catch(() => {});
      cancelled.throwIfAborted();
      if (![200, 206].includes(response.status)) throw new HostError('SOURCE_RESOLVE_FAILED', '样本媒体请求失败。', true);
      return quality;
    } finally { runner.close(); }
  }

  private async resolveMedia(
    live: Live, runner: GuestRunner, track: TrackSummary, preferred: Quality, binding: Record<string, unknown> | undefined,
    signal: AbortSignal, lifetime: AbortSignal,
  ): Promise<{ media: RemoteMedia; quality: Quality }> {
    const { id, source: declaration } = live.artifact.manifest;
    if (!declaration || declaration.mode === 'import') throw new HostError('SOURCE_REQUIRED', '请先选用一个音乐源。', true, 'chooseSource');
    const { url, headers, expiresAt, quality } = await resolveSourcePackage(runner, declaration, id, track, preferred, binding, signal);
    signal.throwIfAborted();
    const authorize = (origin: string) => {
      lifetime.throwIfAborted();
      if (!this.canRequestOrigin(live, declaration.mediaPermission, origin)) throw requiredPermission(id);
    };
    authorize(url.origin);
    return {
      media: {
        kind: 'remote', sourceId: id, expiresAt,
        open: ({ method, range, signal }) => this.options.network.request({
          url: url.href, method, headers: { ...headers, ...(range ? { range } : {}) },
          signal: AbortSignal.any([signal, lifetime]), authorize,
          endpoint: 'media',
        }),
      },
      quality,
    };
  }

  async preflightImport({ fileName, filePath, senderId }: { fileName: string; filePath?: string; senderId: number }): Promise<PluginImportPreflight> {
    if (!filePath) throw new HostError('CANCELLED', '未选择插件文件。');
    const extension = extname(fileName).toLowerCase();
    const operationId = randomUUID();
    if (extension === '.js') {
      const bytes = await readBoundedFile(filePath, 4 * 1024 * 1024);
      const draft = inspectLx(bytes, fileName);
      if (draft.kind === 'lx') {
        this.lxDrafts.set(senderId, { fileName, bytes, expires: Date.now() + 10 * 60_000 });
        return { operationId, fileName, fileKind: 'lx_js', sourceDraft: draft.dto };
      }
      if (draft.kind === 'ceru') return { operationId, fileName, fileKind: 'ceru_unsupported', warning: '请从插件商店安装澜音音源，或导入已封装为 .nmp 的澜音解址插件。' };
      return { operationId, fileName, fileKind: 'unknown', warning: '未识别到 LX 音源声明。' };
    }
    if (extension !== '.nmp') return { operationId, fileName, fileKind: 'unknown' };
    try {
      const bytes = await readBoundedFile(filePath, MAX_ARTIFACT);
      const artifact = await this.inspect(bytes);
      trimStaged(this.drafts);
      this.drafts.set(operationId, { bytes, artifact, senderId, expires: Date.now() + 10 * 60_000 });
      const version = versionOf(artifact, artifact.publisher ? 'localSigned' : 'localUnsigned');
      const live = this.makeLive({ active: version, enabled: false, repoId: '', grants: [] }, artifact, EMPTY_KV());
      return {
        operationId, fileName, fileKind: 'nmp', plugin: { ...this.describe(live), installed: false },
      };
    } catch (error) {
      return { operationId, fileName, fileKind: 'nmp', error: errorResult(error) };
    }
  }

  takeLxDraft(senderId: number, fileName: string): Buffer | undefined {
    const draft = this.lxDrafts.get(senderId);
    if (!draft || draft.fileName !== fileName) return;
    this.lxDrafts.delete(senderId);
    if (draft.expires > Date.now()) return draft.bytes;
  }

  confirmLocalInstall({ operationId, senderId }: { operationId: string; senderId: number }): Promise<PluginsSnapshot> {
    return this.serial(async () => {
      const draft = this.drafts.get(operationId);
      if (!draft || draft.senderId !== senderId || draft.expires < Date.now()) {
        throw new HostError('UNKNOWN', '安装预检已失效，请重新选择文件。', true);
      }
      this.drafts.delete(operationId);
      const origin = draft.artifact.publisher ? 'localSigned' : 'localUnsigned';
      const old = this.live.get(draft.artifact.manifest.id);
      if (old?.state === 'invalid' && old.installation.active.digest === draft.artifact.digest) {
        await this.persistArtifact(draft, true);
        old.artifact = draft.artifact;
        old.state = 'installedDisabled';
        old.lastError = null;
        if (old.installation.enabled) await this.activateLive(old);
      } else {
        await this.install(draft, origin, '');
      }
      return this.changed();
    });
  }

  installFromStore({ pluginId }: { pluginId: string }): Promise<PluginsSnapshot> {
    return this.serial(async () => {
      const entry = this.repos.find(pluginId);
      if (!entry) throw new HostError('UNKNOWN', '商店中没有这个插件。');
      await this.install(await this.download(entry), 'store', entry.repoId);
      return this.changed();
    });
  }

  setEnabled({ pluginId, enabled, grantedPermissionKeys }: {
    pluginId: string; enabled: boolean; grantedPermissionKeys?: string[];
  }): Promise<PluginsSnapshot> {
    return this.serial(async () => {
      const live = this.require(pluginId);
      if (!enabled) {
        const next = { ...live.installation, enabled: false };
        await this.save(next);
        live.installation = next;
        this.stopLive(live);
        if (live.state !== 'invalid') live.state = 'installedDisabled';
        if (live.artifact.manifest.source) this.options.sourceInvalidated(pluginId, false);
        return this.changed();
      }
      if (live.state === 'invalid' || !supported(live.artifact.manifest.kind)) throw new HostError('UNKNOWN', '当前版本的插件不能启用。');
      const { manifest, principal } = live.artifact;
      const ledger = new PermissionLedger(live.installation.grants);
      ledger.grant(pluginId, principal, manifest.permissions ?? [], grantedPermissionKeys ?? []);
      if (!ledger.requiredGranted(pluginId, principal, manifest.permissions ?? [])) throw requiredPermission(pluginId);
      const next = { ...live.installation, enabled: true, grants: ledger.recordsFor(pluginId, principal) };
      await this.save(next);
      live.installation = next;
      if (live.state !== 'ready') await this.activateLive(live);
      return this.changed();
    });
  }

  revokePermission({ pluginId, permissionKey }: { pluginId: string; permissionKey: string }): Promise<PluginsSnapshot> {
    return this.serial(async () => {
      const live = this.require(pluginId);
      const { manifest, principal } = live.artifact;
      const ledger = new PermissionLedger(live.installation.grants);
      if (!ledger.revoke(pluginId, principal, permissionKey)) return this.list();
      const enabled = live.installation.enabled && ledger.requiredGranted(pluginId, principal, manifest.permissions ?? []);
      const next = { ...live.installation, enabled, grants: ledger.recordsFor(pluginId, principal) };
      // Publish the revocation to in-flight calls before awaiting any I/O.
      const before = live.installation;
      live.installation = next;
      this.candidates.delete(pluginId);
      this.stopLive(live);
      if (manifest.source) {
        live.state = 'installedDisabled';
        this.options.sourceInvalidated(pluginId, false);
      }
      try { await this.save(next); }
      catch (error) { live.installation = before; live.state = 'faulted'; this.changed(); throw error; }
      live.state = 'installedDisabled';
      if (enabled) await this.activateLive(live);
      return this.changed();
    });
  }

  updatePlugin({ pluginId, approveNewPermissions }: {
    pluginId: string; approveNewPermissions?: boolean;
  }): Promise<PluginsSnapshot> {
    return this.serial(() => this.update(pluginId, approveNewPermissions === true));
  }

  updateAll(): Promise<{ updated: string[]; failed: Array<{ pluginId: string; error: string }> }> {
    return this.serial(async () => {
      const updated: string[] = [];
      const failed: Array<{ pluginId: string; error: string }> = [];
      for (const plugin of this.list().plugins.filter((item) => item.installed && item.hasUpdate)) {
        try { await this.update(plugin.id, false); updated.push(plugin.name); }
        catch (error) { failed.push({ pluginId: plugin.id, error: errorResult(error).message }); }
      }
      return { updated, failed };
    });
  }

  rollbackPlugin({ pluginId }: { pluginId: string }): Promise<PluginsSnapshot> {
    return this.serial(async () => {
      const live = this.require(pluginId);
      const previous = live.installation.previous;
      if (!previous) throw new HostError('PLUGIN_UPDATE_FAILED', '没有可回退的版本。');
      const artifact = await this.load(previous);
      const rows = await this.options.storage.read<{ key: string; value: Record<string, unknown> }>('pluginKV');
      const snapshot = rows.find((row) => row.key === kvKey(previous))?.value;
      if (!snapshot) throw new HostError('PLUGIN_UPDATE_FAILED', '上一版本的私有数据快照不可用。');
      const ledger = new PermissionLedger(live.installation.grants);
      const declarations = artifact.manifest.permissions ?? [];
      const enabled = live.installation.enabled && ledger.requiredGranted(pluginId, artifact.principal, declarations);
      await this.replace(live, {
        ...live.installation, active: previous, previous: undefined, previousRepoId: undefined,
        repoId: live.installation.previousRepoId ?? live.installation.repoId, enabled,
      }, { artifact, kv: snapshot });
      this.candidates.delete(pluginId);
      return this.changed();
    });
  }

  uninstallPlugin({ pluginId, clearData }: { pluginId: string; clearData?: boolean }): Promise<PluginsSnapshot> {
    return this.serial(async () => {
      const live = this.require(pluginId);
      live.switching = true;
      this.stopLive(live);
      if (live.artifact.manifest.source) {
        live.state = 'stopping';
        this.options.sourceInvalidated(pluginId, false);
      }
      await live.writes;
      const active = live.installation.active;
      const retained = clearData ? undefined : {
        id: pluginId, principal: active.principal, schema: active.manifest.storageSchemaVersion, value: live.kv,
      };
      const rows: StorageEntry[] = [{ namespace: 'plugin', id: pluginId },
        { namespace: 'pluginRetainedKV', id: pluginId, value: retained },
        { namespace: 'pluginKV', id: kvKey(active) }];
      if (live.installation.previous) rows.push({ namespace: 'pluginKV', id: kvKey(live.installation.previous) });
      try { await this.options.storage.write(rows); }
      catch (error) { live.switching = false; live.state = 'faulted'; this.changed(); throw error; }
      this.live.delete(pluginId);
      this.candidates.delete(pluginId);
      if (retained) this.retained.set(pluginId, retained);
      else this.retained.delete(pluginId);
      for (const version of [active, live.installation.previous]) if (version) await this.removeUnused(version.digest);
      return this.changed();
    });
  }

  addRepo({ name, url }: { name: string; url: string }): Promise<PluginsSnapshot> {
    return this.serial(async () => { await this.repos.add(name, url); return this.changed(); });
  }

  removeRepo({ repoId }: { repoId: string }): Promise<PluginsSnapshot> {
    return this.serial(async () => {
      await this.repos.remove(repoId);
      for (const [id, candidate] of this.candidates) if (candidate.entry.repoId === repoId) this.candidates.delete(id);
      return this.changed();
    });
  }

  syncRepo({ repoId }: { repoId?: string }): Promise<PluginsSnapshot> {
    return this.serial(async () => { await this.repos.sync(repoId); return this.changed(); });
  }

  async close(): Promise<void> {
    this.shutdown.abort();
    for (const live of this.live.values()) this.stopLive(live);
    for (const runner of this.runners) runner.close();
    await this.tail;
    await Promise.all([...this.live.values()].map(({ writes }) => writes));
  }

  private async update(id: string, approved: boolean): Promise<PluginsSnapshot> {
    const old = this.require(id);
    const current = old.installation.active;
    const entry = this.candidate(old);
    if (!entry) throw new HostError('PLUGIN_UPDATE_FAILED', '没有可验证的更新版本。');
    try {
      const pinned = this.candidates.get(id);
      const matches = pinned && sameListing(pinned.entry, entry) && pinned.expires >= Date.now();
      const candidate = matches ? pinned : { ...await this.download(entry), entry };
      const grants = new PermissionLedger(old.installation.grants);
      const declarations = candidate.artifact.manifest.permissions ?? [];
      const additions = declarations.filter((permission) => {
        const previous = current.manifest.permissions?.find((item) => item.key === permission.key);
        return !previous || previous.name !== permission.name || (permission.required && !previous.required)
          || (permission.origins ?? []).some((origin) => !previous.origins?.includes(origin));
      });
      if (additions.length && (!approved || !matches)) {
        trimStaged(this.candidates);
        this.candidates.set(id, { ...candidate, expires: Date.now() + 10 * 60_000 });
        throw requiredPermission(id);
      }
      const prevDeclarations = current.manifest.permissions ?? [];
      const previouslyGranted = prevDeclarations
        .filter((permission) => grants.status(id, current.principal, prevDeclarations, permission.key) === 'granted')
        .map(({ key }) => key);
      const additionKeys = new Set(additions.map(({ key }) => key));
      const carriedKeys = previouslyGranted.filter((key) => !additionKeys.has(key));
      if (carriedKeys.length) {
        grants.grant(id, candidate.artifact.principal, declarations, carriedKeys);
      }
      if (approved && matches) grants.grant(id, candidate.artifact.principal, declarations, additions.map(({ key }) => key));
      grants.syncDeclarations(id, candidate.artifact.principal, declarations);
      if (old.installation.enabled && !grants.requiredGranted(id, candidate.artifact.principal, declarations)) {
        throw new HostError('PLUGIN_UPDATE_FAILED', '请将当前版本的必需权限确认后再更新。', true);
      }
      const active = versionOf(candidate.artifact, 'store');
      if (active.manifest.kind !== current.manifest.kind || active.manifest.source?.protocol !== current.manifest.source?.protocol
        || active.manifest.storageSchemaVersion < current.manifest.storageSchemaVersion
        || (entry.repoId === OFFICIAL_REPO_ID && active.manifest.publisherId !== current.manifest.publisherId)) {
        throw new HostError('PLUGIN_UPDATE_FAILED', '更新包的插件类型或数据版本不兼容。');
      }
      await this.replace(old, {
        ...old.installation, active, previous: current, previousRepoId: old.installation.repoId,
        repoId: entry.repoId, grants: grants.recordsFor(id, candidate.artifact.principal),
      }, candidate);
      this.candidates.delete(id);
      return this.changed();
    } catch (error) {
      old.lastError = errorResult(error);
      this.changed();
      if (error instanceof HostError) throw error;
      throw new HostError('PLUGIN_UPDATE_FAILED', '新版本验证失败，已保留当前版本。', true, 'openPlugins', id);
    }
  }

  private async install(staged: Omit<Staged, 'expires'>, origin: Version['origin'], repoId: string): Promise<void> {
    const { artifact } = staged;
    const { manifest, principal } = artifact;
    const existing = this.live.get(manifest.id);
    if (existing) {
      if (existing.artifact.digest === artifact.digest) return;
      throw new HostError('PLUGIN_UPDATE_FAILED', '相同 ID 的插件已安装。请从原商店更新，或卸载后导入新本地包。');
    }
    if (this.live.size >= 64) throw new HostError('UNKNOWN', '已安装插件达到上限。');
    const active = versionOf(artifact, origin);
    const installation = { active, repoId, grants: [], enabled: false };
    const retained = this.retained.get(manifest.id);
    const recover = retained?.principal === principal && retained.schema <= manifest.storageSchemaVersion;
    const kv = recover ? retained.value : EMPTY_KV();
    const candidate = this.makeLive(installation, artifact, kv);
    if (recover && retained.schema < manifest.storageSchemaVersion && manifest.kind === 'catalog') {
      try { await this.prepare(candidate, retained.schema, true); }
      finally { this.stopLive(candidate); }
    }
    const rows = [kvEntry(active, candidate.kv)];
    if (recover) rows.push({ namespace: 'pluginRetainedKV', id: manifest.id });
    await this.saveWithArtifact(staged, installation, rows);
    if (recover) this.retained.delete(manifest.id);
    this.live.set(manifest.id, candidate);
  }

  private async replace(
    old: Live, installation: Installation,
    replacement: Omit<Staged, 'expires'> | { artifact: NmpArtifact; kv: Record<string, unknown> },
  ): Promise<void> {
    const { artifact } = replacement;
    const importOnly = artifact.manifest.source?.mode === 'import';
    const updating = 'bytes' in replacement;
    const schema = (updating ? old.installation : installation).active.manifest.storageSchemaVersion;
    const removed = old.installation.previous;
    old.switching = true;
    let next: Live | undefined;
    try {
      await old.writes;
      next = this.makeLive(installation, artifact, structuredClone(updating ? old.kv : replacement.kv));
      if (supported(artifact.manifest.kind) && !importOnly) await this.prepare(next, schema, updating);
      this.shutdown.signal.throwIfAborted();
      const entries = [kvEntry(installation.active, next.kv)];
      if (removed && ![installation.active.digest, installation.previous?.digest].includes(removed.digest)) {
        entries.push({ namespace: 'pluginKV', id: kvKey(removed) });
      }
      if (old.installation.active.digest !== installation.previous?.digest) {
        entries.push({ namespace: 'pluginKV', id: kvKey(old.installation.active) });
      }
      if (updating) await this.saveWithArtifact(replacement, installation, entries);
      else await this.save(installation, entries);
    } catch (error) {
      if (next) this.stopLive(next);
      old.switching = false;
      throw error;
    }
    this.stopLive(old);
    this.live.set(artifact.manifest.id, next);
    if (installation.enabled && (next.runner || importOnly) && !this.shutdown.signal.aborted) this.registerProviders(next);
    else this.stopLive(next);
    if (artifact.manifest.source) this.options.sourceInvalidated(artifact.manifest.id, next.state === 'ready');
    for (const version of [removed, old.installation.active]) if (version) await this.removeUnused(version.digest);
  }

  private makeLive(installation: Installation, artifact: NmpArtifact, kv: Record<string, unknown>): Live {
    return {
      installation, artifact, kv, state: 'installedDisabled', writes: Promise.resolve(), switching: false,
      generation: 0, playback: new AbortController(),
    };
  }

  private async activateLive(live: Live, waitForSlot = false): Promise<void> {
    const lifetime = live.playback.signal;
    live.state = 'starting';
    this.changed();
    try {
      if (!new PermissionLedger(live.installation.grants).requiredGranted(
        live.artifact.manifest.id, live.artifact.principal, live.artifact.manifest.permissions ?? [],
      )) throw requiredPermission(live.artifact.manifest.id);
      if (live.artifact.manifest.source?.mode !== 'import') await this.ensureRunner(live, waitForSlot);
      if (lifetime.aborted || live.state !== 'starting') return;
      this.registerProviders(live);
      this.changed();
    } catch (error) {
      if (lifetime.aborted || !live.installation.enabled || this.shutdown.signal.aborted) return;
      live.state = 'faulted';
      live.lastError = errorResult(error);
      this.changed();
      throw error;
    }
  }

  private ensureRunner(live: Live, waitForSlot = false): Promise<GuestRunner> {
    if (live.runner?.alive && !live.starting) return Promise.resolve(live.runner);
    if (!live.starting) {
      const starting = this.prepare(live, live.artifact.manifest.storageSchemaVersion, false, waitForSlot)
        .finally(() => { if (live.starting === starting) live.starting = undefined; });
      live.starting = starting;
    }
    return live.starting;
  }

  private async prepare(live: Live, from: number, migrate: boolean, waitForSlot = false): Promise<GuestRunner> {
    const signal = AbortSignal.any([this.shutdown.signal, live.playback.signal]);
    signal.throwIfAborted();
    const generation = ++live.generation;
    let runner = waitForSlot ? this.tryNewRunner(live) : this.newRunner(live);
    while (!runner) {
      // Startup may have more enabled plugins than process slots. Recheck for an idle slot while they finish.
      await delay(50, undefined, { signal, ref: false });
      signal.throwIfAborted();
      runner = this.tryNewRunner(live);
    }
    live.runner = runner;
    try {
      await this.handshake(live, runner, signal, migrate ? from : undefined);
      signal.throwIfAborted();
      if (generation !== live.generation) throw new DOMException('Cancelled', 'AbortError');
      return runner;
    } catch (error) {
      runner.close();
      this.runners.delete(runner);
      if (live.runner === runner) live.runner = undefined;
      throw error;
    }
  }

  private async handshake(live: Live, runner: GuestRunner, signal: AbortSignal, from?: number): Promise<void> {
    const { manifest, source } = live.artifact;
    const mode = manifest.source?.protocol === 'lx' ? 'lx' : manifest.source ? 'ceru' : 'nmp';
    const info = manifest.source ? {
      id: manifest.id,
      name: manifest.name, version: manifest.version, author: live.installation.active.publisherName, description: manifest.description ?? '',
    } : undefined;
    const to = manifest.storageSchemaVersion;
    const defer = from !== undefined && from !== to;
    let ready = await runner.start(mode, source, info, signal, defer);
    if (defer) {
      await runner.invoke('migrate', { fromSchemaVersion: from, toSchemaVersion: to }, 3000, signal);
      ready = await runner.invoke('setup', {}, 5000, signal);
    }
    if (manifest.source && manifest.source.mode !== 'import') validateSourceReady(manifest.source, manifest.id, ready);
    else validateReady(ready, manifest.providers ?? []);
  }

  private registerProviders(live: Live): void {
    const manifest = live.artifact.manifest;
    const generation = live.generation;
    const stops = (manifest.providers ?? []).map((metadata) => {
      const call = async (method: CatalogMethod, input: object, signal: AbortSignal, isolated = method === 'getLyrics') => {
        let runner: GuestRunner | undefined;
        try {
          signal.throwIfAborted();
          if (live.state !== 'ready') throw new DOMException('Cancelled', 'AbortError');
          if (isolated) {
            // Cancelling a guest call closes its runner. Isolate background requests from foreground catalog calls.
            runner = this.newRunner(live);
            await this.handshake(live, runner, signal);
          } else {
            runner = await this.ensureRunner(live);
          }
          return await runner.invoke(method, { providerKey: metadata.key, input }, 4500, signal);
        } catch (error) {
          if (!isolated && !signal.aborted && (!runner || !runner.alive) && live.state === 'ready') {
            live.lastError = errorResult(error);
            this.changed();
          }
          throw error;
        } finally {
          if (isolated) runner?.close();
          if (runner && !runner.alive) this.runners.delete(runner);
          if (!isolated) this.scheduleIdle(live);
        }
      };
      const provider: CatalogProvider = {
        registration: {
          pluginId: manifest.id, pluginName: manifest.name, providerKey: metadata.key,
          platforms: metadata.platforms, methods: metadata.methods, discoverSections: metadata.discoverSections,
          generation,
        },
        artworkPrincipal: live.artifact.principal,
        allowsArtworkOrigin: (origin) => (manifest.permissions ?? []).some(({ key }) => this.canRequestOrigin(live, key, origin)),
        search: ({ signal, ...input }) => call('search', input, signal),
        searchArtwork: ({ signal, ...input }) => call('search', input, signal, true),
        home: ({ signal, ...input }) => call('home', input, signal),
        discover: ({ signal, ...input }) => call('discover', input, signal),
        getPlaylist: ({ signal, ...input }) => call('getPlaylist', input, signal),
        getLyrics: ({ signal, ...input }) => call('getLyrics', input, signal),
        resolvePlaylistRef: ({ signal, ...input }) => call('resolvePlaylistRef', input, signal),
      };
      return this.options.catalog.register(provider);
    });
    live.dispose = () => { for (const stop of stops) stop(); };
    live.state = 'ready';
    live.lastError = null;
    this.scheduleIdle(live);
  }

  private scheduleIdle(live: Live): void {
    clearTimeout(live.idle);
    if (live.state !== 'ready' || !live.runner?.alive) return;
    live.idle = setTimeout(() => {
      if (live.runner?.busy) this.scheduleIdle(live);
      else if (live.runner) {
        live.runner.close();
        this.runners.delete(live.runner);
        live.runner = undefined;
      }
    }, 60_000).unref();
  }

  private stopLive(live: Live): void {
    live.generation++;
    live.playback.abort();
    live.playback = new AbortController();
    clearTimeout(live.idle);
    live.dispose?.();
    live.dispose = undefined;
    if (live.runner) { live.runner.close(); this.runners.delete(live.runner); }
    live.runner = undefined;
    live.starting = undefined;
  }

  private newRunner(live: Live): GuestRunner {
    const runner = this.tryNewRunner(live);
    if (!runner) throw new HostError('UNKNOWN', '插件进程已满，请稍后重试。', true);
    return runner;
  }

  private tryNewRunner(live: Live): GuestRunner | undefined {
    for (const runner of this.runners) if (!runner.alive) this.runners.delete(runner);
    if (this.runners.size >= MAX_RUNNERS) {
      const idle = [...this.live.values()].find((other) =>
        other !== live && other.state === 'ready' && !other.starting && other.runner?.alive && !other.runner.busy);
      if (!idle?.runner) return;
      idle.runner.close();
      this.runners.delete(idle.runner);
      idle.runner = undefined;
    }
    const runner = new GuestRunner(this.options.transport, this.rpcFor(live));
    this.runners.add(runner);
    return runner;
  }

  private rpcFor(live: Live): GuestRpc {
    let networkRequests = 0;
    return async (method, raw, { phase, signal }) => {
      const args = record(raw);
      if (method === 'timer.wait') { await timer(args.delay, signal); return null; }
      if (method === 'net.request' || method === 'lx.request') {
        const lx = method === 'lx.request';
        const source = live.artifact.manifest.source;
        const requestPermission = source?.mode === 'import' ? undefined : source?.requestPermission;
        if (lx ? !requestPermission || phase !== 'lx.musicUrl' : !['search', 'home', 'discover', 'getPlaylist', 'getLyrics', 'resolvePlaylistRef', 'ceru.resolve'].includes(phase)) {
          throw requiredPermission(live.artifact.manifest.id);
        }
        if (networkRequests >= 2) throw new HostError('UNKNOWN', '插件的并发网络请求达到上限。', true);
        const key = lx ? requestPermission! : text(args.permissionKey);
        const authorize = (origin: string) => {
          if (!this.canRequestOrigin(live, key, origin)) throw requiredPermission(live.artifact.manifest.id);
        };
        networkRequests++;
        const input = record(args.input);
        try {
          const headerPolicy = lx ? 'lx' : live.artifact.manifest.kind === 'catalog' ? 'catalog' : 'default';
          return await guestHttp(this.options.network, lx ? { ...input, url: args.url } : input, authorize, signal, headerPolicy);
        } finally { networkRequests--; }
      }
      if (!['kv.get', 'kv.set', 'kv.delete'].includes(method)) throw new HostError('UNKNOWN', '宿主能力不可用。');
      const key = text(args.key, 128);
      if (method === 'kv.get') return { value: Object.hasOwn(live.kv, key) ? live.kv[key] : undefined };
      if (phase === 'setup' || phase === 'configure' || live.switching) throw new HostError('UNKNOWN', '当前插件数据为只读。', true);
      if (method === 'kv.set' && !Object.hasOwn(args, 'value')) throw new HostError('UNKNOWN', '插件存储值必须为 JSON。');
      const work = live.writes.then(async () => {
        signal.throwIfAborted();
        if (live.switching) throw new HostError('UNKNOWN', '当前插件数据为只读。', true);
        const next = Object.assign(EMPTY_KV(), live.kv);
        if (method === 'kv.set') next[key] = args.value;
        else delete next[key];
        if (Buffer.byteLength(JSON.stringify(next)) > KV_LIMIT || Object.keys(next).length > 2048) {
          throw new HostError('UNKNOWN', '插件存储空间已满。');
        }
        if (phase !== 'migrate') await this.options.storage.write([kvEntry(live.installation.active, next)]);
        live.kv = next;
        return null;
      });
      live.writes = work.catch(() => {});
      return await work;
    };
  }

  private canRequestOrigin(live: Live, key: string, origin: string): boolean {
    const { manifest, principal } = live.artifact;
    const ledger = new PermissionLedger(live.installation.grants);
    return ledger.canRequestOrigin(manifest.id, principal, manifest.permissions ?? [], key, origin);
  }

  private describe(live: Live): PluginDTO {
    const { active, previous, repoId, enabled, grants } = live.installation;
    const manifest = active.manifest;
    const ledger = new PermissionLedger(grants);
    const candidate = this.candidate(live);
    const pending = this.candidates.get(manifest.id);
    const declarations = manifest.permissions ?? [];
    const permissions: PluginDTO['permissions'] = declarations.map((item) => ({
      ...item, origins: item.origins ?? [], required: item.required === true,
      granted: ledger.status(manifest.id, active.principal, declarations, item.key) === 'granted',
    }));
    if (candidate && pending && sameListing(candidate, pending.entry) && pending.expires >= Date.now()) {
      for (const item of pending.artifact.manifest.permissions ?? []) {
        const current = declarations.find(({ key }) => key === item.key);
        if (!current || item.name !== current.name || (item.required && !current.required)
          || (item.origins ?? []).some((origin) => !current.origins?.includes(origin))) {
          const projected = { ...item, origins: item.origins ?? [], required: item.required === true, granted: false, isNewInCandidate: true };
          const index = permissions.findIndex(({ key }) => key === item.key);
          if (index === -1) permissions.push(projected);
          else permissions[index] = projected;
        }
      }
    }
    let repoIcon: string | undefined;
    if (!active.icon && !candidate?.icon) {
      try { repoIcon = this.repos.find(manifest.id)?.icon; } catch {}
    }
    const resolvedIcon = active.icon ?? candidate?.icon ?? repoIcon;
    return {
      id: manifest.id, name: manifest.name, short: shortPluginName(manifest.name, manifest.kind), ...(resolvedIcon ? { icon: resolvedIcon } : {}), ...(active.customUi ? { customUi: active.customUi } : {}), kind: manifest.kind,
      publisherId: manifest.publisherId, publisherName: active.publisherName, repoId,
      official: repoId === OFFICIAL_REPO_ID && active.origin === 'store',
      version: manifest.version, previousVersion: previous?.manifest.version,
      candidateVersion: candidate?.version, hasUpdate: !!candidate, installed: true, desiredEnabled: enabled,
      state: live.state, installSource: active.origin, artifactSha256: active.digest,
      apiVersion: manifest.apiVersion, minAppVersion: manifest.minAppVersion, tags: [], description: manifest.description ?? '',
      discoverSections: [...new Set((manifest.providers ?? []).flatMap(sectionsFor))],
      homeProviders: (manifest.providers ?? []).filter((provider) =>
        provider.methods.includes('home') || sectionsFor(provider).includes('recommend')).map(({ key }) => key),
      platforms: manifest.source && manifest.source.mode !== 'import'
        ? Object.keys(manifest.source.platforms) : [...new Set((manifest.providers ?? []).flatMap(({ platforms }) => platforms))],
      permissions, lastError: live.lastError ?? null, rollbackAvailable: !!previous, supportedInV1: supported(manifest.kind),
    };
  }

  private candidate(live: Live): RegistryEntry | undefined {
    const { active, repoId } = live.installation;
    try {
      const entry = this.repos.find(active.manifest.id, repoId);
      if (entry && compareVersions(entry.version, active.manifest.version) > 0) return entry;
    } catch {}
  }

  private async download(entry: RegistryEntry): Promise<Omit<Staged, 'expires'>> {
    const bytes = await this.repos.download(entry);
    const artifact = await this.inspect(bytes);
    const { manifest } = artifact;
    if (manifest.id !== entry.id) {
      throw new HostError('PLUGIN_UPDATE_FAILED', '下载的插件包 ID 与商店条目不一致。');
    }
    if (entry.repoId === OFFICIAL_REPO_ID && (manifest.version !== entry.version || manifest.kind !== entry.kind)) {
      throw new HostError('PLUGIN_UPDATE_FAILED', '下载的插件包版本或类型与商店条目不一致。');
    }
    return { bytes, artifact };
  }

  private async load(version: Version): Promise<NmpArtifact> {
    const bytes = await readBoundedFile(this.artifactPath(version.digest), MAX_ARTIFACT);
    const artifact = await this.inspect(bytes);
    if (artifact.digest !== version.digest) {
      throw new HostError('PLUGIN_UPDATE_FAILED', '已安装插件包的内容已改变。');
    }
    return artifact;
  }

  private async persistArtifact({ artifact, bytes }: Omit<Staged, 'expires'>, repair = false): Promise<void> {
    await mkdir(join(this.options.root, 'artifacts'), { recursive: true });
    const file = this.artifactPath(artifact.digest);
    if (repair) await unlink(file).catch((error) => { if (error.code !== 'ENOENT') throw error; });
    try { await writeFile(file, bytes, { flag: 'wx', flush: true }); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const existing = await this.inspect(await readBoundedFile(file, MAX_ARTIFACT));
      if (existing.digest !== artifact.digest) throw new HostError('PLUGIN_SIGNATURE_INVALID', '已缓存的插件包已损坏。');
    }
  }

  private async saveWithArtifact(staged: Omit<Staged, 'expires'>, installation: Installation, rows: StorageEntry[]): Promise<void> {
    this.shutdown.signal.throwIfAborted();
    try {
      await this.persistArtifact(staged);
      this.shutdown.signal.throwIfAborted();
      await this.save(installation, rows);
    } catch (error) {
      // If the storage worker stopped before acknowledging the write, its transaction may have committed.
      // Keep the file until the database can confirm that no installation references it.
      const installed = await this.options.storage.read<Installation>('plugin').catch(() => undefined);
      const { digest } = staged.artifact;
      if (installed && !installed.some((value) => referencesArtifact(value, digest))) await this.removeUnused(digest);
      throw error;
    }
  }

  private async loadPublisherKeys(): Promise<void> {
    try {
      const bytes = await readBoundedFile(join(this.options.root, 'trusted-publishers.json'), 64 * 1024);
      const input: unknown = JSON.parse(bytes.toString('utf8'));
      if (!Array.isArray(input) || input.length > 128) return;
      for (const item of input) {
        try {
          const key = readPublisher(item);
          if (!this.keys.has(key.keyId)) this.keys.set(key.keyId, key);
        }
        catch {}
      }
    } catch {}
  }

  private artifactPath(digest: string): string {
    if (!/^[0-9a-f]{64}$/.test(digest)) throw new HostError('PLUGIN_SIGNATURE_INVALID', '插件文件摘要无效。');
    return join(this.options.root, 'artifacts', `${digest}.nmp`);
  }

  private async pruneArtifacts(): Promise<void> {
    const files = await readdir(join(this.options.root, 'artifacts')).catch(() => []);
    for (const file of files) {
      const digest = /^([0-9a-f]{64})\.nmp$/.exec(file)?.[1];
      if (digest) await this.removeUnused(digest);
    }
  }

  private async removeUnused(digest: string): Promise<void> {
    for (const { installation } of this.live.values()) {
      if (referencesArtifact(installation, digest)) return;
    }
    await unlink(this.artifactPath(digest)).catch(() => {});
  }

  private inspect(bytes: Buffer): Promise<NmpArtifact> { return inspectArtifact(bytes, this.options.version, this.keys); }
  private require(id: string): Live {
    const live = this.live.get(id);
    if (!live) throw new HostError('UNKNOWN', '插件尚未安装。');
    return live;
  }
  private requirePlaybackSource(id: string): Live {
    const live = this.require(id);
    const source = live.artifact.manifest.source;
    if (!source || source.mode === 'import' || live.state !== 'ready' || !live.installation.enabled) {
      throw new HostError('SOURCE_REQUIRED', '请先在插件中心启用此音乐源。', true, 'openPlugins', id);
    }
    return live;
  }
  private save(value: Installation, rows: StorageEntry[] = []): Promise<void> {
    return this.options.storage.write([{ namespace: 'plugin', id: value.active.manifest.id, value }, ...rows]);
  }
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const work = this.tail.then(() => { this.shutdown.signal.throwIfAborted(); return fn(); });
    this.tail = work.catch(() => {});
    return work;
  }
  private changed(): PluginsSnapshot {
    const value = this.list();
    this.options.changed(value);
    return value;
  }
}

function supported(kind: NmpManifest['kind']): boolean {
  return kind === 'catalog' || kind === 'source';
}

function sameListing(left: RegistryEntry, right: RegistryEntry): boolean {
  return left.repoId === right.repoId && left.version === right.version && left.sha256 === right.sha256
    && left.assetId === right.assetId && left.url === right.url;
}

export function sectionsFor(provider: NmpProviderDeclaration): DiscoverSection[] {
  return provider.discoverSections ?? (provider.methods.includes('discover') ? ['recommend', 'ranks', 'playlists'] : []);
}

export async function guestHttp(
  network: NetworkBroker, input: Record<string, unknown>, authorize: (origin: string) => void, signal: AbortSignal,
  headerPolicy?: RequestHeaderPolicy,
): Promise<unknown> {
  const url = httpsUrl(text(input.url, 4096));
  const method = typeof input.method === 'string' ? input.method.toUpperCase() : 'GET';
  if (method !== 'GET' && method !== 'POST') throw new HostError('UNKNOWN', '仅支持 GET 和 POST。');
  const encoding = input.responseEncoding ?? 'utf8';
  if (encoding !== 'utf8' && encoding !== 'base64') throw new HostError('UNKNOWN', '不支持的响应编码。');
  const headers = requestHeaders(input.headers, headerPolicy);
  let body = typeof input.body === 'string' ? input.body : undefined;
  if (input.body && typeof input.body === 'object') {
    body = JSON.stringify(input.body);
    headers['content-type'] ??= 'application/json';
  }
  if (body && Buffer.byteLength(body) > 128 * 1024) throw new HostError('UNKNOWN', '请求正文过大。');
  const response = await network.request({ method, url: url.href, headers, headerPolicy, body, authorize, signal });
  const bytes = await boundedBody(response, 512 * 1024);
  return { status: response.status, url: response.url, headers: Object.fromEntries(response.headers), body: bytes.toString(encoding) };
}

export async function timer(value: unknown, signal: AbortSignal): Promise<void> {
  const delay = Math.min(5000, Math.max(0, typeof value === 'number' && Number.isFinite(value) ? value : 0));
  const { setTimeout } = await import('node:timers/promises');
  await setTimeout(delay, undefined, { signal });
}

function versionOf(artifact: NmpArtifact, origin: Version['origin']): Version {
  return { manifest: artifact.manifest, ...(artifact.icon ? { icon: artifact.icon } : {}), ...(artifact.customUi ? { customUi: artifact.customUi } : {}), digest: artifact.digest, principal: artifact.principal,
    keyId: artifact.publisher?.keyId, publisherName: artifact.publisher?.name ?? artifact.manifest.publisherId, origin };
}

function validateReady(value: unknown, declarations: NmpProviderDeclaration[]): void {
  if (!Array.isArray(value) || value.length !== declarations.length) throw new HostError('UNKNOWN', '实际注册的 Provider 与清单不一致。');
  const ready = new Map(value.map((item) => { const row = record(item); return [text(row.key), row.methods]; }));
  for (const provider of declarations) {
    const methods = ready.get(provider.key);
    if (!Array.isArray(methods) || methods.length !== provider.methods.length || provider.methods.some((method) => !methods.includes(method))) {
      throw new HostError('UNKNOWN', '实际注册的 Provider 方法与清单不一致。');
    }
  }
}

function trimStaged<T extends { expires: number }>(entries: Map<string, T>): void {
  for (const [key, value] of entries) if (value.expires < Date.now()) entries.delete(key);
  if (entries.size >= 5) entries.delete(entries.keys().next().value!);
}
function referencesArtifact(installation: Installation, digest: string): boolean {
  return installation.active.digest === digest || installation.previous?.digest === digest;
}

function kvKey(version: Version): string { return `${version.manifest.id}:${version.digest}`; }
function kvEntry(version: Version, value: Record<string, unknown>): StorageEntry {
  const key = kvKey(version);
  return { namespace: 'pluginKV', id: key, value: { key, value } };
}
function requiredPermission(pluginId: string): HostError {
  return new HostError('PLUGIN_PERMISSION_REQUIRED', '请先确认插件需要的网络权限。', true, 'grantPermission', pluginId);
}

function shortPluginName(name: string, kind: NmpManifest['kind']): string {
  const trimmed = name.trim();
  if (kind === 'catalog') {
    const compact = trimmed.replace(/\s*(?:音乐)?曲库$/, '').trim();
    if (compact) return compact.slice(0, 12);
  }
  return trimmed.slice(0, 12);
}
