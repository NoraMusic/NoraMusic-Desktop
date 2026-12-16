import { randomUUID } from 'node:crypto';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import type { MusicSourceDTO, MusicSourceUpdateAlert, Quality, TrackSummary } from '../../shared';
import type { CatalogService } from '../catalog/catalogService';
import type { HostMusicSourceDTO, HostSourcesSnapshot, SourceInstallHint } from '../contracts/plugin';
import type { LibraryService } from '../library/libraryService';
import type { DesktopStorage, StorageEntry } from '../library/storage';
import type { RemoteMedia } from '../playback/mediaBroker';
import type { ResolveRemote, SourceChange } from '../playback/playbackCoordinator';
import { SourceEpochController } from '../playback/sourceEpoch';
import { HostError, invalid, record, text } from '../runtime/hostError';
import { MAX_SCRIPT, readBoundedFile, sha256 } from './artifact';
import { buildMusicInfo, deriveLxBinding, inspectLx, QUALITIES, readHandshake, readSourceBinding, readSyncedLxBinding } from './lxMetadata';
import { normalizeOrigin } from './manifest';
import { boundedBody, httpsUrl, lxMediaUrl, requestHeaders, type NetworkBroker } from './network';
import { guestHttp, timer, type PluginService } from './pluginService';
import { OFFICIAL_REPO_ID } from './repositories';
import { GuestRunner, type GuestTransportFactory } from './runnerClient';
import { CERU_SOURCE_ID, LUOXUE_SOURCE_ID } from './sourcePackage';

interface Source {
  dto: MusicSourceDTO;
  fileName: string;
  pendingApiOriginsOnly?: true;
  subscriptionUrl?: string;
}

interface Runtime {
  runner: GuestRunner;
  capabilities: Map<string, Quality[]>;
}

type Candidate = { dto: HostMusicSourceDTO; row?: undefined } | { dto: MusicSourceDTO; row: Source };
type LxBinding = Record<string, unknown> | undefined;

interface Options {
  storage: DesktopStorage;
  library: LibraryService;
  catalog?: Pick<CatalogService, 'recoverLxBinding'>;
  network: NetworkBroker;
  root: string;
  transport: GuestTransportFactory;
  plugins: Pick<PluginService, 'lxImporter' | 'playbackSources' | 'preparePlaybackSource' | 'preflightPlaybackSource' | 'resolvePlaybackSource' | 'testPlaybackSource' | 'uninstallPlugin'>;
  changed(state: HostSourcesSnapshot): void;
  activeChanged(change: SourceChange): void;
}

interface CacheEntry {
  media: RemoteMedia;
  quality: Quality;
  until: number;
}

const SOURCE_LIMIT = 32;
const CACHE_LIMIT = 128;
// NoraMusic's old test script was distributed under both repository URLs, with LF or CRLF.
const RETIRED_SAMPLE_DIGESTS = new Set([
  'edf9d00a08706c0622224585cd4070c4f798cc60a06ef49bad38dcadd66ab645',
  '1bd1e153989cb19e1ab093e2268ad2933a4dd9cccb95f751e8b9f8d21b340d6e',
  '013d689c1cce604dcb1e267d0cd032e3b4d5ea048dc8e260d152011c505dda31',
  'e7de506e59b7b110244636aeae7b2c50b312fc32bf6bf3d26c238fb9496b7cf7',
]);
const INSTALL_HINT: SourceInstallHint = {
  action: 'openPlugins', kind: 'source', repoId: OFFICIAL_REPO_ID, pluginIds: [LUOXUE_SOURCE_ID, CERU_SOURCE_ID],
  message: '尚未安装音乐源插件。请前往插件商店安装洛雪音源或澜音音源。',
};

export class LxService {
  private readonly rows = new Map<string, Source>();
  private readonly epoch = new SourceEpochController();
  private readonly cache = new Map<string, CacheEntry>();
  private readonly runners = new Map<GuestRunner, string>();
  private readonly runtimes = new Map<string, Runtime>();
  private readonly starting = new Map<string, { controller: AbortController; work: Promise<Runtime> }>();
  private readonly activations = new Map<string, { controller: AbortController; work: Promise<HostSourcesSnapshot> }>();
  private readonly sourceScopes = new Map<string, AbortController>();
  private readonly stopping = new AbortController();
  private legacyScope = new AbortController();
  private lxWasAvailable = false;
  private readonly pluginTests = new Map<string, HostMusicSourceDTO['lastTest']>();
  private readonly updateAlerts = new Map<string, MusicSourceUpdateAlert>();
  private tail: Promise<unknown> = Promise.resolve();
  private testing = false;

  constructor(private readonly options: Options) {}

  async restore(): Promise<void> {
    const [sources, [active]] = await Promise.all([
      this.options.storage.read<Source>('lxSource'),
      this.options.storage.read<{ id?: string; ids?: string[] }>('lxActive'),
    ]);
    // Older versions mixed URL guesses, media redirects and actual API requests.
    // Rediscover unconfirmed origins at request time and keep existing approvals.
    const oldPrompts = sources.filter((row) => !row.pendingApiOriginsOnly && row.dto.pendingOrigins.length);
    for (const row of oldPrompts) {
      row.dto = {
        ...row.dto,
        pendingOrigins: [],
        handshakeStatus: row.dto.handshakeStatus === 'needsPermission' ? 'untested' : row.dto.handshakeStatus,
      };
    }
    if (oldPrompts.length) await this.options.storage.write(oldPrompts.map((row) => this.entry(row, row.dto)));
    for (const row of sources) this.rows.set(row.dto.id, row);
    this.lxWasAvailable = this.legacyAvailable();
    if (active) {
      const saved = Array.isArray(active.ids) ? active.ids : active.id ? [active.id] : [];
      const plugins = new Set(this.options.plugins.playbackSources()
        .filter((source) => source.supportedInV1 && source.pluginState === 'ready').map(({ id }) => id));
      const available = [...new Set(saved)].filter((id) => plugins.has(id) || this.scriptAvailable(id));
      if (!Array.isArray(active.ids) || available.length !== saved.length) {
        await this.options.storage.write([this.activeEntry(available)]);
      }
      this.epoch.setActiveSourceIds(available);
    }
    this.changed();
  }

