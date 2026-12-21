import {
  trackKeyToId,
  type BootstrapSnapshot,
  type CatalogScope,
  type CatalogSearchState,
  type DesktopClient,
  type DesktopError,
  type DesktopSettings,
  type DiscoverSnapshot,
  type HomeNodeDTO,
  type HomePageDTO,
  type LibrarySnapshot,
  type LyricTimeline,
  type MusicSourceDTO,
  type PlayHistoryEntry,
  type PlayMode,
  type PlayerSnapshot,
  type PlaylistDetail,
  type PlaylistBatchResult,
  type PlaylistSummary,
  type PluginDTO,
  type PluginImportPreflight,
  type PluginsSnapshot,
  type ProviderSearchStatus,
  type Quality,
  type QueueItem,
  type QueueSnapshot,
  type Result,
  type SourcesSnapshot,
  type TopicListener,
  type TopicName,
  type TopicPayloadMap,
  type TrackKey,
  type TrackSummary,
  type WindowRole,
  type WindowStateSnapshot,
} from '../../shared';
import { updatePlaylistTracks } from '../../shared/playlistArtwork';
import { EMPTY_TOGETHER_STATE } from '../../shared/together';
import { BACKGROUND_PRESETS, DEFAULT_BACKGROUND, DEFAULT_LYRIC_BEHAVIOR } from '../../shared/settings';
import {
  buildSeedBundle,
  createDefaultSettings,
  DEFAULT_CAPABILITIES,
  DEFAULT_GLOBAL_SHORTCUTS,
  type SeedBundle,
} from '../data/seed';

const STORAGE_KEY = 'noramusic.desktop.v1.state';
const previewPlaylistPlaceholder = { kind: 'asset', url: '/assets/brand/logo.svg' } as const;

interface PersistedState {
  settings?: Partial<DesktopSettings>;
  favoriteTrackIds?: string[];
  customPlaylists?: PlaylistSummary[];
  currentTrackId?: string | null;
  positionMs?: number;
  mode?: PlayMode;
  volume?: number;
  muted?: boolean;
  sources?: MusicSourceDTO[];
  activeSourceIds?: string[];
  activeSourceId?: string | null;
}

function ok<T>(data: T): Result<T> {
  return { ok: true, data };
}

function fail<T>(error: DesktopError): Result<T> {
  return { ok: false, error };
}

function unavailable<T>(feature: string): Result<T> {
  return fail({ code: 'UNKNOWN', message: `${feature}需在桌面应用中操作。`, retryable: false });
}