  list(): HostSourcesSnapshot {
    const { activeSourceIds, activeSourceId, epoch } = this.epoch.snapshot();
    const plugins = this.options.plugins.playbackSources();
    const lxImporter = this.lxImporter(plugins);
    const scripts = lxImporter?.state === 'ready' ? [...this.rows.values()]
      .filter(({ dto }) => !lxImporter.importOnly || !RETIRED_SAMPLE_DIGESTS.has(dto.scriptDigest))
      .map(({ dto }) => {
        const updateAlert = this.updateAlerts.get(dto.id);
        return { ...dto, pluginId: lxImporter.pluginId, ...(updateAlert ? { updateAlert } : {}) };
      }) : [];
    return {
      sources: [...plugins, ...scripts].map((dto) => ({
        ...structuredClone(dto), active: this.epoch.has(dto.id),
        ...(this.pluginTests.has(dto.id) && { lastTest: this.pluginTests.get(dto.id) }),
      })),
      activeSourceIds, activeSourceId, sourceEpoch: epoch, protocolMatrix: { lxV2: 'supported', ceruV3: 'resolveOnly' },
      ...(lxImporter && { lxImporter }),
      ...(!lxImporter && !plugins.length && { installHint: structuredClone(INSTALL_HINT) }),
    };
  }

  pluginsChanged(): HostSourcesSnapshot {
    this.reconcileImporter();
    return this.list();
  }

  pluginInvalidated(pluginId: string, replacementReady: boolean): void {
    this.pluginTests.delete(pluginId);
    this.reconcileImporter({ id: pluginId, replacementReady });
    this.changed();
  }

  cloudSubscriptions(): Array<{ kind: 'source'; name: string; url: string }> {
    return [...this.rows.values()].flatMap((row) => row.subscriptionUrl
      ? [{ kind: 'source', name: row.dto.name, url: row.subscriptionUrl }] : []);
  }

  async importFromUrl({ url, name }: { url: string; name?: string }): Promise<MusicSourceDTO> {
    this.requireLegacyAdapter();
    const parsed = httpsUrl(url);
    const signal = AbortSignal.any([AbortSignal.timeout(12_000), this.stopping.signal, this.legacyScope.signal]);
    const response = await this.options.network.request({
      url: parsed.href, signal, authorize: () => {},
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new HostError('SOURCE_RESOLVE_FAILED', '无法下载 LX 脚本。', true);
    }
    const bytes = await boundedBody(response, MAX_SCRIPT);
    signal.throwIfAborted();
    return await this.import(bytes, basename(parsed.pathname) || 'source.js', { type: 'url', url: `${parsed.origin}${parsed.pathname}`, subscriptionUrl: !parsed.href.includes('?') ? parsed.href : undefined, name });
  }

  async importFromFile({ fileName, filePath }: { fileName: string; filePath?: string }): Promise<MusicSourceDTO> {
    if (!filePath || extname(fileName).toLowerCase() !== '.js') throw new HostError('UNKNOWN', '请选择 LX .js 文件。');
    return await this.import(await readBoundedFile(filePath, MAX_SCRIPT), fileName, { type: 'file' });
  }

  async importVerified(fileName: string, bytes: Buffer): Promise<MusicSourceDTO> {
    return await this.import(bytes, fileName, { type: 'file' });
  }

  approveOrigins({ sourceId, origins }: { sourceId: string; origins: string[] }): Promise<HostSourcesSnapshot> {
    if (this.plugin(sourceId)) {
      return Promise.reject(new HostError('PLUGIN_PERMISSION_REQUIRED', '请在插件中心确认此音乐源的权限。', true, 'openPlugins', sourceId));
    }
    return this.serial(async () => {
      this.requireLegacyAdapter();
      const row = this.require(sourceId);
      const approved = origins.map(normalizeOrigin);
      if (approved.some((origin) => !origin || !row.dto.pendingOrigins.includes(origin))) {
        throw new HostError('PLUGIN_PERMISSION_REQUIRED', '网络域清单已变化，请重新核对。', true, 'grantPermission', sourceId);
      }
      const next = {
        ...row.dto,
        approvedOrigins: [...new Set([...row.dto.approvedOrigins, ...approved as string[]])].sort(),
        pendingOrigins: row.dto.pendingOrigins.filter((origin) => !approved.includes(origin)),
      };
      if (!next.pendingOrigins.length && next.handshakeStatus === 'needsPermission') next.handshakeStatus = 'untested';
      await this.save(row, next);
      return this.changed();
    });
  }

  activate({ sourceId }: { sourceId: string }): Promise<HostSourcesSnapshot> {
    if (this.epoch.has(sourceId)) return Promise.resolve(this.list());
    const pending = this.activations.get(sourceId);
    if (pending) return pending.work;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, this.stopping.signal]);
    const work = this.enableSource(sourceId, signal).finally(() => {
      if (this.activations.get(sourceId)?.controller === controller) this.activations.delete(sourceId);
    });
    this.activations.set(sourceId, { controller, work });
    return work;
  }

  private async enableSource(sourceId: string, signal: AbortSignal): Promise<HostSourcesSnapshot> {
    const plugin = this.plugin(sourceId);
    const row = plugin ? undefined : this.require(sourceId);
    if (row) this.requireLegacyAdapter();
    let candidate: Runtime | undefined;
    try {
      if (row) {
        if (row.dto.pendingOrigins.length) throw new OriginRequired(sourceId, row.dto.pendingOrigins[0]);
        candidate = await this.launch(row, signal);
      } else {
        if (plugin?.pendingOrigins.length) {
          throw new HostError('PLUGIN_PERMISSION_REQUIRED', '请确认此音乐源插件的权限。', true, 'grantPermission', sourceId);
        }
        await this.options.plugins.preparePlaybackSource(sourceId, signal);
      }
      return await this.serial(async () => {
        signal.throwIfAborted();
        const append = (ids: string[]) => [...ids, sourceId];
        if (row && candidate) {
          this.requireAvailable(row);
          if (row.dto.pendingOrigins.length) throw new OriginRequired(sourceId, row.dto.pendingOrigins[0]);
          const runtime = candidate;
          const ready = this.ready(row, runtime.capabilities);
          await this.updateOrder(append, {
            signal, entries: [this.entry(row, ready)],
            onCommit: () => {
              row.dto = ready;
              this.runtimes.set(sourceId, runtime);
              candidate = undefined;
            },
          });
        } else {
          await this.updateOrder(append, { signal });
        }
        return this.changed();
      });
    } catch (error) {
      if (row && !signal.aborted && !(error instanceof HostError && error.code === 'PLUGIN_PERMISSION_REQUIRED')) {
        await this.recordFailure(row).catch(() => {});
      }
      if (error instanceof HostError || signal.aborted) throw error;
      throw new HostError('SOURCE_RESOLVE_FAILED', '音乐源未能完成握手。', true, 'chooseSource', sourceId);
    } finally {
      if (candidate) this.closeRuntime(candidate);
    }
  }

  deactivate({ sourceId }: { sourceId?: string } = {}): Promise<HostSourcesSnapshot> {
    for (const id of sourceId === undefined ? this.activations.keys() : [sourceId]) this.abortActivation(id);
    return this.serial(async () => {
      await this.updateOrder((ids) => sourceId === undefined ? [] : ids.filter((id) => id !== sourceId));
      return this.changed();
    });
  }

  reorderActive({ sourceIds }: { sourceIds: string[] }): Promise<HostSourcesSnapshot> {
    return this.serial(async () => {
      await this.updateOrder((ids) => {
        const order = new Set(sourceIds);
        if (order.size !== sourceIds.length || order.size !== ids.length || !ids.every((id) => order.has(id))) {
          invalid('已启用音源列表已变化，请重试排序。');
        }
        return sourceIds;
      });
      return this.changed();
    });
  }

  async testSource({ sourceId }: { sourceId: string }): Promise<HostMusicSourceDTO> {
    const plugin = this.plugin(sourceId);
    if (plugin) return this.testPlugin(plugin);
    this.requireLegacyAdapter();
    const row = this.require(sourceId);
    if (this.testing) throw new HostError('UNKNOWN', '正在测试另一个音乐源。', true);
    this.testing = true;
    const started = performance.now();
    const scope = this.sourceScope(sourceId);
    const signal = AbortSignal.any([this.stopping.signal, scope, AbortSignal.timeout(12_000)]);
    let test: Runtime | undefined;
    let status: MusicSourceDTO['handshakeStatus'] = 'failed';
    let result: NonNullable<MusicSourceDTO['lastTest']>['status'] = 'failed';
    let message = 'LX 握手失败。';
    try {
      test = await this.launch(row, signal);
      status = 'ready';
      result = 'handshake_ok';
      message = 'LX 握手可用。';
      const sample = this.options.library.findRemoteTrack([...test.capabilities.keys()]);
      if (sample) {
        const binding = await this.prepareLxBinding(sample, signal);
        const resolved = await this.resolveOn(row, test, sample, 'flac24bit', binding, signal);
        await probeMedia(resolved.media, signal);
        result = 'sample_ok';
        message = `样本解址与媒体读取成功（${resolved.quality}）。`;
      } else message = 'LX 握手可用，搜索相应平台的曲目后可测试样本。';
    } catch (error) {
      if (signal.aborted && signal.reason?.name === 'AbortError') throw signal.reason;
      status = test ? 'ready' : 'failed';
      result = 'failed';
      message = error instanceof HostError ? error.message : test ? '样本媒体暂不可用。' : message;
    } finally {
      this.closeRuntime(test);
      this.testing = false;
    }
    return this.serial(async () => {
      scope.throwIfAborted();
      if (this.rows.get(sourceId) !== row || !this.scriptAvailable(sourceId)) throw new DOMException('Cancelled', 'AbortError');
      const next = {
        ...(test ? this.ready(row, test.capabilities) : row.dto),
        handshakeStatus: row.dto.pendingOrigins.length ? 'needsPermission' as const : status,
        lastTest: { status: result, message, testedAt: new Date().toISOString(), latencyMs: Math.round(performance.now() - started) },
      };
      await this.save(row, next);
      this.changed();
      const updateAlert = this.updateAlerts.get(sourceId);
      return { ...next, active: this.epoch.has(sourceId), ...(updateAlert ? { updateAlert } : {}) };
    });
  }

  async testAllSources(): Promise<HostSourcesSnapshot> {
    for (const dto of this.list().sources) {
      if (dto.originType === 'plugin' ? this.plugin(dto.id)?.pluginState === 'ready' : this.rows.has(dto.id) && this.legacyAvailable()) {
        await this.testSource({ sourceId: dto.id });
      }
    }
    return this.list();
  }

  async removeSource({ sourceId }: { sourceId: string }): Promise<HostSourcesSnapshot> {
    if (this.plugin(sourceId)) {
      await this.options.plugins.uninstallPlugin({ pluginId: sourceId });
      return this.list();
    }
    this.abortActivation(sourceId);
    return this.serial(async () => {
      const row = this.require(sourceId);
      await this.updateOrder((ids) => ids.filter((id) => id !== sourceId), {
        entries: [{ namespace: 'lxSource', id: sourceId }],
        revoked: [sourceId],
        onCommit: () => {
          this.rows.delete(sourceId);
          this.updateAlerts.delete(sourceId);
        },
      });
      await unlink(this.scriptPath(row.dto.scriptDigest)).catch(() => {});
      return this.changed();
    });
  }

  preflightDownload = async (track: TrackSummary, preferred: Quality, verifyUrl: boolean): Promise<void> => {
    if (track.key.kind !== 'remote') return;
    if (verifyUrl) {
      await this.resolve(track, preferred, this.stopping.signal);
      return;
    }
    const { platform, trackId } = track.key;
    await this.withSourceFallback(track, this.stopping.signal, async ({ row, dto }, _signal, getBinding) => {
      if (row) {
        const available = this.runtimes.get(dto.id)?.capabilities.get(platform) ?? dto.qualities;
        legacyQualityChoices(dto.id, available, track, preferred);
        buildMusicInfo(platform, trackId, track.title, track.artistText, track.album, await getBinding());
      } else {
        const saved = dto.protocol === 'lx' ? this.savedLxBinding(track) : undefined;
        try {
          this.options.plugins.preflightPlaybackSource(dto.id, track, preferred, saved);
        } catch (error) {
          if (!(error instanceof HostError) || error.code !== 'SOURCE_MISSING_BINDING' || dto.protocol !== 'lx') throw error;
          this.options.plugins.preflightPlaybackSource(dto.id, track, preferred, await getBinding());
        }
      }
    });
  };

  resolve: ResolveRemote = (track, preferred, signal, refresh) =>
    this.withSourceFallback(track, signal, async ({ dto, row }, cancel, getBinding) => {
      const { id, scriptDigest } = dto;
      const key = JSON.stringify([id, scriptDigest, track.id, preferred]);
      const cached = this.cache.get(key);
      if (!refresh && cached && cached.until > Date.now()) return cached;
      this.cache.delete(key);
      const lifetime = this.sourceScope(id);
      const binding = dto.protocol === 'lx' ? await getBinding() : undefined;
      cancel.throwIfAborted();
      const result = row
        ? await this.resolveLegacy(row, track, preferred, binding, cancel)
        : await this.options.plugins.resolvePlaybackSource(id, track, preferred, binding, cancel);
      await probeMedia(result.media, cancel);
      cancel.throwIfAborted();
      const media: RemoteMedia = {
        ...result.media,
        sourceId: id,
        open: async (request) => {
          const signal = AbortSignal.any([request.signal, lifetime, this.stopping.signal]);
          signal.throwIfAborted();
          return result.media.open({ ...request, signal });
        },
      };
      if (this.cache.size >= CACHE_LIMIT) this.cache.delete(this.cache.keys().next().value!);
      this.cache.set(key, { media, quality: result.quality, until: Math.min(Date.now() + 30_000, media.expiresAt ?? Infinity) });
      return { media, quality: result.quality };
    });

  private async withSourceFallback<T>(
    track: TrackSummary, signal: AbortSignal,
    attempt: (candidate: Candidate, signal: AbortSignal, binding: () => Promise<LxBinding>) => Promise<T>,
  ): Promise<T> {
    signal.throwIfAborted();
    this.stopping.signal.throwIfAborted();
    if (track.key.kind !== 'remote') throw new HostError('SOURCE_MISSING_BINDING', '曲目缺少在线标识。');
    const { platform } = track.key;
    const { activeSourceIds } = this.epoch.snapshot();
    const plugins = new Map(this.options.plugins.playbackSources().map((dto) => [dto.id, dto]));
    if (!activeSourceIds.length) {
      if (!plugins.size) {
        if (!this.options.plugins.lxImporter()) {
          throw new HostError('SOURCE_REQUIRED', INSTALL_HINT.message, true, INSTALL_HINT.action, INSTALL_HINT.repoId);
        }
        this.requireLegacyAdapter();
      }
      throw new HostError('SOURCE_REQUIRED', '请先启用一个音乐源。', true, 'chooseSource');
    }
    const candidates = activeSourceIds.flatMap<Candidate>((id) => {
      const plugin = plugins.get(id);
      const row = this.rows.get(id);
      if (plugin?.supportedInV1 && plugin.platforms.includes(platform)) return [{ dto: plugin }];
      if (row?.dto.supportedInV1 && row.dto.platforms.includes(platform) && this.scriptAvailable(id)) return [{ dto: row.dto, row }];
      return [];
    });
    if (!candidates.length) {
      throw new HostError('SOURCE_UNSUPPORTED_PLATFORM', `已启用的音源不支持此曲目的平台（${platform}）。`, true, 'chooseSource');
    }

    const lease = this.epoch.beginResolve();
    const cancel = AbortSignal.any([signal, lease.signal, this.stopping.signal]);
    let binding: Promise<LxBinding> | undefined;
    const getBinding = () => binding ??= this.prepareLxBinding(track, AbortSignal.any([cancel, AbortSignal.timeout(12_000)]));
    let blocked: HostError | undefined;
    let lastFailure: HostError | undefined;
    try {
      for (const candidate of candidates) {
        cancel.throwIfAborted();
        const { dto, row } = candidate;
        const pendingOrigin = (row?.dto ?? dto).pendingOrigins[0];
        if (pendingOrigin) {
          blocked ??= row ? new OriginRequired(dto.id, pendingOrigin)
            : new HostError('PLUGIN_PERMISSION_REQUIRED', '请确认此音乐源插件的权限。', true, 'grantPermission', dto.id);
          continue;
        }
        if (!candidate.row && candidate.dto.pluginState !== 'ready') {
          blocked ??= new HostError('SOURCE_REQUIRED', '请先在插件中心启用此音乐源。', true, 'openPlugins', dto.id);
          continue;
        }
        const attemptSignal = AbortSignal.any([cancel, AbortSignal.timeout(12_000)]);
        try {
          const result = await attempt(candidate, attemptSignal, getBinding);
          attemptSignal.throwIfAborted();
          if (!this.epoch.isCurrent(lease)) throw new DOMException('Cancelled', 'AbortError');
          return result;
        } catch (error) {
          cancel.throwIfAborted();
          lastFailure = sourceFailure(dto, error);
        }
      }
      throw lastFailure ?? blocked ?? new HostError('SOURCE_RESOLVE_FAILED', '找不到可用的音乐源。', true, 'chooseSource');
    } finally {
      this.epoch.finish(lease.requestId);
    }
  }

  private savedLxBinding(track: TrackSummary): Record<string, unknown> | undefined {
    if (track.key.kind !== 'remote') return;
    const { platform, trackId } = track.key;
    const saved = this.options.library.remoteTrack(track.key);
    const synced = readSyncedLxBinding(platform, trackId, saved?.cloudLxBinding);
    const catalog = readSourceBinding(platform, saved?.sourceBinding);
    return synced && catalog ? { ...synced, ...catalog } : synced ?? catalog;
  }

  private async prepareLxBinding(track: TrackSummary, signal: AbortSignal): Promise<Record<string, unknown> | undefined> {
    if (track.key.kind !== 'remote') return;
    const saved = this.savedLxBinding(track);
    const { platform, trackId } = track.key;
    const derived = deriveLxBinding(platform, trackId);
    const binding = derived && saved ? { ...derived, ...saved } : saved ?? derived;
    // These platforms can require a separate identifier beyond the sync key.
    const needsLookup = !binding
      || platform === 'tx' && !(binding.strMediaMid ?? binding.mediaMid)
      || platform === 'mg' && !binding.copyrightId;
    if (!needsLookup) return binding;
    const recovered = await this.options.catalog?.recoverLxBinding(track, signal);
    return recovered ? { ...binding, ...recovered } : this.savedLxBinding(track) ?? binding;
  }

  private async resolveLegacy(row: Source, track: TrackSummary, preferred: Quality, binding: LxBinding, cancel: AbortSignal) {
    const id = row.dto.id;
    let runtime = this.runtimes.get(id);
    if (!runtime?.runner.alive) {
      let starting = this.starting.get(id);
      if (!starting) {
        const controller = new AbortController();
        const startSignal = AbortSignal.any([controller.signal, this.stopping.signal, AbortSignal.timeout(5500)]);
        const work = this.launch(row, startSignal).then((runtime) => {
          if (startSignal.aborted || !this.epoch.has(id)) {
            this.closeRuntime(runtime);
            throw new DOMException('Cancelled', 'AbortError');
          }
          this.runtimes.set(id, runtime);
          void this.serial(async () => {
            if (this.runtimes.get(id) !== runtime) return;
            await this.save(row, this.ready(row, runtime.capabilities));
            this.changed();
          }).catch(() => {});
          return runtime;
        }).finally(() => {
          if (this.starting.get(id)?.controller === controller) this.starting.delete(id);
        });
        starting = { controller, work };
        this.starting.set(id, starting);
      }
      runtime = await starting.work;
    }
    cancel.throwIfAborted();
    return this.resolveOn(row, runtime, track, preferred, binding, cancel);
  }

  interruptPlayback(): void {
    this.epoch.cancelPending();
    for (const id of this.epoch.snapshot().activeSourceIds) this.closeSourceRunners(id);
    this.cache.clear();
  }

  async close(): Promise<void> {
    this.stopping.abort();
    this.interruptPlayback();
    for (const runner of this.runners.keys()) runner.close();
    this.runners.clear();
    await this.tail;
  }

  private async resolveOn(row: Source, runtime: Runtime, track: TrackSummary, preferred: Quality, binding: LxBinding, signal: AbortSignal) {
    if (track.key.kind !== 'remote') throw new HostError('SOURCE_MISSING_BINDING', '曲目缺少在线标识。');
    const { platform, trackId } = track.key;
    const available = runtime.capabilities.get(platform);
    if (!available?.length) throw new HostError('SOURCE_UNSUPPORTED_PLATFORM', '当前音源未声明这首歌的平台。', true, 'chooseSource', row.dto.id);
    const choices = legacyQualityChoices(row.dto.id, available, track, preferred);
    const musicInfo = buildMusicInfo(platform, trackId, track.title, track.artistText, track.album, binding);
    let lastFailure: HostError | undefined;
    for (const quality of choices) {
      try {
        const result = await runtime.runner.invoke('lx.musicUrl', { source: platform, action: 'musicUrl', info: { type: quality, musicInfo } }, 7000, signal);
        this.requireAvailable(row);
        if (row.dto.pendingOrigins.length) throw new OriginRequired(row.dto.id, row.dto.pendingOrigins[0]);
        const descriptor = typeof result === 'string' ? { url: result } : record(result);
        if (typeof descriptor.url !== 'string' || !descriptor.url.trim()) {
          throw new HostError('SOURCE_RESOLVE_FAILED', 'LX 音源返回了空播放地址。', true, 'chooseSource', row.dto.id);
        }
        const url = lxMediaUrl(text(descriptor.url, 4096));
        const expiresAt = Number.isSafeInteger(descriptor.expiresAt) && Number(descriptor.expiresAt) > 0
          ? Number(descriptor.expiresAt) : undefined;
        if (expiresAt !== undefined && expiresAt <= Date.now()) {
          throw new HostError('MEDIA_EXPIRED', '在线音频地址已过期。', true, 'chooseSource', row.dto.id);
        }
        const headers = requestHeaders(descriptor.headers);
        const lifetime = this.legacyScope.signal;
        const media: RemoteMedia = {
          kind: 'remote', sourceId: row.dto.id, expiresAt,
          open: ({ method, range, signal }) => this.options.network.request({
            url: url.href, method, signal: AbortSignal.any([signal, lifetime, this.stopping.signal]),
            headers: { ...headers, ...(range ? { range } : {}) },
            endpoint: 'media',
            // Each CDN hop is validated by NetworkBroker. Its response never goes back to the script.
            authorize: () => this.requireAvailable(row),
          }),
        };
        return { media, quality };
      } catch (error) {
        signal.throwIfAborted();
        if (error instanceof HostError && error.code === 'PLUGIN_PERMISSION_REQUIRED') throw error;
        lastFailure = sourceFailure(row.dto, error);
        if (!runtime.runner.alive) break;
      }
    }
    throw lastFailure ?? new HostError('SOURCE_RESOLVE_FAILED', 'LX 音源无法为此曲目提供有效的播放地址。', true, 'chooseSource', row.dto.id);
  }

  private async launch(row: Source, signal: AbortSignal): Promise<Runtime> {
    signal.throwIfAborted();
    const bytes = await readBoundedFile(this.scriptPath(row.dto.scriptDigest), MAX_SCRIPT);
    signal.throwIfAborted();
    if (sha256(bytes) !== row.dto.scriptDigest) throw new HostError('SOURCE_RESOLVE_FAILED', '已保存的音源文件发生变化，请重新导入。');
    const artifact = inspectLx(bytes, row.fileName);
    if (artifact.kind !== 'lx') throw new HostError('SOURCE_RESOLVE_FAILED', '无法识别 LX 音源文件。');
    for (const runner of this.runners.keys()) if (!runner.alive) this.runners.delete(runner);
    if (this.runners.size >= SOURCE_LIMIT + 1) throw new HostError('SOURCE_RESOLVE_FAILED', '音乐源运行进程已满。', true);
    let networkCount = 0;
    const runner = new GuestRunner(this.options.transport, async (method, payload, call) => {
      const args = record(payload);
      if (method === 'timer.wait') { await timer(args.delay, call.signal); return null; }
      if (method === 'lx.updateAlert') { this.recordUpdateAlert(row, args); return null; }
      if (method !== 'lx.request' || networkCount >= 2) throw new HostError('SOURCE_RESOLVE_FAILED', '不支持的 LX 宿主调用。');
      const input = record(args.input);
      networkCount++;
      try {
        return await guestHttp(this.options.network, { ...input, url: args.url },
          (origin) => this.requireApiOrigin(row, origin), call.signal, 'lx');
      } catch (error) {
        if (error instanceof OriginRequired) await this.addPending(row, error.origin);
        throw error;
      } finally { networkCount--; }
    });
    this.runners.set(runner, row.dto.id);
    try {
      const dto = row.dto;
      const result = await runner.start('lx', artifact.script, { name: dto.name, version: dto.version, author: dto.author, description: dto.description }, signal);
      return { runner, capabilities: readHandshake(result) };
    } catch (error) {
      this.closeRuntime({ runner, capabilities: new Map() });
      throw error;
    }
  }

  private requireAvailable(row: Source): void {
    this.stopping.signal.throwIfAborted();
    if (!this.scriptAvailable(row.dto.id) || this.rows.get(row.dto.id) !== row) throw new DOMException('Cancelled', 'AbortError');
  }

  private requireApiOrigin(row: Source, origin: string): void {
    this.requireAvailable(row);
    if (!row.dto.approvedOrigins.includes(origin)) throw new OriginRequired(row.dto.id, origin);
  }

  private recordUpdateAlert(row: Source, args: Record<string, unknown>): void {
    if (this.rows.get(row.dto.id) !== row) return;
    const rawLog = typeof args.log === 'string' ? args.log.trim().slice(0, 4000) : '';
    const rawUrl = typeof args.updateUrl === 'string' ? args.updateUrl.trim().slice(0, 2048) : '';
    let updateUrl: string | undefined;
    if (rawUrl) {
      try { updateUrl = httpsUrl(rawUrl).href; } catch {}
    }
    if (!rawLog && !updateUrl) return;
    const prev = this.updateAlerts.get(row.dto.id);
    if (prev && prev.log === rawLog && prev.updateUrl === updateUrl) return;
    this.updateAlerts.set(row.dto.id, {
      log: rawLog,
      ...(updateUrl ? { updateUrl } : {}),
      receivedAt: new Date().toISOString(),
    });
    this.changed();
  }

  private addPending(row: Source, origin: string): Promise<void> {
    return this.serial(async () => {
      if (this.rows.get(row.dto.id) !== row || row.dto.approvedOrigins.includes(origin) || row.dto.pendingOrigins.includes(origin)) return;
      if (row.dto.pendingOrigins.length + row.dto.approvedOrigins.length >= 32) return;
      await this.save(row, { ...row.dto, handshakeStatus: 'needsPermission', pendingOrigins: [...row.dto.pendingOrigins, origin].sort() });
      this.changed();
    });
  }

  private import(bytes: Buffer, fileName: string, origin: { type: 'file' | 'url'; url?: string; subscriptionUrl?: string; name?: string }): Promise<MusicSourceDTO> {
    return this.serial(async () => {
      this.requireLegacyAdapter();
      const draft = inspectLx(bytes, fileName);
      if (draft.kind !== 'lx') throw new HostError('SOURCE_UNSUPPORTED_PLATFORM', '请选择可识别的 LX .js 音源。');
      if (this.options.plugins.lxImporter() && RETIRED_SAMPLE_DIGESTS.has(draft.dto.scriptDigest)) {
        throw new HostError('SOURCE_UNSUPPORTED_PLATFORM', '这是旧版 NoraMusic 联调脚本，请导入你的洛雪音源。');
      }
      const existing = [...this.rows.values()].find(({ dto }) => dto.scriptDigest === draft.dto.scriptDigest);
      if (existing) {
        if (origin.subscriptionUrl && !existing.subscriptionUrl && existing.dto.sourceUrl === origin.url) {
          const next = { ...existing, subscriptionUrl: origin.subscriptionUrl };
          await this.save(next, next.dto);
          existing.subscriptionUrl = next.subscriptionUrl;
          this.changed();
        }
        return { ...existing.dto, active: this.epoch.has(existing.dto.id) };
      }
      if (this.rows.size >= SOURCE_LIMIT) throw new HostError('UNKNOWN', '已保存的音乐源达到上限。');
      const id = randomUUID();
      const name = origin.name ?? draft.dto.name;
      const dto: MusicSourceDTO = {
        ...draft.dto, name, id, short: name.slice(0, 12), protocol: 'lx', supportedInV1: true,
        originType: origin.type, sourceUrl: origin.url ?? fileName, active: false,
        handshakeStatus: 'untested', approvedOrigins: [],
      };
      await mkdir(this.options.root, { recursive: true });
      const path = this.scriptPath(dto.scriptDigest);
      try { await writeFile(path, bytes, { flag: 'wx', flush: true }); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        if (sha256(await readBoundedFile(path, MAX_SCRIPT)) !== dto.scriptDigest) throw new HostError('SOURCE_RESOLVE_FAILED', '本机缓存的音源文件已损坏。');
      }
      const row = { dto, fileName, subscriptionUrl: origin.subscriptionUrl };
      await this.save(row, dto);
      this.rows.set(id, row);
      this.changed();
      return dto;
    });
  }

  private ready(row: Source, capabilities: Map<string, Quality[]>): MusicSourceDTO {
    return { ...row.dto, platforms: [...capabilities.keys()],
      qualities: QUALITIES.filter((quality) => [...capabilities.values()].some((items) => items.includes(quality))),
      handshakeStatus: row.dto.pendingOrigins.length ? 'needsPermission' : 'ready' };
  }

  private async recordFailure(row: Source): Promise<void> {
    await this.serial(async () => {
      if (this.rows.get(row.dto.id) !== row) return;
      await this.save(row, { ...row.dto, handshakeStatus: row.dto.pendingOrigins.length ? 'needsPermission' : 'failed' });
      this.changed();
    });
  }

  private async testPlugin(source: HostMusicSourceDTO): Promise<HostMusicSourceDTO> {
    if (this.testing) throw new HostError('UNKNOWN', '正在测试另一个音乐源。', true);
    this.testing = true;
    const started = performance.now();
    const signal = AbortSignal.any([this.stopping.signal, AbortSignal.timeout(12_000)]);
    let status: NonNullable<HostMusicSourceDTO['lastTest']>['status'] = 'handshake_ok';
    let message = '音源握手可用。';
    try {
      const sample = this.options.library.findRemoteTrack(source.platforms, source.protocol === 'lx');
      const binding = sample && this.savedLxBinding(sample);
      const quality = await this.options.plugins.testPlaybackSource(source.id, sample, binding, signal);
      if (quality) {
        status = 'sample_ok';
        message = `样本解址与媒体读取成功（${quality}）。`;
      } else message = '音源握手可用，搜索相应平台的曲目后可测试样本。';
    } catch (error) {
      if (error instanceof HostError && error.code === 'SOURCE_REQUIRED') throw error;
      if (error instanceof Error && error.name === 'AbortError') throw error;
      status = 'failed';
      message = error instanceof HostError ? error.message : '音源样本暂不可用。';
    } finally { this.testing = false; }
    const current = this.plugin(source.id);
    if (!current || current.scriptDigest !== source.scriptDigest || current.pluginState !== 'ready') throw new DOMException('Cancelled', 'AbortError');
    this.pluginTests.set(source.id, { status, message, testedAt: new Date().toISOString(), latencyMs: Math.round(performance.now() - started) });
    return this.changed().sources.find(({ id }) => id === source.id)!;
  }

  private plugin(id: string): HostMusicSourceDTO | undefined {
    return this.options.plugins.playbackSources().find((source) => source.id === id);
  }
  private lxImporter(plugins?: HostMusicSourceDTO[]): HostSourcesSnapshot['lxImporter'] {
    const importer = this.options.plugins.lxImporter();
    if (importer) return importer;
    const lx = (plugins ?? this.options.plugins.playbackSources())
      .filter(({ protocol, pluginState }) => protocol === 'lx' && pluginState === 'ready');
    const legacy = lx.find(({ id }) => id === LUOXUE_SOURCE_ID) ?? lx[0];
    if (legacy) return { pluginId: legacy.id, state: 'ready', importOnly: false };
  }
  private legacyAvailable(): boolean { return this.lxImporter()?.state === 'ready'; }
  private scriptAvailable(id: string): boolean {
    const row = this.rows.get(id);
    return Boolean(row && this.legacyAvailable()
      && (!this.options.plugins.lxImporter() || !RETIRED_SAMPLE_DIGESTS.has(row.dto.scriptDigest)));
  }
  private reconcileImporter(invalidated?: { id: string; replacementReady: boolean }): void {
    const available = this.legacyAvailable();
    const lostImporter = this.lxWasAvailable && !available;
    this.lxWasAvailable = available;
    if (lostImporter) {
      this.legacyScope.abort();
      this.legacyScope = new AbortController();
    }
    const revoked = lostImporter ? [...this.rows.keys()] : [];
    if (invalidated) revoked.push(invalidated.id);
    const outOfScope = (id: string) => this.rows.has(id) && !this.scriptAvailable(id);
    for (const id of this.activations.keys()) {
      if (outOfScope(id)) this.abortActivation(id);
    }
    const { activeSourceIds } = this.epoch.snapshot();
    const next = activeSourceIds.filter((id) => !outOfScope(id) && (id !== invalidated?.id || invalidated.replacementReady));
    const replaced = invalidated?.replacementReady && this.epoch.has(invalidated.id);
    this.applyOrder(next, revoked, replaced);
    if (next.length !== activeSourceIds.length) {
      void this.serial(() => this.options.storage.write([this.activeEntry(this.epoch.snapshot().activeSourceIds)])).catch(() => {});
    }
  }

  private async updateOrder(
    update: (current: string[]) => string[],
    { entries = [], signal = this.stopping.signal, revoked = [], onCommit }: {
      entries?: StorageEntry[]; signal?: AbortSignal; revoked?: string[]; onCommit?(): void;
    } = {},
  ): Promise<void> {
    // Plugin invalidations must take effect immediately, even while a selection write is pending.
    let staged = false;
    try {
      while (true) {
        signal.throwIfAborted();
        const before = this.epoch.snapshot();
        const next = update(before.activeSourceIds);
        const changed = next.length !== before.activeSourceIds.length || next.some((id, i) => id !== before.activeSourceIds[i]);
        if (changed || staged || entries.length) {
          const write = changed || staged ? [...entries, this.activeEntry(next)] : entries;
          await this.options.storage.write(write);
          staged ||= changed;
        }
        signal.throwIfAborted();
        if (before.epoch !== this.epoch.snapshot().epoch) continue;
        onCommit?.();
        this.applyOrder(next, revoked);
        return;
      }
    } catch (error) {
      if (staged) await this.options.storage.write([this.activeEntry(this.epoch.snapshot().activeSourceIds)]);
      throw error;
    }
  }

  private applyOrder(ids: string[], revoked: string[], replaced = false): void {
    const before = this.epoch.snapshot();
    const after = this.epoch.setActiveSourceIds(ids);
    const changed = before.epoch !== after.epoch;
    if (replaced && !changed) this.epoch.invalidate();
    const revokedSourceIds = [...new Set([...before.activeSourceIds.filter((id) => !this.epoch.has(id)), ...revoked])];
    for (const id of revokedSourceIds) this.dropSource(id);
    if (changed || replaced || revokedSourceIds.length) {
      this.options.activeChanged({ selectionChanged: changed || replaced, revokedSourceIds, unavailable: ids.length === 0 });
    }
  }

  private requireLegacyAdapter(): void {
    if (this.legacyAvailable()) return;
    if (this.options.plugins.lxImporter()) {
      throw new HostError('SOURCE_REQUIRED', '请在音乐源设置中启用洛雪音源插件。', true, 'chooseSource');
    }
    throw new HostError('SOURCE_REQUIRED', '请先在插件中心安装并启用洛雪音源，再导入 LX 脚本。', true, 'openPlugins', LUOXUE_SOURCE_ID);
  }
  private activeEntry(ids: string[]): StorageEntry {
    return { namespace: 'lxActive', id: 'active', value: { ids } };
  }
  private abortActivation(id: string): void {
    const pending = this.activations.get(id);
    this.activations.delete(id);
    pending?.controller.abort();
  }
  private sourceScope(id: string): AbortSignal {
    let scope = this.sourceScopes.get(id);
    if (!scope) {
      scope = new AbortController();
      this.sourceScopes.set(id, scope);
    }
    return scope.signal;
  }
  private dropSource(id: string): void {
    this.abortActivation(id);
    this.sourceScopes.get(id)?.abort();
    this.sourceScopes.delete(id);
    this.closeSourceRunners(id);
    for (const [key, { media }] of this.cache) {
      if (media.sourceId === id) this.cache.delete(key);
    }
  }
  private closeSourceRunners(id: string): void {
    this.starting.get(id)?.controller.abort();
    this.starting.delete(id);
    this.runtimes.delete(id);
    for (const [runner, sourceId] of this.runners) {
      if (sourceId !== id) continue;
      runner.close();
      this.runners.delete(runner);
    }
  }
  private closeRuntime(runtime?: Runtime): void {
    if (!runtime) return;
    runtime.runner.close();
    this.runners.delete(runtime.runner);
  }
  private require(id: string): Source {
    const row = this.rows.get(id);
    if (!row || (this.options.plugins.lxImporter() && RETIRED_SAMPLE_DIGESTS.has(row.dto.scriptDigest))) {
      throw new HostError('SOURCE_REQUIRED', '找不到此音乐源。');
    }
    return row;
  }
  private scriptPath(digest: string): string {
    if (!/^[0-9a-f]{64}$/.test(digest)) throw new HostError('SOURCE_RESOLVE_FAILED', '音源文件摘要无效。');
    return join(this.options.root, `${digest}.js`);
  }
  private entry(row: Source, dto: MusicSourceDTO) {
    return { namespace: 'lxSource', id: dto.id, value: { ...row, dto, pendingApiOriginsOnly: true } };
  }
  private async save(row: Source, dto: MusicSourceDTO): Promise<void> {
    await this.options.storage.write([this.entry(row, dto)]);
    row.dto = dto;
  }
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const work = this.tail.then(() => { this.stopping.signal.throwIfAborted(); return fn(); });
    this.tail = work.catch(() => {});
    return work;
  }
  private changed(): HostSourcesSnapshot {
    const snapshot = this.list();
    this.options.changed(snapshot);
    return snapshot;
  }
}