function uid(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function qualityRank(q: Quality): number {
  if (q === 'flac24bit') return 4;
  if (q === 'flac') return 3;
  if (q === '320k') return 2;
  return 1;
}

function pickNegotiatedQuality(
  preferred: Quality,
  trackQualities: Quality[] | undefined,
  sourceQualities: Quality[]
): Quality | null {
  const prefRank = qualityRank(preferred);
  const candidates = (trackQualities && trackQualities.length > 0
    ? trackQualities.filter((q) => sourceQualities.includes(q))
    : sourceQualities
  ).sort((a, b) => qualityRank(b) - qualityRank(a));

  if (candidates.length === 0) return null;
  const underOrEqual = candidates.find((q) => qualityRank(q) <= prefRank);
  return underOrEqual || candidates[candidates.length - 1];
}

export interface MemoryClientOptions {
  role?: WindowRole;
  persist?: boolean;
  /** Optional plugin IDs that simulate a timeout/error during search for testing partial errors */
  failingSearchPluginIds?: string[];
  /** Optional simulated delay in ms for search/resolve (0 for fast deterministic tests) */
  simulatedDelayMs?: number;
}

export class MemoryDesktopClient implements DesktopClient {
  readonly isElectron = false;

  private seed: SeedBundle;
  private tracksMap = new Map<string, TrackSummary>();
  private favoriteIds = new Set<string>();
  private playlists: PlaylistSummary[] = [];
  private pluginsList: PluginDTO[] = [];
  private repos = [] as PluginsSnapshot['repos'];
  private sourcesList: MusicSourceDTO[] = [];
  private activeSourceIds = ['s_lx_main'];
  private sourceEpoch = 1;
  private localRoots = [] as LibrarySnapshot['local']['roots'];
  private scanJob: LibrarySnapshot['local']['scanJob'] = null;
  private scanTimer: ReturnType<typeof setInterval> | null = null;

  private settingsState: DesktopSettings;
  private windowState: WindowStateSnapshot;

  private playerSnapshot: PlayerSnapshot;
  private playingSourceId?: string;
  private positionSeq = 0;
  private queueRevision = 1;
  private currentQueueItem: QueueItem | null = null;
  private upcomingQueue: QueueItem[] = [];
  private backStack: TrackSummary[] = [];
  private playHistory: PlayHistoryEntry[] = [];
  private recordedPlayIds = new Set<string>();
  private commandDedup = new Set<string>();

  private activeSearchRequestId: string | null = null;
  private activeSearchState: CatalogSearchState | null = null;
  private pendingImports = new Map<string, PluginImportPreflight>();
  private failingSearchPluginIds: Set<string>;
  private simulatedDelayMs: number;
  private persistEnabled: boolean;

  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private listeners = new Map<TopicName, Set<TopicListener<TopicName>>>();

  constructor(options: MemoryClientOptions = {}) {
    this.persistEnabled = options.persist ?? true;
    this.failingSearchPluginIds = new Set(options.failingSearchPluginIds ?? []);
    this.simulatedDelayMs = options.simulatedDelayMs ?? 0;
    this.seed = buildSeedBundle();
    this.seed.tracks.forEach((t) => this.tracksMap.set(t.id, { ...t }));
    this.seed.favoriteTrackIds.forEach((id) => this.favoriteIds.add(id));
    this.playlists = this.seed.playlists.map((p) => ({ ...p, trackIds: [...p.trackIds] }));
    this.pluginsList = this.seed.plugins.map((p) => ({
      ...p,
      permissions: p.permissions.map((perm) => ({ ...perm, origins: [...perm.origins] })),
    }));
    this.repos = this.seed.repos.map((r) => ({ ...r }));
    this.sourcesList = this.seed.sources.map((s) => ({
      ...s,
      pendingOrigins: [...s.pendingOrigins],
      approvedOrigins: [...s.approvedOrigins],
      platforms: [...s.platforms],
      qualities: [...s.qualities],
    }));
    this.localRoots = this.seed.localRoots.map((r) => ({ ...r }));
    this.settingsState = createDefaultSettings();

    this.windowState = {
      role: options.role ?? 'main',
      miniMode: false,
      desktopLyricVisible: false,
      desktopLyricLocked: false,
      isElectron: false,
    };

    const persisted = this.loadPersisted();
    if (persisted?.settings) {
      this.settingsState = { ...this.settingsState, ...persisted.settings };
    }
    if (persisted?.favoriteTrackIds) {
      this.favoriteIds = new Set(persisted.favoriteTrackIds);
      this.syncFavoritePlaylist();
    }
    if (persisted?.customPlaylists?.length) {
      const seedCustomById = new Map(this.playlists.filter((p) => p.custom && !p.systemFavorites).map((p) => [p.id, p]));
      const orderedCustom: PlaylistSummary[] = [];
      const seen = new Set<string>();
      for (const cp of persisted.customPlaylists) {
        if (seen.has(cp.id)) continue;
        seen.add(cp.id);
        orderedCustom.push(cp);
      }
      for (const [id, seedPl] of seedCustomById) {
        if (!seen.has(id)) orderedCustom.push(seedPl);
      }
      const nonCustom = this.playlists.filter((p) => !p.custom || p.systemFavorites);
      const favIdx = nonCustom.findIndex((p) => p.systemFavorites);
      this.playlists = favIdx >= 0
        ? [...nonCustom.slice(0, favIdx + 1), ...orderedCustom, ...nonCustom.slice(favIdx + 1)]
        : [...orderedCustom, ...nonCustom];
    }
    if (Array.isArray(persisted?.sources)) this.sourcesList = persisted.sources;
    if (Array.isArray(persisted?.activeSourceIds)) {
      this.activeSourceIds = persisted.activeSourceIds;
    } else if (persisted && 'activeSourceId' in persisted) {
      this.activeSourceIds = persisted.activeSourceId ? [persisted.activeSourceId] : [];
    }
    this.activeSourceIds = [...new Set(this.activeSourceIds)].filter((id) =>
      this.sourcesList.some((source) => source.id === id && source.supportedInV1));
    for (const source of this.sourcesList) source.active = this.activeSourceIds.includes(source.id);

    // Pick initial track (restored paused per spec: 启动恢复当前曲目和最近位置，状态为暂停)
    const defaultTrack =
      (persisted?.currentTrackId ? this.tracksMap.get(persisted.currentTrackId) : undefined) ||
      this.seed.tracks.find((t) => /七里香/.test(t.title) && t.key.kind === 'remote') ||
      this.seed.tracks[0];

    this.currentQueueItem = defaultTrack
      ? { queueItemId: uid('qi'), track: defaultTrack }
      : null;

    const restTracks = this.seed.tracks
      .filter((t) => t.id !== defaultTrack?.id && t.key.kind === 'remote')
      .slice(0, 20);
    this.upcomingQueue = restTracks.map((track) => ({ queueItemId: uid('qi'), track }));

    // Seed initial recent play history
    this.playHistory = this.seed.tracks.slice(0, 12).map((t, idx) => ({
      playId: `hist_seed_${idx}`,
      track: t,
      playedAtMs: Date.now() - (idx + 1) * 600_000,
      playedAtLabel: t.playedAtLabel || `${idx + 1}0 分钟前`,
    }));

    const restoredPos = persisted?.positionMs ?? 0;
    this.playerSnapshot = {
      revision: 1,
      playId: defaultTrack ? uid('play') : null,
      track: defaultTrack || null,
      status: defaultTrack ? 'paused' : 'idle',
      mode: persisted?.mode ?? 'sequential',
      positionMs: defaultTrack?.durationMs ? Math.min(restoredPos, defaultTrack.durationMs) : 0,
      durationMs: defaultTrack?.durationMs ?? null,
      seekable: defaultTrack?.seekableHint !== false,
      unseekableReason: defaultTrack?.unseekableReason,
      volume: persisted?.volume ?? 76,
      muted: persisted?.muted ?? false,
      quality: defaultTrack?.qualities?.[0] ?? 'flac24bit',
      queueRevision: this.queueRevision,
      error: null,
    };
  }

  /** Helper for tests to simulate partial provider failures in search */
  setFailingSearchPlugins(pluginIds: string[]): void {
    this.failingSearchPluginIds = new Set(pluginIds);
  }

  /** Clean up background timers (useful in tests) */
  dispose(): void {
    this.stopPlaybackTimer();
    if (this.scanTimer) {
      clearInterval(this.scanTimer);
      this.scanTimer = null;
    }
  }

  private loadPersisted(): PersistedState | null {
    if (!this.persistEnabled || typeof window === 'undefined' || !window.localStorage) return null;
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      return JSON.parse(raw) as PersistedState;
    } catch {
      return null;
    }
  }

  private savePersisted(): void {
    if (!this.persistEnabled || typeof window === 'undefined' || !window.localStorage) return;
    try {
      const payload: PersistedState = {
        settings: this.settingsState,
        favoriteTrackIds: Array.from(this.favoriteIds),
        customPlaylists: this.playlists.filter((p) => p.custom),
        currentTrackId: this.playerSnapshot.track?.id ?? null,
        positionMs: this.playerSnapshot.positionMs,
        mode: this.playerSnapshot.mode,
        volume: this.playerSnapshot.volume,
        muted: this.playerSnapshot.muted,
        sources: this.sourcesList,
        activeSourceIds: this.activeSourceIds,
      };
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // ignore quota errors
    }
  }

  private emit<K extends TopicName>(topic: K, payload: TopicPayloadMap[K]): void {
    const set = this.listeners.get(topic);
    if (!set) return;
    set.forEach((fn) => {
      try {
        (fn as TopicListener<K>)(payload);
      } catch {
        // isolate listener error
      }
    });
  }

  subscribe<K extends TopicName>(topic: K, listener: TopicListener<K>): () => void {
    let set = this.listeners.get(topic);
    if (!set) {
      set = new Set();
      this.listeners.set(topic, set);
    }
    set.add(listener as TopicListener<TopicName>);
    return () => {
      set?.delete(listener as TopicListener<TopicName>);
    };
  }

  private buildQueueSnapshot(): QueueSnapshot {
    return {
      revision: this.queueRevision,
      current: this.currentQueueItem ? { ...this.currentQueueItem } : null,
      upcoming: this.upcomingQueue.map((item) => ({ ...item })),
      historyCount: this.backStack.length,
    };
  }

  private buildLibrarySnapshot(): LibrarySnapshot {
    const localTracks = Array.from(this.tracksMap.values()).filter((t) => t.key.kind === 'local');
    return {
      favoriteTrackIds: Array.from(this.favoriteIds),
      playlists: this.playlists.map((p) => ({ ...p, trackIds: [...p.trackIds] })),
      recentHistory: this.playHistory.slice(0, 30),
      local: {
        roots: this.localRoots.map((r) => ({ ...r })),
        tracks: localTracks,
        scanJob: this.scanJob ? { ...this.scanJob } : null,
      },
    };
  }

  private buildPluginsSnapshot(): PluginsSnapshot {
    return {
      plugins: this.pluginsList.map((p) => ({
        ...p,
        homeProviders: p.discoverSections?.includes('recommend') ? ['demo'] : [],
        permissions: p.permissions.map((g) => ({ ...g, origins: [...g.origins] })),
      })),
      repos: this.repos.map((r) => ({
        ...r,
        pluginCount: this.pluginsList.filter((p) => p.repoId === r.id).length,
      })),
    };
  }

  private buildSourcesSnapshot(): SourcesSnapshot {
    return {
      sources: this.sourcesList.map((s) => ({
        ...s,
        pendingOrigins: [...s.pendingOrigins],
        approvedOrigins: [...s.approvedOrigins],
        platforms: [...s.platforms],
        qualities: [...s.qualities],
      })),
      activeSourceIds: [...this.activeSourceIds],
      activeSourceId: this.activeSourceIds[0] ?? null,
      sourceEpoch: this.sourceEpoch,
      lxImporter: { pluginId: 's_lx_main', state: 'ready', importOnly: false },
      protocolMatrix: {
        lxV2: 'supported',
        ceruV3: 'planned',
      },
    };
  }

  private buildLyricTimeline(playId: string | null, track: TrackSummary | null): LyricTimeline {
    if (!track) {
      return { playId, trackId: null, source: 'none', offsetMs: this.settingsState.lyricOffsetMs, lines: [] };
    }
    const lines = this.seed.lyricsByTrackId.get(track.id) ?? [];
    const source =
      lines.length === 0
        ? 'none'
        : track.key.kind === 'local'
          ? 'lrc'
          : 'provider';
    return {
      playId,
      trackId: track.id,
      source,
      offsetMs: this.settingsState.lyricOffsetMs,
      lines: lines.map((l) => ({ ...l })),
    };
  }

  private syncFavoritePlaylist(): void {
    const favPl = this.playlists.find((p) => p.systemFavorites);
    if (favPl) {
      favPl.trackIds = Array.from(this.favoriteIds);
      favPl.trackCount = favPl.trackIds.length;
      favPl.subtitle = `${favPl.trackCount} 首歌曲`;
    }
  }

  private commitPlayer(partial: Partial<PlayerSnapshot>): PlayerSnapshot {
    this.playerSnapshot = {
      ...this.playerSnapshot,
      ...partial,
      revision: this.playerSnapshot.revision + 1,
      queueRevision: this.queueRevision,
    };
    this.emit('player.changed', { ...this.playerSnapshot });
    this.savePersisted();
    return { ...this.playerSnapshot };
  }

  private startPlaybackTimer(): void {
    this.stopPlaybackTimer();
    this.tickTimer = setInterval(() => {
      if (this.playerSnapshot.status !== 'playing') return;
      const nextPos = this.playerSnapshot.positionMs + 250;
      const dur = this.playerSnapshot.durationMs;
      if (dur !== null && nextPos >= dur) {
        this.handleNaturalTrackEnd();
        return;
      }
      this.playerSnapshot = {
        ...this.playerSnapshot,
        positionMs: nextPos,
      };
      this.positionSeq += 1;
      this.emit('player.position', {
        playId: this.playerSnapshot.playId,
        positionSeq: this.positionSeq,
        positionMs: nextPos,
        durationMs: this.playerSnapshot.durationMs,
        seekable: this.playerSnapshot.seekable,
      });
    }, 250);
  }

  private stopPlaybackTimer(): void {
    if (this.tickTimer) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
  }

  private recordPlayHistory(playId: string, track: TrackSummary): void {
    if (this.recordedPlayIds.has(playId)) return;
    this.recordedPlayIds.add(playId);
    this.playHistory = [
      { playId, track, playedAtMs: Date.now(), playedAtLabel: '刚刚' },
      ...this.playHistory.filter((h) => h.track.id !== track.id),
    ].slice(0, 50);
    this.emit('library.changed', this.buildLibrarySnapshot());
  }

  private handleNaturalTrackEnd(): void {
    this.stopPlaybackTimer();
    const current = this.playerSnapshot.track;
    if (!current) return;

    if (this.playerSnapshot.mode === 'repeatOne') {
      void this.playTrackInternal(current, { keepQueue: true, fromHistory: false });
      return;
    }

    if (this.upcomingQueue.length > 0) {
      void this.player.next();
      return;
    }

    this.commitPlayer({
      status: 'ended',
      positionMs: this.playerSnapshot.durationMs ?? this.playerSnapshot.positionMs,
    });
  }

  private async playTrackInternal(
    track: TrackSummary,
    opts: { keepQueue?: boolean; fromHistory?: boolean } = {}
  ): Promise<Result<PlayerSnapshot>> {
    this.stopPlaybackTimer();
    this.playingSourceId = undefined;
    const prevTrack = this.playerSnapshot.track;
    const playId = uid('play');

    if (prevTrack && prevTrack.id !== track.id) {
      if (opts.fromHistory) {
        this.upcomingQueue.unshift({ queueItemId: uid('qi'), track: prevTrack });
      } else {
        this.backStack.unshift(prevTrack);
        if (this.backStack.length > 30) this.backStack.pop();
      }
    }

    if (!opts.keepQueue) {
      const idx = this.upcomingQueue.findIndex((item) => item.track.id === track.id);
      if (idx >= 0) this.upcomingQueue.splice(idx, 1);
    }

    this.currentQueueItem = { queueItemId: uid('qi'), track };
    this.queueRevision += 1;
    this.emit('queue.changed', this.buildQueueSnapshot());
    this.emit('lyrics.changed', this.buildLyricTimeline(playId, track));

    // Local track check: never depends on online music source!
    if (track.key.kind === 'local') {
      if (track.localFileMissing) {
        const error: DesktopError = {
          code: 'LOCAL_FILE_MISSING',
          message: `本地文件缺失：${track.localDisplayPath || track.title}，请重新定位文件位置`,
          retryable: false,
          action: 'pickLocalFile',
          targetId: track.key.fileId,
        };
        this.commitPlayer({
          playId,
          track,
          status: 'error',
          positionMs: 0,
          durationMs: track.durationMs,
          seekable: false,
          quality: track.qualities?.[0] ?? 'flac',
          error,
        });
        return fail(error);
      }

      const snap = this.commitPlayer({
        playId,
        track,
        status: 'playing',
        positionMs: 0,
        durationMs: track.durationMs,
        seekable: true,
        unseekableReason: undefined,
        quality: track.qualities?.[0] ?? 'flac',
        error: null,
      });
      this.recordPlayHistory(playId, track);
      this.startPlaybackTimer();
      return ok(snap);
    }

    const resolved = this.resolvePreviewTrack(track);
    if (!resolved.ok) {
      this.commitPlayer({
        playId,
        track,
        status: 'error',
        positionMs: 0,
        durationMs: track.durationMs,
        seekable: false,
        quality: null,
        error: resolved.error,
      });
      return resolved;
    }

    this.playingSourceId = resolved.data.sourceId;
    const seekable = track.seekableHint !== false;
    const snap = this.commitPlayer({
      playId,
      track,
      status: 'playing',
      positionMs: 0,
      durationMs: track.durationMs,
      seekable,
      unseekableReason: seekable ? undefined : track.unseekableReason || '当前流媒体不支持 Range 随机定位',
      quality: resolved.data.quality,
      error: null,
    });
    this.recordPlayHistory(playId, track);
    this.startPlaybackTimer();
    return ok(snap);
  }

  private resolvePreviewTrack(track: TrackSummary): Result<{ sourceId: string; quality: Quality }> {
    if (track.key.kind !== 'remote') {
      return fail({ code: 'SOURCE_MISSING_BINDING', message: '曲目缺少在线标识。', retryable: false });
    }
    if (!this.activeSourceIds.length) {
      return fail({ code: 'SOURCE_REQUIRED', message: '请先启用一个音乐源。', retryable: true, action: 'chooseSource' });
    }
    const { platform } = track.key;
    let blocked: DesktopError | undefined;
    let lastFailure: DesktopError | undefined;
    for (const id of this.activeSourceIds) {
      const source = this.sourcesList.find((s) => s.id === id);
      if (!source?.supportedInV1 || !source.platforms.includes(platform)) continue;
      if (source.pendingOrigins.length || source.handshakeStatus === 'needsPermission') {
        blocked ??= {
          code: 'PLUGIN_PERMISSION_REQUIRED', message: `「${source.name}」尚有未确认的网络域。`,
          retryable: true, action: 'grantPermission', targetId: id,
        };
        continue;
      }
      const quality = pickNegotiatedQuality(this.settingsState.prefQuality, track.qualities, source.qualities);
      if (quality && source.handshakeStatus !== 'failed') return ok({ sourceId: id, quality });
      lastFailure = {
        code: 'SOURCE_RESOLVE_FAILED', message: `「${source.name}」无法为此曲目提供可用的音频。`,
        retryable: true, action: 'chooseSource', targetId: id,
      };
    }
    return fail(lastFailure ?? blocked ?? {
      code: 'SOURCE_UNSUPPORTED_PLATFORM', message: `已启用的音源不支持此曲目的平台（${platform}）。`,
      retryable: true, action: 'chooseSource',
    });
  }

  private changeSourceOrder(ids: string[]): SourcesSnapshot {
    if (ids.length === this.activeSourceIds.length && ids.every((id, i) => id === this.activeSourceIds[i])) {
      return this.buildSourcesSnapshot();
    }
    this.activeSourceIds = [...ids];
    this.sourceEpoch += 1;
    for (const source of this.sourcesList) source.active = ids.includes(source.id);
    if (this.playingSourceId && !ids.includes(this.playingSourceId)) {
      this.playingSourceId = undefined;
      const { track, status } = this.playerSnapshot;
      if (track?.key.kind === 'remote' && status === 'playing') {
        const fallback = this.resolvePreviewTrack(track);
        if (fallback.ok) {
          this.playingSourceId = fallback.data.sourceId;
          this.commitPlayer({ quality: fallback.data.quality });
        } else {
          this.stopPlaybackTimer();
          this.commitPlayer({ status: ids.length ? 'error' : 'paused', seekable: false, error: ids.length ? fallback.error : null });
        }
      }
    }
    const snap = this.buildSourcesSnapshot();
    this.emit('sources.changed', snap);
    this.savePersisted();
    return snap;
  }

  private getActiveCatalogPlugins(): PluginDTO[] {
    return this.pluginsList.filter(
      (p) => p.kind === 'catalog' && p.installed && p.desiredEnabled && p.state === 'ready'
    );
  }

  app: DesktopClient['app'] = {
    bootstrap: async () => {
      return ok<BootstrapSnapshot>({
        role: this.windowState.role,
        capabilities: { ...DEFAULT_CAPABILITIES },
        windowState: { ...this.windowState },
        player: { ...this.playerSnapshot },
        queue: this.buildQueueSnapshot(),
        library: this.buildLibrarySnapshot(),
        plugins: this.buildPluginsSnapshot(),
        sources: this.buildSourcesSnapshot(),
        settings: { ...this.settingsState },
        lyrics: this.buildLyricTimeline(this.playerSnapshot.playId, this.playerSnapshot.track),
      });
    },
    minimize: async () => {
      return ok(undefined);
    },
    toggleMaximize: async () => {
      return ok(undefined);
    },
    toggleFullscreen: async () => {
      return ok(undefined);
    },
    closeWindow: async () => {
      return ok({ hiddenToTray: this.settingsState.minimizeToTray });
    },
    toggleMiniMode: async (open?: boolean) => {
      this.windowState = {
        ...this.windowState,
        miniMode: typeof open === 'boolean' ? open : !this.windowState.miniMode,
      };
      this.emit('window.changed', { ...this.windowState });
      return ok({ ...this.windowState });
    },
    setMiniExpanded: async () => ok(undefined),
    setMiniAlwaysOnTop: async (alwaysOnTop: boolean) => {
      this.windowState = { ...this.windowState, miniAlwaysOnTop: alwaysOnTop };
      this.emit('window.changed', { ...this.windowState });
      return ok({ ...this.windowState });
    },
    resizeMiniWindow: async () => ok(undefined),
    dragMiniWindow: async () => ok(undefined),
    showMainWindow: async () => {
      this.windowState = { ...this.windowState, miniMode: false };
      this.emit('window.changed', { ...this.windowState });
      return ok({ ...this.windowState });
    },
    toggleDesktopLyric: async (open?: boolean) => {
      const next = typeof open === 'boolean' ? open : !this.windowState.desktopLyricVisible;
      this.windowState = {
        ...this.windowState,
        desktopLyricVisible: next,
        desktopLyricLocked: next ? this.windowState.desktopLyricLocked : false,
      };
      this.emit('window.changed', { ...this.windowState });
      return ok({ ...this.windowState });
    },
    setDesktopLyricLocked: async (locked: boolean) => {
      this.windowState = { ...this.windowState, desktopLyricLocked: locked };
      this.emit('window.changed', { ...this.windowState });
      return ok({ ...this.windowState });
    },
    setDesktopLyricInteractive: async () => ok(undefined),
    dragDesktopLyric: async () => ok(undefined),
  };

  player: DesktopClient['player'] = {
    playTrack: async ({ key, keepQueue }) => {
      const id = trackKeyToId(key);
      const track = this.tracksMap.get(id);
      if (!track) {
        return fail({ code: 'UNKNOWN', message: '未找到指定曲目', retryable: false });
      }
      return this.playTrackInternal(track, { keepQueue });
    },
    playPlaylist: async ({ playlistId, shuffle }) => {
      const detail = await this.library.getPlaylistDetail({ playlistId });
      if (!detail.ok || detail.data.tracks.length === 0) {
        return fail({ code: 'UNKNOWN', message: '歌单为空，暂无可播放曲目', retryable: false });
      }
      const keys = detail.data.tracks.map((t) => t.key);
      return this.player.playTrackList({ keys, startIndex: 0, shuffle });
    },
    playTrackList: async ({ keys, startIndex = 0, shuffle = false }) => {
      const resolved = keys
        .map((k) => this.tracksMap.get(trackKeyToId(k)))
        .filter((t): t is TrackSummary => Boolean(t));
      if (resolved.length === 0) {
        return fail({ code: 'UNKNOWN', message: '暂无可播放曲目', retryable: false });
      }
      const list = [...resolved];
      if (shuffle) {
        for (let i = list.length - 1; i > 0; i -= 1) {
          const j = Math.floor(Math.random() * (i + 1));
          [list[i], list[j]] = [list[j], list[i]];
        }
      }
      const idx = shuffle ? 0 : Math.max(0, Math.min(startIndex, list.length - 1));
      const first = list[idx];
      const rest = [...list.slice(idx + 1), ...list.slice(0, idx)];
      this.upcomingQueue = rest.map((track) => ({ queueItemId: uid('qi'), track }));
      if (shuffle) {
        this.playerSnapshot = { ...this.playerSnapshot, mode: 'shuffle' };
      }
      return this.playTrackInternal(first, { keepQueue: true });
    },
    pause: async () => {
      this.stopPlaybackTimer();
      return ok(this.commitPlayer({ status: 'paused' }));
    },
    resume: async () => {
      const track = this.playerSnapshot.track;
      if (!track) {
        return fail({ code: 'UNKNOWN', message: '当前没有可播放的曲目', retryable: false });
      }
      if (this.playerSnapshot.status === 'error' || this.playerSnapshot.status === 'ended') {
        return this.playTrackInternal(track, { keepQueue: true });
      }
      let { quality, seekable } = this.playerSnapshot;
      if (track.key.kind === 'remote' && !this.playingSourceId) {
        const resolved = this.resolvePreviewTrack(track);
        if (!resolved.ok) {
          this.commitPlayer({ status: 'error', error: resolved.error, seekable: false });
          return resolved;
        }
        this.playingSourceId = resolved.data.sourceId;
        quality = resolved.data.quality;
        seekable = track.seekableHint !== false;
      }
      const snap = this.commitPlayer({ status: 'playing', error: null, quality, seekable });
      if (snap.playId) this.recordPlayHistory(snap.playId, track);
      this.startPlaybackTimer();
      return ok(snap);
    },
    togglePlay: async () => {
      if (this.playerSnapshot.status === 'playing') {
        return this.player.pause();
      }
      return this.player.resume();
    },
    next: async () => {
      if (this.upcomingQueue.length === 0) {
        const all = Array.from(this.tracksMap.values());
        const curIdx = all.findIndex((t) => t.id === this.playerSnapshot.track?.id);
        const nextTrack = all[(curIdx + 1) % all.length];
        if (!nextTrack) return fail({ code: 'UNKNOWN', message: '待播清单为空', retryable: false });
        return this.playTrackInternal(nextTrack);
      }
      const pickIdx =
        this.playerSnapshot.mode === 'shuffle'
          ? Math.floor(Math.random() * this.upcomingQueue.length)
          : 0;
      const [item] = this.upcomingQueue.splice(pickIdx, 1);
      return this.playTrackInternal(item.track, { keepQueue: true });
    },
    previous: async () => {
      if (this.backStack.length > 0) {
        const prev = this.backStack.shift()!;
        return this.playTrackInternal(prev, { keepQueue: true, fromHistory: true });
      }
      const all = Array.from(this.tracksMap.values());
      const curIdx = all.findIndex((t) => t.id === this.playerSnapshot.track?.id);
      const prev = all[(curIdx - 1 + all.length) % all.length];
      if (!prev) return fail({ code: 'UNKNOWN', message: '没有上一首曲目', retryable: false });
      return this.playTrackInternal(prev, { keepQueue: true, fromHistory: true });
    },
    seek: async ({ playId, positionMs }) => {
      if (playId !== this.playerSnapshot.playId) {
        return fail({ code: 'STALE_REVISION', message: '播放会话已切换，忽略过期拖动请求', retryable: false });
      }
      if (!this.playerSnapshot.seekable) {
        return fail({
          code: 'MEDIA_UNSEEKABLE',
          message: this.playerSnapshot.unseekableReason || '当前音频流不支持随机定位',
          retryable: false,
        });
      }
      const maxMs = this.playerSnapshot.durationMs ?? positionMs;
      const clamped = Math.max(0, Math.min(Math.round(positionMs), maxMs));
      const snap = this.commitPlayer({ positionMs: clamped });
      this.positionSeq += 1;
      this.emit('player.position', {
        playId: snap.playId,
        positionSeq: this.positionSeq,
        positionMs: clamped,
        durationMs: snap.durationMs,
        seekable: snap.seekable,
      });
      return ok(snap);
    },
    setVolume: async ({ volume }) => {
      const clamped = Math.max(0, Math.min(100, Math.round(volume)));
      return ok(this.commitPlayer({ volume: clamped, muted: clamped === 0 }));
    },
    toggleMute: async () => {
      const nextMuted = !this.playerSnapshot.muted;
      const vol = !nextMuted && this.playerSnapshot.volume === 0 ? 70 : this.playerSnapshot.volume;
      return ok(this.commitPlayer({ muted: nextMuted, volume: vol }));
    },
    setMode: async ({ mode }) => {
      return ok(this.commitPlayer({ mode }));
    },
    retryCurrent: async () => {
      if (!this.playerSnapshot.track) {
        return fail({ code: 'UNKNOWN', message: '当前没有曲目可重试', retryable: false });
      }
      return this.playTrackInternal(this.playerSnapshot.track, { keepQueue: true });
    },
  };

  audio: DesktopClient['audio'] = {
    outputs: async () => ok({ devices: [], activeDeviceId: '', canSelect: false, ready: true }),
    setOutput: async () => unavailable('切换音频输出'),
    assignOutput: async () => unavailable('指定输出设备'),
    toggleAB: async () => unavailable('A/B 音频对比'),
    testOutput: async () => unavailable('输出试音'),
    setSpectrum: async () => ok(undefined),
    importEq: async () => unavailable('导入均衡器'),
    exportEq: async () => unavailable('导出均衡器'),
    dlna: async () => ok({ devices: [], scanning: false, selected: null }),
    scanDlna: async () => unavailable('DLNA 扫描'),
    cast: async () => unavailable('DLNA 投屏'),
  };

  queue: DesktopClient['queue'] = {
    importPlaylist: async () => unavailable('导入播放列表'),
    exportPlaylist: async () => unavailable('导出播放列表'),
    list: async () => ok(this.buildQueueSnapshot()),
    enqueueBatch: async ({ keys, commandId }) => {
      if (commandId && this.commandDedup.has(commandId)) return ok(this.buildQueueSnapshot());
      const ids = new Set(keys.map(trackKeyToId));
      const tracks = [...ids].map((id) => this.tracksMap.get(id));
      if (tracks.some((track) => !track)) return fail({ code: 'UNKNOWN', message: '曲目不存在', retryable: false });
      if (commandId) this.commandDedup.add(commandId);
      this.upcomingQueue = [...tracks.map((track) => ({ queueItemId: uid('qi'), track: track! })), ...this.upcomingQueue];
      this.queueRevision++;
      const snapshot = this.buildQueueSnapshot();
      this.emit('queue.changed', snapshot);
      return ok(snapshot);
    },
    enqueueNext: async ({ key, commandId }) => {
      if (commandId && this.commandDedup.has(commandId)) {
        return ok(this.buildQueueSnapshot());
      }
      if (commandId) this.commandDedup.add(commandId);
      const track = this.tracksMap.get(trackKeyToId(key));
      if (!track) return fail({ code: 'UNKNOWN', message: '曲目不存在', retryable: false });
      this.upcomingQueue = [
        { queueItemId: uid('qi'), track },
        ...this.upcomingQueue.filter((i) => i.track.id !== track.id),
      ];
      this.queueRevision += 1;
      const snap = this.buildQueueSnapshot();
      this.emit('queue.changed', snap);
      return ok(snap);
    },
    moveToTop: async ({ queueItemId, queueRevision }) => {
      if (queueRevision !== this.queueRevision) {
        return fail({ code: 'STALE_REVISION', message: '队列已变更，请重试', retryable: true });
      }
      const idx = this.upcomingQueue.findIndex((i) => i.queueItemId === queueItemId);
      if (idx > 0) {
        const [item] = this.upcomingQueue.splice(idx, 1);
        this.upcomingQueue.unshift(item);
        this.queueRevision += 1;
      }
      const snap = this.buildQueueSnapshot();
      this.emit('queue.changed', snap);
      return ok(snap);
    },
    remove: async ({ queueItemId, queueRevision }) => {
      if (queueRevision !== this.queueRevision) {
        return fail({ code: 'STALE_REVISION', message: '队列已变更，请重试', retryable: true });
      }
      this.upcomingQueue = this.upcomingQueue.filter((i) => i.queueItemId !== queueItemId);
      this.queueRevision += 1;
      const snap = this.buildQueueSnapshot();
      this.emit('queue.changed', snap);
      return ok(snap);
    },
    clearUpcoming: async () => {
      this.upcomingQueue = [];
      this.queueRevision += 1;
      const snap = this.buildQueueSnapshot();
      this.emit('queue.changed', snap);
      return ok(snap);
    },
    refillRecommended: async () => {
      const currentId = this.playerSnapshot.track?.id;
      const recs = Array.from(this.tracksMap.values())
        .filter((t) => t.id !== currentId && !t.localFileMissing)
        .slice(0, 15);
      this.upcomingQueue = recs.map((track) => ({ queueItemId: uid('qi'), track }));
      this.queueRevision += 1;
      const snap = this.buildQueueSnapshot();
      this.emit('queue.changed', snap);
      return ok(snap);
    },
  };

  library: DesktopClient['library'] = {
    setFavorite: async ({ key, favorite }) => {
      const id = trackKeyToId(key);
      if (favorite) {
        const next = new Set<string>([id]);
        for (const existingId of this.favoriteIds) next.add(existingId);
        this.favoriteIds = next;
      } else {
        this.favoriteIds.delete(id);
      }
      this.syncFavoritePlaylist();
      const snap = this.buildLibrarySnapshot();
      this.emit('library.changed', snap);
      this.savePersisted();
      return ok(snap);
    },
    importPlaylist: async () => unavailable('导入歌单文件'),
    createPlaylist: async ({ name, initialTrackKey, keys }) => {
      const clean = name.trim();
      if (!clean || Array.from(name).length > 120) return fail({ code: 'UNKNOWN', message: '请输入 1–120 字的歌单名称。', retryable: false });
      const ids = [...new Set((keys ?? (initialTrackKey ? [initialTrackKey] : [])).map(trackKeyToId))];
      if (ids.some((id) => !this.tracksMap.has(id))) return fail({ code: 'UNKNOWN', message: '曲目信息不可用。', retryable: true });
      const pl = updatePlaylistTracks({
        id: uid('pl_custom'),
        name: clean,
        subtitle: '0 首歌曲',
        description: '',
        curator: '本地自建歌单',
        artwork: previewPlaylistPlaceholder,
        trackIds: [],
        trackCount: 0,
        custom: true,
        createdAtMs: Date.now(),
      }, ids, (id) => this.tracksMap.get(id)?.artwork, previewPlaylistPlaceholder);
      const favIndex = this.playlists.findIndex((entry) => entry.systemFavorites);
      if (favIndex >= 0) this.playlists.splice(favIndex + 1, 0, pl);
      else this.playlists.unshift(pl);
      this.emit('library.changed', this.buildLibrarySnapshot());
      this.savePersisted();
      return ok({ ...pl });
    },
    deletePlaylist: async ({ playlistId }) => {
      const target = this.playlists.find((p) => p.id === playlistId);
      if (!target || !target.custom) {
        return fail({ code: 'UNKNOWN', message: '仅支持删除自建歌单', retryable: false });
      }
      this.playlists = this.playlists.filter((p) => p.id !== playlistId);
      const snap = this.buildLibrarySnapshot();
      this.emit('library.changed', snap);
      this.savePersisted();
      return ok(snap);
    },
    addToPlaylist: async ({ playlistId, key, commandId }) => {
      if (commandId && this.commandDedup.has(commandId)) {
        const pl = this.playlists.find((p) => p.id === playlistId);
        if (pl) return ok({ ...pl });
      }
      if (commandId) this.commandDedup.add(commandId);

      const id = trackKeyToId(key);
      const pl = this.playlists.find((p) => p.id === playlistId);
      if (!pl) return fail({ code: 'UNKNOWN', message: '目标歌单不存在', retryable: false });
      if (pl.systemFavorites) {
        await this.library.setFavorite({ key, favorite: true });
        return ok({ ...pl });
      }
      if (!pl.trackIds.includes(id)) {
        if (!pl.custom || !this.tracksMap.has(id)) return fail({ code: 'UNKNOWN', message: '歌单或曲目信息不可用。', retryable: false });
        Object.assign(pl, updatePlaylistTracks(pl, [id, ...pl.trackIds], (trackId) => this.tracksMap.get(trackId)?.artwork, previewPlaylistPlaceholder));
        this.emit('library.changed', this.buildLibrarySnapshot());
        this.savePersisted();
      }
      return ok({ ...pl });
    },
    removeFromPlaylist: async ({ playlistId, key }) => {
      const id = trackKeyToId(key);
      const pl = this.playlists.find((p) => p.id === playlistId);
      if (!pl) return fail({ code: 'UNKNOWN', message: '目标歌单不存在', retryable: false });
      if (pl.systemFavorites) {
        await this.library.setFavorite({ key, favorite: false });
        return ok({ ...pl });
      }
      if (!pl.custom || !this.tracksMap.has(id)) return fail({ code: 'UNKNOWN', message: '歌单或曲目信息不可用。', retryable: false });
      Object.assign(pl, updatePlaylistTracks(pl, pl.trackIds.filter((x) => x !== id), (trackId) => this.tracksMap.get(trackId)?.artwork, previewPlaylistPlaceholder));
      this.emit('library.changed', this.buildLibrarySnapshot());
      this.savePersisted();
      return ok({ ...pl });
    },
    pickPlaylistCover: async () => unavailable('选择本地封面'),
    updatePlaylist: async ({ playlistId, patch }) => {
      const playlist = this.playlists.find((entry) => entry.id === playlistId && entry.custom);
      if (!playlist) return fail({ code: 'UNKNOWN', message: '自建歌单不存在。', retryable: false });
      const name = patch.name ?? playlist.name;
      const description = patch.description ?? playlist.description;
      if (!name.trim() || Array.from(name).length > 120 || Array.from(description).length > 2048 || name.includes('\0') || description.includes('\0')) {
        return fail({ code: 'UNKNOWN', message: '歌单名称或简介无效。', retryable: false });
      }
      if (typeof patch.coverToken === 'string') return unavailable('选择本地封面');
      Object.assign(playlist, { name: name.trim(), description });
      if (patch.coverToken === null) {
        Object.assign(playlist, updatePlaylistTracks({ ...playlist, artwork: previewPlaylistPlaceholder, customArtwork: undefined, artworkTrackId: undefined },
          playlist.trackIds, (id) => this.tracksMap.get(id)?.artwork, previewPlaylistPlaceholder));
      }
      this.emit('library.changed', this.buildLibrarySnapshot());
      this.savePersisted();
      return ok({ ...playlist });
    },
    reorderPlaylist: async ({ playlistId, trackIds }) => {
      const playlist = this.playlists.find((entry) => entry.id === playlistId && entry.custom);
      const previous = new Set(playlist?.trackIds);
      if (!playlist || trackIds.length !== previous.size || new Set(trackIds).size !== previous.size || trackIds.some((id) => !previous.has(id))) {
        return fail({ code: 'STALE_REVISION', message: '歌单曲目已变更，请刷新后重试。', retryable: true });
      }
      Object.assign(playlist, updatePlaylistTracks(playlist, [...trackIds], (id) => this.tracksMap.get(id)?.artwork, previewPlaylistPlaceholder));
      this.emit('library.changed', this.buildLibrarySnapshot());
      this.savePersisted();
      return ok({ ...playlist });
    },
    reorderPlaylists: async ({ playlistIds }) => {
      const customLists = this.playlists.filter((entry) => entry.custom && !entry.systemFavorites);
      const byId = new Map(customLists.map((entry) => [entry.id, entry]));
      if (playlistIds.length !== byId.size || new Set(playlistIds).size !== byId.size
        || playlistIds.some((id) => !byId.has(id))) {
        return fail({ code: 'STALE_REVISION', message: '歌单列表已变更，请刷新后重试。', retryable: true });
      }
      const nonCustom = this.playlists.filter((entry) => !entry.custom || entry.systemFavorites);
      const reordered = playlistIds.map((id) => byId.get(id)!);
      const favIndex = nonCustom.findIndex((entry) => entry.systemFavorites);
      if (favIndex >= 0) {
        this.playlists = [
          ...nonCustom.slice(0, favIndex + 1),
          ...reordered,
          ...nonCustom.slice(favIndex + 1),
        ];
      } else {
        this.playlists = [...reordered, ...nonCustom];
      }
      const snap = this.buildLibrarySnapshot();
      this.emit('library.changed', snap);
      this.savePersisted();
      return ok(snap);
    },
    addTracksToPlaylist: async ({ playlistId, keys }) => this.editPreviewPlaylist(playlistId, keys, true),
    removeTracksFromPlaylist: async ({ playlistId, keys }) => this.editPreviewPlaylist(playlistId, keys, false),
    getPlaylistDetail: async ({ playlistId }) => {
      const pl = this.playlists.find((p) => p.id === playlistId) || this.playlists[0];
      if (!pl) return fail({ code: 'UNKNOWN', message: '歌单不存在', retryable: false });
      const ids = pl.systemFavorites ? Array.from(this.favoriteIds) : pl.trackIds;
      const tracks = ids
        .map((id) => this.tracksMap.get(id))
        .filter((t): t is TrackSummary => Boolean(t));
      return ok<PlaylistDetail>({
        playlist: { ...pl, trackIds: [...ids], trackCount: tracks.length },
        tracks,
      });
    },
    importLocalFolder: async (input) => {
      const folderName = (input?.folderName || '').trim() || `本地收藏_${this.localRoots.length + 1}`;
      const rootId = uid('root');
      const rawSamples: Omit<TrackSummary, 'id'>[] = [
        {
          key: { kind: 'local', fileId: uid('loc') },
          title: `夜曲 (${folderName})`,
          artists: ['周杰伦'],
          artistText: '周杰伦',
          album: '十一月的萧邦 [FLAC]',
          durationMs: 226000,
          artwork: { kind: 'asset', url: '/assets/desktop/cover-1.jpg' },
          qualities: ['flac'],
          qualityBadge: 'FLAC',
          providerName: '本地资料库',
          localDisplayPath: `${folderName}/周杰伦 - 夜曲.flac`,
          localRootId: rootId,
          downloaded: true,
          seekableHint: true,
        },
        {
          key: { kind: 'local', fileId: uid('loc') },
          title: `小幸运 (${folderName})`,
          artists: ['田馥甄'],
          artistText: '田馥甄',
          album: '我的少女时代 OST [M4A]',
          durationMs: 265000,
          artwork: { kind: 'asset', url: '/assets/desktop/cover-4.jpg' },
          qualities: ['320k'],
          qualityBadge: 'AAC',
          providerName: '本地资料库',
          localDisplayPath: `${folderName}/田馥甄 - 小幸运.m4a`,
          localRootId: rootId,
          downloaded: true,
          seekableHint: true,
        },
      ];
      const sampleBatch: TrackSummary[] = rawSamples.map((item) => ({
        ...item,
        id: trackKeyToId(item.key),
      }));

      this.scanJob = { active: true, rootName: folderName, scanned: 0, total: sampleBatch.length };
      this.emit('library.changed', this.buildLibrarySnapshot());

      if (this.simulatedDelayMs > 0) {
        await new Promise((r) => setTimeout(r, this.simulatedDelayMs));
      }

      if (!this.scanJob || !this.scanJob.active) {
        return fail({ code: 'CANCELLED', message: '已取消本地目录扫描', retryable: true });
      }

      for (const tr of sampleBatch) {
        this.tracksMap.set(tr.id, tr);
        this.seed.lyricsByTrackId.set(tr.id, [
          { startMs: 0, text: `${tr.title} - ${tr.artistText} (本地导入)` },
          { startMs: 10000, text: '已从本地授权目录读取内嵌标签与封面' },
        ]);
      }

      this.localRoots.push({
        rootId,
        displayName: folderName,
        trackCount: sampleBatch.length,
        addedAt: '刚刚',
      });
      this.scanJob = null;
      const snap = this.buildLibrarySnapshot();
      this.emit('library.changed', snap);
      return ok(snap);
    },
    cancelLocalScan: async () => {
      if (this.scanTimer) {
        clearInterval(this.scanTimer);
        this.scanTimer = null;
      }
      this.scanJob = null;
      this.emit('library.changed', this.buildLibrarySnapshot());
      return ok(undefined);
    },
    rescanRoot: async () => unavailable('扫描本地目录'),
    removeRoot: async ({ rootId }) => {
      if (!this.localRoots.some((root) => root.rootId === rootId)) {
        return fail({ code: 'UNKNOWN', message: '本地目录不存在。', retryable: false });
      }
      this.localRoots = this.localRoots.filter((root) => root.rootId !== rootId);
      const ids = new Set([...this.tracksMap.values()].filter((track) => track.localRootId === rootId).map((track) => track.id));
      for (const id of ids) {
        this.tracksMap.delete(id);
        this.favoriteIds.delete(id);
      }
      this.syncFavoritePlaylist();
      for (const playlist of this.playlists.filter((entry) => entry.custom)) {
        Object.assign(playlist, updatePlaylistTracks(playlist, playlist.trackIds.filter((id) => !ids.has(id)),
          (id) => this.tracksMap.get(id)?.artwork, previewPlaylistPlaceholder));
      }
      const snapshot = this.buildLibrarySnapshot();
      this.emit('library.changed', snapshot);
      this.savePersisted();
      return ok(snapshot);
    },
    revealLocalFile: async () => unavailable('在文件夹中显示'),
    relocateLocalFile: async ({ fileId, newDisplayPath }) => {
      const id = trackKeyToId({ kind: 'local', fileId });
      const track = this.tracksMap.get(id);
      if (!track) return fail({ code: 'UNKNOWN', message: '未找到本地曲目记录', retryable: false });
      track.localFileMissing = false;
      track.localDisplayPath =
        newDisplayPath || (track.localDisplayPath ? `已重定位/${track.localDisplayPath}` : '已重定位/音频文件.flac');
      this.tracksMap.set(id, { ...track });
      if (this.playerSnapshot.track?.id === id && this.playerSnapshot.status === 'error') {
        this.commitPlayer({ track: { ...track }, status: 'paused', seekable: true, error: null });
      }
      const snap = this.buildLibrarySnapshot();
      this.emit('library.changed', snap);
      return ok(snap);
    },
    removeRecent: async ({ playId }) => {
      const entry = this.playHistory.find((item) => item.playId === playId);
      if (!entry) return fail({ code: 'UNKNOWN', message: '这条播放记录已不存在。', retryable: true });
      this.playHistory = this.playHistory.filter((item) => item.track.id !== entry.track.id);
      const snapshot = this.buildLibrarySnapshot();
      this.emit('library.changed', snapshot);
      this.savePersisted();
      return ok(snapshot);
    },
  };

  private editPreviewPlaylist(playlistId: string, keys: TrackKey[], add: boolean): Result<PlaylistBatchResult> {
    const playlist = this.playlists.find((entry) => entry.id === playlistId && (entry.custom || entry.systemFavorites));
    const ids = [...new Set(keys.map(trackKeyToId))];
    if (!playlist || (add && ids.some((id) => !this.tracksMap.has(id)))) {
      return fail({ code: 'UNKNOWN', message: '歌单或曲目信息不可用。', retryable: false });
    }
    const present = new Set(playlist.systemFavorites ? this.favoriteIds : playlist.trackIds);
    const changed = ids.filter((id) => present.has(id) !== add);
    const nextIds = add
      ? [...changed, ...present]
      : [...present].filter((id) => !changed.includes(id));
    if (playlist.systemFavorites) {
      this.favoriteIds = new Set(nextIds);
      this.syncFavoritePlaylist();
    } else {
      Object.assign(playlist, updatePlaylistTracks(playlist, nextIds, (id) => this.tracksMap.get(id)?.artwork, previewPlaylistPlaceholder));
    }
    const snapshot = this.buildLibrarySnapshot();
    this.emit('library.changed', snapshot);
    this.savePersisted();
    return ok({ playlist: snapshot.playlists.find((entry) => entry.id === playlistId)!, changed: changed.length, skipped: keys.length - changed.length });
  }

  together: DesktopClient['together'] = {
    read: async () => ok(EMPTY_TOGETHER_STATE),
    create: async () => unavailable('创建一起听房间'),
    join: async () => unavailable('加入一起听房间'),
    dispatch: async () => unavailable('一起听房间操作'),
    align: async () => unavailable('同步房间进度'),
    copyRoomId: async () => unavailable('复制房间号'),
    leave: async () => unavailable('离开一起听房间'),
  };

  catalog: DesktopClient['catalog'] = {
    search: async ({ query, scope, cursor, requestId, retryPluginId }) => {
      this.activeSearchRequestId = requestId;
      const activeCatalogs = this.getActiveCatalogPlugins();
      const targetPlugins =
        scope.kind === 'plugin'
          ? activeCatalogs.filter((p) => p.id === scope.pluginId)
          : activeCatalogs;

      const cleanQ = query.trim().toLowerCase();

      if (targetPlugins.length === 0) {
        const emptyState: CatalogSearchState = {
          requestId,
          query,
          scope,
          providers: [],
          items: [],
          hasMore: false,
          nextCursor: null,
          finished: true,
          partialError: null,
        };
        this.activeSearchState = emptyState;
        this.emit('catalog.searchChanged', emptyState);
        return ok(emptyState);
      }

      // If retrying a single failing plugin, remove it from simulated failing list for this retry
      if (retryPluginId) {
        this.failingSearchPluginIds.delete(retryPluginId);
      }

      const initialProviders: ProviderSearchStatus[] = targetPlugins.map((p) => ({
        pluginId: p.id,
        pluginName: p.short,
        status: 'loading',
        resultCount: 0,
      }));

      const loadingState: CatalogSearchState = {
        requestId,
        query,
        scope,
        providers: initialProviders,
        items: [],
        hasMore: false,
        nextCursor: null,
        finished: false,
      };
      this.activeSearchState = loadingState;
      this.emit('catalog.searchChanged', loadingState);

      if (this.simulatedDelayMs > 0) {
        await new Promise((r) => setTimeout(r, this.simulatedDelayMs));
      }

      // Drop stale request if a newer search started
      if (this.activeSearchRequestId !== requestId) {
        return fail({ code: 'CANCELLED', message: '搜索请求已被新查询取消', retryable: false });
      }

      const dedupMap = new Map<string, TrackSummary>();
      const providers: ProviderSearchStatus[] = [];
      let failedCount = 0;

      for (const plugin of targetPlugins) {
        if (this.failingSearchPluginIds.has(plugin.id)) {
          failedCount += 1;
          providers.push({
            pluginId: plugin.id,
            pluginName: plugin.short,
            status: 'error',
            resultCount: 0,
            error: {
              code: 'CATALOG_PARTIAL_ERROR',
              message: `${plugin.name}响应超时（5000ms），其余曲库结果已保留`,
              retryable: true,
              traceId: uid('tr'),
            },
          });
          continue;
        }

        const matched = Array.from(this.tracksMap.values()).filter((t) => {
          if (t.key.kind !== 'remote') return false;
          if (t.providerId !== plugin.id) return false;
          if (!cleanQ) return true;
          return (
            t.title.toLowerCase().includes(cleanQ) ||
            t.artistText.toLowerCase().includes(cleanQ) ||
            (t.album || '').toLowerCase().includes(cleanQ)
          );
        });

        providers.push({
          pluginId: plugin.id,
          pluginName: plugin.short,
          status: matched.length > 0 ? 'ready' : 'empty',
          resultCount: matched.length,
        });

        for (const tr of matched) {
          const existing = dedupMap.get(tr.id);
          if (existing) {
            const mergedProviders = Array.from(new Set([...(existing.providerIds || []), plugin.id]));
            dedupMap.set(tr.id, { ...existing, providerIds: mergedProviders });
          } else {
            dedupMap.set(tr.id, { ...tr });
          }
        }
      }

      const allItems = Array.from(dedupMap.values());
      const pageSize = 30;
      const offset = cursor ? Number(cursor) || 0 : 0;
      const pageItems = allItems.slice(0, offset + pageSize);
      const hasMore = allItems.length > pageItems.length;

      const finalState: CatalogSearchState = {
        requestId,
        query,
        scope,
        providers,
        items: pageItems,
        hasMore,
        nextCursor: hasMore ? String(pageItems.length) : null,
        finished: true,
        partialError:
          failedCount > 0
            ? {
                code: 'CATALOG_PARTIAL_ERROR',
                message: `部分曲库查询失败（${failedCount} 家），已保留其余可用结果`,
                retryable: true,
              }
            : null,
      };

      this.activeSearchState = finalState;
      this.emit('catalog.searchChanged', finalState);
      return ok(finalState);
    },
    cancelSearch: async ({ requestId }) => {
      if (this.activeSearchRequestId === requestId) {
        this.activeSearchRequestId = null;
      }
      return ok(undefined);
    },
    getHome: async ({ pluginId, providerKey, pageId }) => {
      const plugin = this.getActiveCatalogPlugins().find(({ id }) => id === pluginId);
      if (!plugin || providerKey !== 'demo' || pageId !== 'home') {
        return fail({ code: 'UNKNOWN', message: '该曲库未提供此页面。', retryable: false });
      }
      const tracks = [...this.tracksMap.values()].filter((track) => track.providerId === pluginId).slice(0, 12);
      const playlists = this.playlists.filter((playlist) => playlist.providerId === pluginId).slice(0, 8);
      const nodes: HomeNodeDTO[] = [];
      if (playlists.length) nodes.push({
        type: 'section', id: 'playlists', title: '精选歌单',
        children: [{
          type: 'group', id: 'grid', layout: 'grid',
          children: playlists.map((playlist, index) => ({
            type: 'playlist', id: playlist.id, playlist, style: index === 0 ? 'feature' : 'cover', previewTracks: [],
          })),
        }],
      });
      if (tracks.length) nodes.push({
        type: 'section', id: 'tracks', title: '新歌速递',
        children: [{
          type: 'group', id: 'grid', layout: 'grid', columns: 2,
          children: tracks.map((track) => ({ type: 'track', id: track.id, track, style: 'row' })),
        }],
      });
      return ok<HomePageDTO>({ title: pluginId === 'p_cat_ncm' ? '为你精选' : plugin.short, nodes, nextCursor: null });
    },
    getDiscover: async ({ section, scope, categoryId }) => {
      const activeCatalogs = this.getActiveCatalogPlugins();
      const targetPlugins =
        scope.kind === 'plugin'
          ? activeCatalogs.filter((p) => p.id === scope.pluginId)
          : activeCatalogs;

      if (activeCatalogs.length === 0) {
        return ok<DiscoverSnapshot>({
          section,
          scope,
          hasActiveCatalogs: false,
          sectionSupported: false,
          editorials: [],
          playlists: [],
          ranks: [],
          tracks: [],
          partialErrors: [],
        });
      }

      const supportedPlugins = targetPlugins.filter((p) =>
        (p.discoverSections || []).includes(section)
      );
      const activeIds = new Set(targetPlugins.map((p) => p.id));

      const matchTrack = (t: TrackSummary) =>
        t.key.kind === 'remote' && Boolean(t.providerId && activeIds.has(t.providerId));

      const tracks = Array.from(this.tracksMap.values())
        .filter(matchTrack)
        .slice(0, 8);

      const playlists = this.playlists.filter((pl) => {
        if (scope.kind === 'all') return true;
        return pl.trackIds.some((id) => {
          const tr = this.tracksMap.get(id);
          return tr ? matchTrack(tr) : false;
        });
      });
      const categories = [...new Set(playlists.flatMap((pl) => pl.categoryTags ?? []))];

      const ranks = this.seed.ranks
        .map((rk) => {
          const matchedTracks = rk.trackIds
            .map((id) => this.tracksMap.get(id))
            .filter((t): t is TrackSummary => Boolean(t && matchTrack(t)));
          return {
            id: rk.id,
            name: rk.name,
            playlistId: rk.playlistId,
            artwork: { kind: 'asset' as const, url: rk.artworkUrl },
            previewTracks: matchedTracks.slice(0, 4).map((track) => ({
              id: track.id,
              title: track.title,
              artistText: track.artistText,
            })),
          };
        })
        .filter((rk) => scope.kind === 'all' || rk.previewTracks.length > 0);

      return ok<DiscoverSnapshot>({
        section,
        scope,
        hasActiveCatalogs: true,
        sectionSupported: supportedPlugins.length > 0,
        editorials: supportedPlugins.length > 0 ? this.seed.editorials : [],
        playlists: supportedPlugins.length > 0
          ? playlists.filter((pl) => !categoryId || pl.categoryTags?.includes(categoryId)) : [],
        playlistCategories: section === 'playlists' && supportedPlugins.length > 0
          ? categories.map((name) => ({ id: name, name })) : [],
        ranks: supportedPlugins.length > 0 ? ranks : [],
        tracks: supportedPlugins.length > 0 ? tracks : [],
        partialErrors: [],
      });
    },
    getPlaylist: async ({ playlistId }) => this.library.getPlaylistDetail({ playlistId }),
    resolveExternalPlaylist: async ({ input }) => {
      const trimmed = input.trim();
      if (!trimmed) return { ok: false, error: { code: 'UNKNOWN', message: '请输入歌单链接或 ID', retryable: false } };
      const first = this.playlists.find((p) => !p.systemFavorites) ?? this.playlists[0];
      if (!first) return { ok: false, error: { code: 'UNKNOWN', message: '暂无可预览歌单', retryable: false } };
      return this.library.getPlaylistDetail({ playlistId: first.id });
    },
    getLyricsTimeline: async ({ playId }) => {
      const track = this.playerSnapshot.track;
      return ok(this.buildLyricTimeline(playId, track));
    },
    refreshLyrics: async ({ playId }) => {
      const timeline = this.buildLyricTimeline(playId, this.playerSnapshot.track);
      this.emit('lyrics.changed', timeline);
      return ok(timeline);
    },
    setLyricOffset: async ({ offsetMs }) => {
      const clamped = Math.max(-5000, Math.min(5000, Math.round(offsetMs)));
      this.settingsState = { ...this.settingsState, lyricOffsetMs: clamped };
      const timeline = this.buildLyricTimeline(this.playerSnapshot.playId, this.playerSnapshot.track);
      this.emit('settings.changed', { ...this.settingsState });
      this.emit('lyrics.changed', timeline);
      this.savePersisted();
      return ok(timeline);
    },
  };

  plugins: DesktopClient['plugins'] = {
    list: async () => ok(this.buildPluginsSnapshot()),
    preflightImport: async ({ fileName } = {}) => {
      if (!fileName) return unavailable('选择插件文件');
      const lower = fileName.toLowerCase();
      const operationId = uid('op');

      if (lower.endsWith('.nmp')) {
        const baseName = fileName.replace(/\.nmp$/i, '');
        const isUnsigned = !lower.includes('signed');
        const isBadPackage = lower.includes('bad') || lower.includes('corrupt');
        if (isBadPackage) {
          const error: DesktopError = {
            code: 'PLUGIN_SIGNATURE_INVALID',
            message: `插件包「${fileName}」摘要或 Ed25519 签名校验失败，已阻止安装`,
            retryable: false,
            traceId: uid('tr'),
          };
          return ok<PluginImportPreflight>({
            operationId,
            fileKind: 'nmp',
            fileName,
            error,
          });
        }

        const draftPlugin: PluginDTO = {
          id: `org.local.${baseName.replace(/[^a-z0-9]/gi, '').toLowerCase() || 'catalog'}`,
          name: `${baseName} 曲库`,
          short: baseName.slice(0, 8),
          publisherId: isUnsigned ? `local:${uid('sha')}` : 'org.community.verified',
          publisherName: isUnsigned ? '本地未签名包' : '已验证发布者',
          repoId: 'local',
          official: false,
          kind: 'catalog',
          version: '1.0.0',
          hasUpdate: false,
          installed: false,
          desiredEnabled: false,
          state: 'notInstalled',
          installSource: isUnsigned ? 'localUnsigned' : 'localSigned',
          artifactSha256: `${uid('sha256')}${Math.random().toString(16).slice(2, 10)}`,
          apiVersion: 1,
          minAppVersion: '0.1.0',
          discoverSections: ['recommend', 'playlists'],
          platforms: ['wy'],
          tags: ['本地导入', '曲库'],
          description: `由本地包 ${fileName} 导入的 Nora .nmp 曲库插件，安装后默认停用，启用前需确认权限。`,
          permissions: [
            {
              key: 'catalog-http',
              name: 'net.https',
              required: true,
              origins: ['https://catalog.local-sample.example'],
              reason: '搜索曲目并拉取歌单列表',
              granted: false,
            },
          ],
          rollbackAvailable: false,
          supportedInV1: true,
        };
        const preflight: PluginImportPreflight = {
          operationId,
          fileKind: 'nmp',
          fileName,
          plugin: draftPlugin,
          warning: isUnsigned
            ? '该本地包未携带可信发布者签名，将以包摘要作为独立授权身份，安装后默认停用。'
            : undefined,
        };
        this.pendingImports.set(operationId, preflight);
        return ok(preflight);
      }

      if (lower.endsWith('.js')) {
        if (lower.includes('ceru')) {
          return ok<PluginImportPreflight>({
            operationId,
            fileKind: 'ceru_unsupported',
            fileName,
            warning: '静态识别为 Ceru / 澜音脚本格式。首版仅支持 LX 2.0.0 musicUrl 音源脚本，澜音直装规划于第二轮。',
          });
        }
        const cleanName = fileName.replace(/\.js$/i, '');
        const preflight: PluginImportPreflight = {
          operationId,
          fileKind: 'lx_js',
          fileName,
          sourceDraft: {
            name: `${cleanName} (LX 本地脚本)`,
            version: '2.0.0',
            author: '本地导入',
            description: `从本地文件 ${fileName} 导入的 LX 2.0.0 播放音源脚本`,
            scriptDigest: `sha256:${uid('lx')}`,
            pendingOrigins: ['https://api.custom-lx.example'],
            platforms: ['wy', 'tx'],
            qualities: ['flac', '320k', '128k'],
          },
        };
        this.pendingImports.set(operationId, preflight);
        return ok(preflight);
      }

      return ok<PluginImportPreflight>({
        operationId,
        fileKind: 'unknown',
        fileName,
        warning: `无法识别文件类型「${fileName}」，请拖入 Nora .nmp 插件包或 LX .js 音源脚本。`,
      });
    },
    installFromStore: async ({ pluginId }) => {
      const target = this.pluginsList.find((p) => p.id === pluginId);
      if (!target) return fail({ code: 'UNKNOWN', message: '插件不存在', retryable: false });
      // Per spec: 安装与启用分离，安装后默认停用 (installedDisabled)
      target.installed = true;
      target.desiredEnabled = false;
      target.state = 'installedDisabled';
      target.lastError = null;
      const snap = this.buildPluginsSnapshot();
      this.emit('plugins.changed', snap);
      return ok(snap);
    },
    confirmLocalInstall: async ({ operationId }) => {
      const pre = this.pendingImports.get(operationId);
      if (!pre || pre.fileKind !== 'nmp' || !pre.plugin) {
        return fail({ code: 'UNKNOWN', message: '安装预检已过期或无效，请重新拖入插件包', retryable: true });
      }
      this.pendingImports.delete(operationId);
      const existing = this.pluginsList.find((p) => p.id === pre.plugin!.id);
      if (existing) {
        existing.installed = true;
        existing.desiredEnabled = false;
        existing.state = 'installedDisabled';
        existing.artifactSha256 = pre.plugin.artifactSha256;
      } else {
        this.pluginsList.unshift({
          ...pre.plugin,
          installed: true,
          desiredEnabled: false,
          state: 'installedDisabled',
        });
      }
      const snap = this.buildPluginsSnapshot();
      this.emit('plugins.changed', snap);
      return ok(snap);
    },
    setEnabled: async ({ pluginId, enabled, grantedPermissionKeys }) => {
      const target = this.pluginsList.find((p) => p.id === pluginId);
      if (!target || !target.installed) {
        return fail({ code: 'UNKNOWN', message: '请先安装插件再启用', retryable: false });
      }
      if (!enabled) {
        target.desiredEnabled = false;
        target.state = 'installedDisabled';
        const snap = this.buildPluginsSnapshot();
        this.emit('plugins.changed', snap);
        return ok(snap);
      }

      if (grantedPermissionKeys && grantedPermissionKeys.length > 0) {
        target.permissions.forEach((perm) => {
          if (grantedPermissionKeys.includes(perm.key)) perm.granted = true;
        });
      }

      const missingRequired = target.permissions.filter((perm) => perm.required && !perm.granted);
      if (missingRequired.length > 0) {
        return fail({
          code: 'PLUGIN_PERMISSION_REQUIRED',
          message: `启用「${target.name}」前需确认必需权限（${missingRequired.map((m) => m.origins.join(', ')).join('；')}）`,
          retryable: true,
          action: 'grantPermission',
          targetId: target.id,
        });
      }

      target.desiredEnabled = true;
      target.state = 'ready';
      target.lastError = null;
      const snap = this.buildPluginsSnapshot();
      this.emit('plugins.changed', snap);
      return ok(snap);
    },
    revokePermission: async ({ pluginId, permissionKey }) => {
      const target = this.pluginsList.find((p) => p.id === pluginId);
      if (!target) return fail({ code: 'UNKNOWN', message: '插件不存在', retryable: false });
      const perm = target.permissions.find((g) => g.key === permissionKey);
      if (perm) {
        perm.granted = false;
        if (perm.required) {
          // Per spec: 撤销必需权限时注销 Provider 并停用实例
          target.desiredEnabled = false;
          target.state = 'installedDisabled';
        }
      }
      const snap = this.buildPluginsSnapshot();
      this.emit('plugins.changed', snap);
      return ok(snap);
    },
    updatePlugin: async ({ pluginId, approveNewPermissions }) => {
      const target = this.pluginsList.find((p) => p.id === pluginId);
      if (!target || !target.hasUpdate || !target.candidateVersion) {
        return fail({ code: 'UNKNOWN', message: '当前插件已是最新版本', retryable: false });
      }
      const newPerms = target.permissions.filter((g) => g.isNewInCandidate && !g.granted);
      if (newPerms.length > 0 && !approveNewPermissions) {
        return fail({
          code: 'PLUGIN_PERMISSION_REQUIRED',
          message: `更新「${target.name}」至 v${target.candidateVersion} 需要确认新增权限，拒绝后将继续保留当前版本 v${target.version}`,
          retryable: true,
          action: 'grantPermission',
          targetId: target.id,
        });
      }
      target.permissions.forEach((g) => {
        if (g.isNewInCandidate) {
          g.granted = true;
          g.isNewInCandidate = false;
        }
      });
      target.previousVersion = target.version;
      target.version = target.candidateVersion;
      target.candidateVersion = undefined;
      target.hasUpdate = false;
      target.rollbackAvailable = true;
      target.lastError = null;
      const snap = this.buildPluginsSnapshot();
      this.emit('plugins.changed', snap);
      return ok(snap);
    },
    updateAllPlugins: async () => {
      const updatable = this.pluginsList.filter((p) => p.installed && p.hasUpdate);
      const updated: string[] = [];
      const failed: Array<{ pluginId: string; error: string }> = [];
      for (const p of updatable) {
        const res = await this.plugins.updatePlugin({ pluginId: p.id, approveNewPermissions: false });
        if (res.ok) updated.push(p.name);
        else failed.push({ pluginId: p.id, error: res.error.message });
      }
      return ok({ updated, failed });
    },
    rollbackPlugin: async ({ pluginId }) => {
      const target = this.pluginsList.find((p) => p.id === pluginId);
      if (!target || !target.previousVersion || !target.rollbackAvailable) {
        return fail({ code: 'UNKNOWN', message: '该插件没有可回退的上一可用版本', retryable: false });
      }
      const rolledFrom = target.version;
      target.candidateVersion = rolledFrom;
      target.version = target.previousVersion;
      target.previousVersion = undefined;
      target.hasUpdate = true;
      target.rollbackAvailable = false;
      const snap = this.buildPluginsSnapshot();
      this.emit('plugins.changed', snap);
      return ok(snap);
    },
    uninstallPlugin: async ({ pluginId }) => {
      const target = this.pluginsList.find((p) => p.id === pluginId);
      if (!target) return fail({ code: 'UNKNOWN', message: '插件不存在', retryable: false });
      target.installed = false;
      target.desiredEnabled = false;
      target.state = 'notInstalled';
      target.permissions.forEach((g) => {
        g.granted = false;
      });
      // Per spec: 卸载后保留用户收藏、歌单和最近播放快照
      const snap = this.buildPluginsSnapshot();
      this.emit('plugins.changed', snap);
      return ok(snap);
    },
    addRepo: async ({ name, url }) => {
      const cleanUrl = url.trim();
      if (!cleanUrl || (!cleanUrl.startsWith('https://') && !cleanUrl.startsWith('http://'))) {
        return fail({ code: 'UNKNOWN', message: '请输入有效的 HTTPS 仓库或 registry.json 地址', retryable: false });
      }
      const normalizedUrl =
        cleanUrl.includes('github.com/') && !cleanUrl.endsWith('.json')
          ? `${cleanUrl.replace(/\/$/, '')}/blob/main/registry.json`
          : cleanUrl;
      this.repos.push({
        id: uid('repo'),
        name: name.trim() || '社区商店源',
        url: normalizedUrl,
        official: false,
        lastSync: '刚刚',
        enabled: true,
        pluginCount: 0,
        lastError: null,
      });
      const snap = this.buildPluginsSnapshot();
      this.emit('plugins.changed', snap);
      return ok(snap);
    },
    removeRepo: async ({ repoId }) => {
      const repo = this.repos.find((r) => r.id === repoId);
      if (!repo || repo.official) {
        return fail({ code: 'UNKNOWN', message: '官方内置商店源不可删除', retryable: false });
      }
      this.repos = this.repos.filter((r) => r.id !== repoId);
      const snap = this.buildPluginsSnapshot();
      this.emit('plugins.changed', snap);
      return ok(snap);
    },
    syncRepo: async ({ repoId }) => {
      this.repos.forEach((r) => {
        if (!repoId || r.id === repoId) {
          r.lastSync = '刚刚';
          r.lastError = null;
        }
      });
      const snap = this.buildPluginsSnapshot();
      this.emit('plugins.changed', snap);
      return ok(snap);
    },
  };

  sources: DesktopClient['sources'] = {
    list: async () => ok(this.buildSourcesSnapshot()),
    importFromUrl: async ({ url, name }) => {
      const cleanUrl = url.trim();
      if (!cleanUrl.startsWith('https://')) {
        return fail({ code: 'UNKNOWN', message: '首版仅支持通过受控 HTTPS URL 导入 LX 脚本', retryable: false });
      }
      let hostOrigin = 'https://custom-lx.example';
      try {
        hostOrigin = new URL(cleanUrl).origin;
      } catch {
        // fallback
      }
      const src: MusicSourceDTO = {
        id: uid('src_lx'),
        name: (name || '').trim() || `LX 远程源 (${new URL(cleanUrl).hostname})`,
        short: (name || '').trim().slice(0, 10) || 'LX 远程源',
        protocol: 'lx',
        supportedInV1: true,
        version: '2.0.0',
        author: 'URL 导入',
        description: `通过 HTTPS 导入的 LX 2.0.0 脚本，激活前需确认访问域并完成握手。`,
        originType: 'url',
        sourceUrl: cleanUrl,
        scriptDigest: `sha256:${uid('url')}`,
        active: false,
        handshakeStatus: 'needsPermission',
        pendingOrigins: [hostOrigin],
        approvedOrigins: [],
        platforms: ['wy', 'tx', 'bili'],
        qualities: ['flac24bit', 'flac', '320k', '128k'],
      };
      this.sourcesList.push(src);
      this.emit('sources.changed', this.buildSourcesSnapshot());
      this.savePersisted();
      return ok({ ...src });
    },
    importFromFile: async ({ fileName } = {}) => {
      if (!fileName) return unavailable('选择洛雪音源文件');
      const cleanName = fileName.replace(/\.js$/i, '') || '本地 LX 音源';
      const src: MusicSourceDTO = {
        id: uid('src_lx'),
        name: `${cleanName}`,
        short: cleanName.slice(0, 10),
        protocol: 'lx',
        supportedInV1: true,
        version: '2.0.0',
        author: '本地文件导入',
        description: `由本地脚本 ${fileName} 导入（LX 2.0.0 musicUrl），已保存不可变副本。`,
        originType: 'file',
        sourceUrl: fileName,
        scriptDigest: `sha256:${uid('file')}`,
        active: false,
        handshakeStatus: 'needsPermission',
        pendingOrigins: ['https://api.custom-lx.example'],
        approvedOrigins: [],
        platforms: ['wy', 'tx', 'bili'],
        qualities: ['flac', '320k', '128k'],
      };
      this.sourcesList.push(src);
      this.emit('sources.changed', this.buildSourcesSnapshot());
      this.savePersisted();
      return ok({ ...src });
    },
    approveOrigins: async ({ sourceId, origins }) => {
      const src = this.sourcesList.find((s) => s.id === sourceId);
      if (!src) return fail({ code: 'UNKNOWN', message: '音源不存在', retryable: false });
      src.approvedOrigins = Array.from(new Set([...src.approvedOrigins, ...origins]));
      src.pendingOrigins = src.pendingOrigins.filter((o) => !origins.includes(o));
      if (src.pendingOrigins.length === 0) {
        src.handshakeStatus = 'ready';
        src.lastTest = {
          status: 'handshake_ok',
          latencyMs: 42,
          message: '网络域已确认，握手可用',
          testedAt: '刚刚',
        };
      }
      const snap = this.buildSourcesSnapshot();
      this.emit('sources.changed', snap);
      this.savePersisted();
      return ok(snap);
    },
    activate: async ({ sourceId }) => {
      const target = this.sourcesList.find((s) => s.id === sourceId);
      if (!target) return fail({ code: 'UNKNOWN', message: '音源不存在', retryable: false });
      if (target.active) return ok(this.buildSourcesSnapshot());
      if (!target.supportedInV1) {
        return fail({
          code: 'SOURCE_UNSUPPORTED_PLATFORM',
          message: `「${target.name}」为后续规划协议，首版仅支持激活 LX 2.0.0 音源`,
          retryable: false,
        });
      }
      if (target.pendingOrigins.length > 0) {
        return fail({
          code: 'PLUGIN_PERMISSION_REQUIRED',
          message: `激活「${target.name}」前需先确认待授权域名：${target.pendingOrigins.join(', ')}`,
          retryable: true,
          action: 'grantPermission',
          targetId: target.id,
        });
      }
      target.handshakeStatus = 'ready';
      return ok(this.changeSourceOrder([...this.activeSourceIds, sourceId]));
    },
    deactivate: async ({ sourceId } = {}) =>
      ok(this.changeSourceOrder(sourceId === undefined ? [] : this.activeSourceIds.filter((id) => id !== sourceId))),
    reorderActive: async ({ sourceIds }) => {
      const order = new Set(sourceIds);
      if (order.size !== sourceIds.length || order.size !== this.activeSourceIds.length
        || !this.activeSourceIds.every((id) => order.has(id))) {
        return fail({ code: 'UNKNOWN', message: '已启用音源列表已变化，请重试排序。', retryable: true });
      }
      return ok(this.changeSourceOrder(sourceIds));
    },
    testSource: async ({ sourceId }) => {
      const target = this.sourcesList.find((s) => s.id === sourceId);
      if (!target) return fail({ code: 'UNKNOWN', message: '音源不存在', retryable: false });
      if (!target.supportedInV1) {
        return fail({ code: 'SOURCE_UNSUPPORTED_PLATFORM', message: '该协议不在首版测试范围', retryable: false });
      }
      const latencyMs = 26 + Math.floor(Math.random() * 48);
      if (target.pendingOrigins.length > 0) {
        target.lastTest = {
          status: 'handshake_ok',
          latencyMs,
          message: `握手可用（${latencyMs}ms），请确认网络访问域后再测试样本解址`,
          testedAt: '刚刚',
        };
      } else {
        target.handshakeStatus = 'ready';
        target.lastTest = {
          status: 'sample_ok',
          latencyMs,
          message: `样本解址成功（${target.platforms[0] || 'wy'} · ${target.qualities[0] || 'flac'} · ${latencyMs}ms）`,
          testedAt: '刚刚',
        };
      }
      this.emit('sources.changed', this.buildSourcesSnapshot());
      this.savePersisted();
      return ok({ ...target });
    },
    testAllSources: async () => {
      for (const s of this.sourcesList) {
        if (s.supportedInV1) {
          await this.sources.testSource({ sourceId: s.id });
        }
      }
      return ok(this.buildSourcesSnapshot());
    },
    removeSource: async ({ sourceId }) => {
      const target = this.sourcesList.find((s) => s.id === sourceId);
      if (!target) return fail({ code: 'UNKNOWN', message: '音源不存在', retryable: false });
      const wasActive = target.active;
      this.sourcesList = this.sourcesList.filter((s) => s.id !== sourceId);
      if (wasActive) return ok(this.changeSourceOrder(this.activeSourceIds.filter((id) => id !== sourceId)));
      const snap = this.buildSourcesSnapshot();
      this.emit('sources.changed', snap);
      this.savePersisted();
      return ok(snap);
    },
  };

  storage: DesktopClient['storage'] = {
    read: async () => ok({ cacheBytes: 0, cacheDir: '', downloadDir: '', cached: [], downloads: [] }),
    setDirectory: async () => unavailable('设置目录'),
    clearCache: async () => unavailable('清除音频缓存'),
    clearOtherCache: async () => unavailable('清除缓存'),
    clearCacheTracks: async () => unavailable('清除音频缓存'),
    deleteDownloads: async () => unavailable('删除下载文件'),
    download: async () => unavailable('音频下载'),
    manageDownload: async () => unavailable('管理下载'),
    revealDownload: async () => unavailable('在文件夹中显示'),
  };

  network: DesktopClient['network'] = {
    read: async () => unavailable('网络代理'),
    save: async () => unavailable('网络代理'),
    test: async () => unavailable('代理测试'),
  };

  ai: DesktopClient['ai'] = {
    read: async () => unavailable('AI 助手'),
    save: async () => unavailable('AI 助手'),
    test: async () => unavailable('AI 连接测试'),
    listModels: async () => unavailable('获取模型列表'),
    chat: async () => unavailable('AI 对话'),
    cancel: async () => ({ ok: true, data: undefined }),
    clearSession: async () => ({ ok: true, data: undefined }),
  };

  cloud: DesktopClient['cloud'] = {
    read: async () => unavailable('云同步'),
    testServer: async () => unavailable('服务器测试'),
    saveServer: async () => unavailable('云服务器配置'),
    signIn: async () => unavailable('云账号'),
    register: async () => unavailable('云账号'),
    signOut: async () => unavailable('云账号'),
    account: async () => unavailable('云账号'),
    sync: async () => unavailable('云同步'),
  };

  settings: DesktopClient['settings'] = {
    migrateLegacy: async () => unavailable('旧版设置迁移'),
    importBackground: async () => unavailable('本地背景导入'),
    useBackgroundPreset: async ({ src }) => {
      const preset = BACKGROUND_PRESETS.find((item) => item.src === src);
      return preset ? this.settings.patch({ bgSrc: preset.src, bgFileName: preset.name, bgIsVideo: false, bgEnabled: true }) : unavailable('背景预设');
    },
    clearBackground: async () => this.settings.patch(DEFAULT_BACKGROUND),
    read: async () => ok({ ...this.settingsState }),
    patch: async (patch) => {
      this.settingsState = { ...this.settingsState, ...patch };
      this.emit('settings.changed', { ...this.settingsState });
      this.savePersisted();
      return ok({ ...this.settingsState });
    },
    resetShortcuts: async () => {
      this.settingsState = {
        ...this.settingsState,
        globalShortcuts: DEFAULT_GLOBAL_SHORTCUTS.map((s) => ({ ...s })),
      };
      this.emit('settings.changed', { ...this.settingsState });
      this.savePersisted();
      return ok({ ...this.settingsState });
    },
    resetLyrics: async () => {
      const defaults = createDefaultSettings();
      this.settingsState = {
        ...this.settingsState,
        lyricOffsetMs: defaults.lyricOffsetMs,
        lrcFonts: defaults.lrcFonts,
        lrcSize: defaults.lrcSize,
        lrcWeight: defaults.lrcWeight,
        lrcColor: defaults.lrcColor,
        lrcShadow: defaults.lrcShadow,
        lrcAlign: defaults.lrcAlign,
        lrcMaskOn: defaults.lrcMaskOn,
        lrcMaskColor: defaults.lrcMaskColor,
        lrcShowTrans: defaults.lrcShowTrans,
        lrcDoubleLine: defaults.lrcDoubleLine,
        lrcAlwaysSongInfo: defaults.lrcAlwaysSongInfo,
        dlUseCustomStyle: false,
        dlFontSize: defaults.dlFontSize,
        dlAlign: defaults.dlAlign,
        dlStyle: defaults.dlStyle,
        dlSubMode: defaults.dlSubMode,
        ...DEFAULT_LYRIC_BEHAVIOR,
      };
      this.emit('settings.changed', { ...this.settingsState });
      this.savePersisted();
      return ok({ ...this.settingsState });
    },
  };

  diagnostics: DesktopClient['diagnostics'] = {
    saveSummary: async () => unavailable('保存诊断报告'),
    exportSummary: async () => {
      const report = {
        exportedAt: new Date().toISOString(),
        adapter: 'MemoryDesktopClient',
        activeSourceIds: [...this.activeSourceIds],
        activeSourceId: this.activeSourceIds[0] ?? null,
        sourceEpoch: this.sourceEpoch,
        playerStatus: this.playerSnapshot.status,
        installedPlugins: this.pluginsList
          .filter((p) => p.installed)
          .map((p) => ({ id: p.id, version: p.version, state: p.state })),
        localRootCount: this.localRoots.length,
      };
      return ok({
        fileName: `noramusic-diagnostics-${Date.now()}.json`,
        content: JSON.stringify(report, null, 2),
      });
    },
  };
}