class OriginRequired extends HostError {
  constructor(id: string, readonly origin: string) {
    super('PLUGIN_PERMISSION_REQUIRED', '音源脚本需要访问待授权的接口域名。', true, 'grantPermission', id);
  }
}

function legacyQualityChoices(id: string, available: readonly Quality[], track: TrackSummary, preferred: Quality): Quality[] {
  const choices = QUALITIES.slice(QUALITIES.indexOf(preferred)).filter((quality) => available.includes(quality)
    && (!track.qualities?.length || track.qualities.includes(quality)));
  if (!choices.length) {
    throw new HostError('SOURCE_RESOLVE_FAILED', '当前音质设置与该曲目可用音质不匹配。', true, 'chooseSource', id);
  }
  return choices;
}

async function probeMedia(media: RemoteMedia, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  if (media.expiresAt !== undefined && media.expiresAt <= Date.now()) {
    throw new HostError('MEDIA_EXPIRED', '在线音频地址已过期。', true);
  }
  const response = await media.open({ method: 'GET', range: 'bytes=0-0', signal });
  const reader = response.body?.getReader();
  try {
    signal.throwIfAborted();
    if (response.status === 401 || response.status === 403) {
      throw new HostError('MEDIA_EXPIRED', '在线音频地址已失效。', true, 'chooseSource');
    }
    if (![200, 206].includes(response.status)) {
      throw new HostError('SOURCE_RESOLVE_FAILED', `媒体校验失败（HTTP ${response.status}）。`, true, 'chooseSource');
    }
    const type = response.headers.get('content-type')?.toLowerCase() ?? '';
    const invalidType = /^(?:text\/|image\/|application\/(?:[\w.+-]+\+)?(?:json|xml)\b)/.test(type);
    if (invalidType || response.headers.get('content-length') === '0' || !(await reader?.read())?.value?.byteLength) {
      throw new HostError('SOURCE_RESOLVE_FAILED', '媒体校验失败，音源未返回有效的音频数据。', true, 'chooseSource');
    }
  } finally {
    await reader?.cancel().catch(() => {});
  }
}

function sourceFailure(source: MusicSourceDTO, error: unknown): HostError {
  if (error instanceof HostError && error.code !== 'UNKNOWN' && error.code !== 'CANCELLED') {
    if (error.targetId) return error;
    return new HostError(error.code, error.message, error.retryable, error.action, source.id);
  }
  const reason = error instanceof HostError ? error.message
    : error instanceof Error && error.name === 'TimeoutError' ? '请求超时。' : '无法完成在线解址或读取媒体。';
  return new HostError('SOURCE_RESOLVE_FAILED', `${source.name}：${reason}`, true, 'chooseSource', source.id);
}
