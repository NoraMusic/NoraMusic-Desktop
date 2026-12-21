import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { trackKeyToId } from '../../shared';
import type {
  CatalogScope, CatalogSearchState, DesktopError, DiscoverPlaylistCategory, DiscoverSection, DiscoverSnapshot, HomePageDTO,
  HomeRoute, LyricLine, PlaylistDetail, PlaylistSummary, ProviderSearchStatus, TrackSummary,
} from '../../shared';
import { isPlaceholderArtwork, type ArtworkSize } from '../../shared/playlistArtwork';
import { HostError, errorResult, integer, record, text } from '../runtime/hostError';
import { NO_ARTWORK, type LibraryService, type RemoteTrack } from '../library/libraryService';
import { QUALITIES, readSourceBinding } from '../plugin/lxMetadata';
import { homePageId, projectHome } from './homePage';
import type { CatalogProviderRegistration } from './providerRegistry';
import type { ArtworkImage, ArtworkSource, RemoteArtwork } from './remoteArtwork';
import { catalogArtworkId, hasCatalogTrackArtwork } from './trackArtwork';

type PageInput = { cursor: string | null; limit: number; signal: AbortSignal };
type SearchInput = PageInput & { query: string };
type DiscoverInput = PageInput & { section: DiscoverSection; categoryId?: string; includeCategories?: boolean };
type Registration = CatalogProviderRegistration & { generation: number };
type LyricsInput = Pick<TrackSummary, 'title' | 'artists' | 'album' | 'durationMs'> & {
  platform: string;
  trackId: string;
  lyricHints?: Record<string, string>;
  sourceBindings?: { lx: Record<string, unknown> };
  signal: AbortSignal;
};
export interface CatalogProvider {
  registration: Registration;
  artworkPrincipal?: string;
  allowsArtworkOrigin?(origin: string): boolean;
  search(input: SearchInput): Promise<unknown>;
  searchArtwork?(input: SearchInput): Promise<unknown>;
  home?(input: PageInput & { pageId: string; selection?: string; artworkJsonLookup?: true }): Promise<unknown>;
  discover(input: DiscoverInput): Promise<unknown>;
  getPlaylist(input: PageInput & { playlistId: string }): Promise<unknown>;
  getLyrics?(input: LyricsInput): Promise<unknown>;
  resolvePlaylistRef?(input: { input: string; signal: AbortSignal }): Promise<unknown>;
}
interface Provider {
  api: CatalogProvider;
  signal: AbortSignal;
  artworkScope: string;
  allowsArtwork(origin: string): boolean;
  cover(value: unknown, lookup?: unknown, lookupOrigins?: unknown, largeUrl?: unknown): ReturnType<RemoteArtwork['issueWithSource']>;
  artwork(value: unknown, lookup?: unknown, lookupOrigins?: unknown, jsonLookup?: unknown): TrackSummary['artwork'];
  categories?: { items: DiscoverPlaylistCategory[]; expiresAt: number };
  homePages: PageCache<HomePageDTO>;
  playlistPages: PageCache<PlaylistDetail>;
}
interface PageState {
  provider: Provider;
  cursor: string | null;
  done: boolean;
  count: number;
  error?: DesktopError;
}
interface SearchSession {
  query: string;
  scope: CatalogScope;
  revision: number;
  pages: PageState[];
  items: Map<string, RemoteTrack>;
  cursor: string | null;
}

const PAGE_SIZE = 30;
const MAX_RESULTS = 2000;
const CATEGORY_TTL = 10 * 60_000;
const PAGE_TTL = 2 * 60_000;
const LYRIC_TTL = 30 * 60_000;
const LYRIC_CACHE_LIMIT = 64;
const LYRIC_BYTE_LIMIT = 256 * 1024;
const LYRIC_TIME_LIMIT = 24 * 3600_000;
const ARTWORK_RETRY_MS = 2 * 60_000;
const ARTWORK_SEARCH_QUEUE = 96;
const ARTWORK_STARTUP_WAIT_MS = 6_000;
const DISCOVER_SECTIONS: DiscoverSection[] = ['recommend', 'ranks', 'playlists'];

export class CatalogService {
  private readonly providers = new Map<string, Provider>();
  private readonly lyricsCache = new Map<string, { provider: Provider; lines: LyricLine[]; expiresAt: number }>();
  private readonly limit = new WorkLimit(3);
  private readonly artworkLimit = new WorkLimit(2);
  private readonly startingArtworkProviders = new Map<Promise<void>, readonly string[]>();
  private readonly artworkSearches = new Map<string, Promise<string | undefined>>();
  private readonly artworkMisses = new Map<string, { generation: number; retryAt: number }>();
  private generation = 0;
  private lyricsGeneration = 0;
  private current?: { id: string; controller: AbortController };
  private session?: SearchSession;

  constructor(
    private readonly library: LibraryService,
    private readonly changed: (state: CatalogSearchState) => void = () => {},
    private readonly remoteArtwork?: RemoteArtwork,
  ) {}

  get lyricsRevision(): number { return this.lyricsGeneration; }

  register(api: CatalogProvider): () => void {
    const key = providerKey(api.registration);
    if (this.providers.has(key)) throw new HostError('UNKNOWN', 'Provider 已经注册。');
    const controller = new AbortController();
    const scope = randomUUID();
    const allows = (origin: string) => api.allowsArtworkOrigin?.(origin) === true;
    const cover: Provider['cover'] = (value, lookup, origins, largeUrl) =>
      this.remoteArtwork?.issueWithSource(value, scope, controller.signal, allows, false, undefined, { largeUrl })
      ?? this.remoteArtwork?.issueWithSource(lookup, scope, controller.signal, allows, true, origins);
    const entry: Provider = {
      api, signal: controller.signal,
      artworkScope: scope, allowsArtwork: allows, cover,
      homePages: new PageCache(16), playlistPages: new PageCache(8),
      artwork: (value, lookup, origins, json) => {
        if (json !== undefined) {
          const resolved = this.remoteArtwork?.issueWithSource(lookup, scope, controller.signal, allows, true, origins, { json, fallback: value });
          if (resolved) return resolved.artwork;
          return cover(value)?.artwork ?? NO_ARTWORK;
        }
        return cover(value, lookup, origins)?.artwork ?? NO_ARTWORK;
      },
    };
    this.providers.set(key, entry);
    this.generation++;
    const providesLyrics = api.registration.methods.includes('getLyrics') && api.getLyrics;
    if (providesLyrics) this.lyricsGeneration++;
    return () => {
      if (this.providers.get(key) !== entry) return;
      this.providers.delete(key);
      this.generation++;
      if (providesLyrics) {
        this.lyricsGeneration++;
        for (const [cacheKey, cached] of this.lyricsCache) {
          if (cached.provider === entry) this.lyricsCache.delete(cacheKey);
        }
      }
      controller.abort();
    };
  }

  trackProviderStartup(platforms: readonly string[], activation: Promise<void>): void {
    const started = activation.catch(() => {});
    if (!this.remoteArtwork || !platforms.length) return;
    const timeout = new AbortController();
    const waiting = Promise.race([started, delay(ARTWORK_STARTUP_WAIT_MS, undefined, { signal: timeout.signal, ref: false })])
      .finally(() => {
        timeout.abort();
        this.startingArtworkProviders.delete(waiting);
      });
    this.startingArtworkProviders.set(waiting, platforms);
  }

  async readTrackArtwork(id: string, size?: ArtworkSize): Promise<ArtworkImage | undefined> {
    const saved = this.library.remoteTrackById(id);
    if (!saved || saved.track.key.kind !== 'remote' || !hasCatalogTrackArtwork(saved.track) || !this.remoteArtwork) return;

    const { platform } = saved.track.key;
    const source = saved.artworkSource;
    const providers = await this.artworkProviders([platform], saved.track.providerId);
    if (source) {
      const owner = providers.find(({ api }) => providerKey(api.registration) === source.provider);
      for (const provider of owner ? [owner, ...providers.filter((candidate) => candidate !== owner)] : providers) {
        // A replacement may reuse checked bytes under its current grant. Only the original principal can re-fetch the saved source.
        const cacheOnly = provider !== owner || provider.api.artworkPrincipal !== source.principal;
        const image = await this.readArtworkSource(provider, source, size, cacheOnly);
        if (image) return image;
      }
    } else {
      const key = catalogArtworkId(saved.track.artwork.url);
      const image = key && await this.remoteArtwork.read(key, { size });
      if (image) return image;
    }
    if (saved.cloudArtworkUrl) {
      const image = await this.readSyncedArtwork(saved.cloudArtworkUrl, providers, size);
      if (image) return image;
    }

    // Share the metadata search, not the image size chosen by the first window.
    const key = await this.searchTrackArtwork(saved, providers);
    if (key) return this.remoteArtwork.read(key, { size });
  }

  private async searchTrackArtwork(saved: RemoteTrack, providers: Provider[]): Promise<string | undefined> {
    const { id } = saved.track;
    const running = this.artworkSearches.get(id);
    if (running) return running;
    const generation = this.generation;
    const miss = this.artworkMisses.get(id);
    if (miss?.generation === generation && miss.retryAt > Date.now()) return;
    const searchable = providers.filter(({ api }) => api.registration.methods.includes('search'));
    if (!searchable.length || this.artworkSearches.size >= ARTWORK_SEARCH_QUEUE) return;

    const search = this.artworkLimit.run(undefined, () => this.findTrackArtwork(saved, searchable))
      .then((key) => {
        this.artworkMisses.delete(id);
        if (!key) {
          this.artworkMisses.set(id, { generation, retryAt: Date.now() + ARTWORK_RETRY_MS });
          if (this.artworkMisses.size > 2048) this.artworkMisses.delete(this.artworkMisses.keys().next().value!);
        }
        return key;
      }).finally(() => this.artworkSearches.delete(id));
    this.artworkSearches.set(id, search);
    return search;
  }

  async readCloudPlaylistArtwork(id: string, size?: ArtworkSize): Promise<{ image?: ArtworkImage; fallback: string } | undefined> {
    const source = this.library.syncedPlaylistArtwork(id);
    if (!source) return;
    const image = await this.readSyncedArtwork(source.url, await this.artworkProviders(source.platforms), size);
    return { image, fallback: source.fallback.url };
  }

  private async artworkProviders(platforms: readonly string[], preferredId?: string): Promise<Provider[]> {
    const select = () => this.select({ kind: 'all' })
      .filter(({ api }) => api.registration.platforms.some((platform) => platforms.includes(platform)))
      .sort((a, b) => Number(b.api.registration.pluginId === preferredId) - Number(a.api.registration.pluginId === preferredId));
    const ready = select();
    if (ready.length && (!preferredId || ready.some(({ api }) => api.registration.pluginId === preferredId))) return ready;
    const starting = [...this.startingArtworkProviders].filter(([, supported]) => supported.some((platform) => platforms.includes(platform)));
    if (!starting.length) return ready;
    await Promise.all(starting.map(([pending]) => pending));
    return select();
  }

  private async readSyncedArtwork(url: string, providers: Provider[], size?: ArtworkSize): Promise<ArtworkImage | undefined> {
    const source = { url: url.replace(/^http:\/\//i, 'https://'), lookup: false };
    for (const provider of providers) {
      const image = await this.readArtworkSource(provider, source, size);
      if (image) return image;
    }
  }

  private async readArtworkSource(provider: Provider, source: ArtworkSource, size?: ArtworkSize, cacheOnly = false): Promise<ArtworkImage | undefined> {
    if (!this.remoteArtwork) return;
    const cover = this.remoteArtwork.issueWithSource(source.url, provider.artworkScope, provider.signal, provider.allowsArtwork,
      source.lookup, source.lookupOrigins, { largeUrl: source.largeUrl });
    const key = cover && catalogArtworkId(cover.artwork.url);
    if (key) return this.remoteArtwork.read(key, { cacheOnly, size });
  }

  private async findTrackArtwork(saved: RemoteTrack, providers: Provider[]): Promise<string | undefined> {
    const { key, title, artists, id } = saved.track;
    if (!this.remoteArtwork || key.kind !== 'remote') return;
    const queries = new Set([[title, artists[0]].filter(Boolean).join(' ').slice(0, 256), title.slice(0, 256)]);
    const budget = AbortSignal.timeout(12_000);
    for (const provider of providers) {
      const signal = AbortSignal.any([budget, provider.signal]);
      for (const query of queries) {
        if (signal.aborted) break;
        try {
          const input = { query, cursor: null, limit: PAGE_SIZE, signal };
          const { api } = provider;
          const raw = record(await (api.searchArtwork ? api.searchArtwork(input) : api.search(input)));
          signal.throwIfAborted();
          for (const item of readItems(raw.items)) {
            if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
            const row = item as Record<string, unknown>;
            if (row.platform !== key.platform || row.trackId !== key.trackId) continue;
            const cover = provider.cover(row.artworkUrl, row.artworkLookupUrl, row.artworkLookupOrigins, row.artworkLargeUrl);
            if (!cover) continue;
            const artworkId = catalogArtworkId(cover.artwork.url)!;
            const image = await this.remoteArtwork.read(artworkId);
            signal.throwIfAborted();
            if (!image) continue;
            const { registration, artworkPrincipal } = provider.api;
            await this.library.rememberTrackArtwork(id, cover.artwork,
              { ...cover.source, provider: providerKey(registration), principal: artworkPrincipal },
              saved.artworkSource, signal).catch(() => {});
            if (image.origins.every(provider.allowsArtwork) && !provider.signal.aborted) return artworkId;
          }
        } catch { /* A failed background lookup leaves the cover unavailable. */ }
      }
    }
  }

  async recoverLxBinding(track: TrackSummary, cancellation: AbortSignal): Promise<Record<string, unknown> | undefined> {
    if (track.key.kind !== 'remote') return;
    const { platform, trackId } = track.key;
    const providers = this.select({ kind: 'all' }, 'search')
      .filter(({ api }) => api.registration.platforms.includes(platform));
    const budget = AbortSignal.any([cancellation, AbortSignal.timeout(4_500)]);
    for (const provider of providers) {
      if (budget.aborted) break;
      const signal = AbortSignal.any([budget, provider.signal]);
      try {
        const result = await this.limit.run(signal, () => provider.api.search({
          query: track.title.slice(0, 256), cursor: null, limit: PAGE_SIZE, signal,
        }));
        signal.throwIfAborted();
        for (const item of readItems(record(result).items)) {
          if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
          const row = item as Record<string, unknown>;
          if (row.platform !== platform) continue;
          const binding = catalogLxBinding(platform, row);
          if (!binding) continue;
          // Migu's mobile key is its song ID, while the desktop catalog uses its copyright ID.
          const miguSongIdMatches = platform === 'mg' && typeof binding.copyrightId === 'string'
            && row.trackId === binding.copyrightId && String(binding.songId ?? '') === trackId;
          if (row.trackId !== trackId && !miguSongIdMatches) continue;
          await this.library.rememberTrackSourceBinding(track.key, binding, provider.api.registration.pluginId, signal).catch(() => {});
          signal.throwIfAborted();
          return binding;
        }
      } catch {
        cancellation.throwIfAborted();
      }
    }
    cancellation.throwIfAborted();
  }

  async getLyrics(track: TrackSummary, cancellation: AbortSignal): Promise<LyricLine[]> {
    if (track.key.kind !== 'remote') return [];
    const { platform, trackId } = track.key;
    const { title, artists, album, durationMs } = track;
    const saved = this.library.remoteTrack(track.key);
    const primary = track.providerId ?? saved?.track.providerId;
    const owners = new Set([primary, saved?.track.providerId, ...(track.providerIds ?? []), ...(saved?.track.providerIds ?? [])]);
    owners.delete(undefined);
    const providers = [...this.providers.values()]
      .filter(({ api: { registration: reg, getLyrics } }) => getLyrics && reg.methods.includes('getLyrics')
        && reg.platforms.includes(platform) && (!owners.size || owners.has(reg.pluginId)))
      .sort((a, b) => Number(b.api.registration.pluginId === primary) - Number(a.api.registration.pluginId === primary));
    const budget = AbortSignal.any([cancellation, AbortSignal.timeout(12_000)]);
    for (const provider of providers) {
      budget.throwIfAborted();
      if (provider.signal.aborted) continue;
      const reg = provider.api.registration;
      const owner = providerKey(reg);
      const key = JSON.stringify([owner, track.id]);
      const cached = this.lyricsCache.get(key);
      this.lyricsCache.delete(key);
      if (cached && cached.expiresAt > Date.now()) {
        this.lyricsCache.set(key, cached);
        return cached.lines;
      }
      const signal = AbortSignal.any([budget, provider.signal]);
      const lyricHints = saved?.lyricHints?.[owner];
      const sourceBindings = saved?.sourceBinding && reg.pluginId === (saved.sourceBindingProviderId ?? saved.track.providerId)
        ? { lx: saved.sourceBinding } : undefined;
      try {
        const result = await provider.api.getLyrics!({ platform, trackId, title, artists, album, durationMs,
          lyricHints, sourceBindings, signal });
        signal.throwIfAborted();
        const lines = readLyricLines(result);
        if (!lines.length) continue;
        this.lyricsCache.set(key, { provider, lines, expiresAt: Date.now() + LYRIC_TTL });
        if (this.lyricsCache.size > LYRIC_CACHE_LIMIT) this.lyricsCache.delete(this.lyricsCache.keys().next().value!);
        return lines;
      } catch {
        budget.throwIfAborted();
      }
    }
    return [];
  }

  async search(query: string, scope: CatalogScope, cursor: string | null, id: string, retryPluginId?: string): Promise<CatalogSearchState> {
    const previous = this.session;
    const same = previous?.query === query && scopeKey(previous.scope) === scopeKey(scope) && previous.revision === this.generation;
    if (cursor && (!same || cursor !== previous?.cursor)) throw new HostError('STALE_REVISION', '搜索来源已更新，请重新搜索。', true);
    this.current?.controller.abort();
    const controller = new AbortController();
    const active = { id, controller };
    this.current = active;
    const limit = AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]);
    const session: SearchSession = same && (cursor || retryPluginId) ? {
      ...previous!, pages: previous!.pages.map((page) => ({ ...page })), items: new Map(previous!.items),
    } : {
      query, scope, revision: this.generation, cursor: null, items: new Map(),
      pages: query ? this.select(scope, 'search').map((provider) => ({ provider, cursor: null, done: false, count: 0 })) : [],
    };
    const tasks = session.pages.filter((page) => retryPluginId
      ? page.provider.api.registration.pluginId === retryPluginId && (!same || page.error)
      : !page.done && (!cursor || !page.error));
    const pending = new Set(tasks);
    const state = (finished: boolean) => this.project(id, session, pending, finished);
    const existing = session.items;
    const ready = new Map<PageState, RemoteTrack[]>();
    let commits = Promise.resolve();
    const commitPage = (page: PageState, result: RemoteTrack[], signal: AbortSignal) => {
      if (!result.length) return Promise.resolve();
      const work = commits.then(async () => {
        signal.throwIfAborted();
        const next = new Map(existing);
        for (const candidate of tasks) {
          const rows = candidate === page ? result : ready.get(candidate) ?? [];
          for (const item of rows) {
            const prior = next.get(item.track.id);
            if (!prior && next.size >= MAX_RESULTS) continue;
            next.set(item.track.id, prior ? mergeTracks(prior, item) : item);
          }
        }
        const changed = new Set(result.map(({ track }) => track.id));
        const projected = [...changed].flatMap((id) => next.has(id) ? [next.get(id)!] : []);
        await this.library.rememberRemote(projected, signal);
        signal.throwIfAborted();
        ready.set(page, result);
        session.items = next;
      });
      commits = work.catch(() => {});
      return work;
    };
    this.changed(state(false));
    try {
      await Promise.all(tasks.map(async (page) => {
        const { provider } = page;
        const signal = AbortSignal.any([limit, provider.signal]);
        try {
          const raw = record(await this.limit.run(signal, () => provider.api.search({ query, cursor: page.cursor, limit: PAGE_SIZE, signal })));
          signal.throwIfAborted();
          const result = tracks(raw.items, provider);
          const next = readCursor(raw.nextCursor);
          await commitPage(page, result, signal);
          page.cursor = next === page.cursor ? null : next;
          page.done = page.cursor === null;
          page.count += result.length;
          page.error = undefined;
        } catch (error) {
          page.error = catalogError(error);
        } finally {
          pending.delete(page);
          if (this.current === active && !controller.signal.aborted && pending.size) this.changed(state(false));
        }
      }));
      controller.signal.throwIfAborted();
      session.cursor = this.hasMore(session) ? randomUUID() : null;
      this.session = session;
      const result = state(true);
      this.changed(result);
      return result;
    } finally {
      if (this.current === active) this.current = undefined;
    }
  }

  async searchTransient(query: string, scope: CatalogScope, maxItems = 12, cancellation?: AbortSignal): Promise<TrackSummary[]> {
    const clean = query.trim();
    if (!clean) return [];
    const providers = this.select(scope, 'search');
    if (!providers.length) return [];
    const limitSignal = AbortSignal.any([AbortSignal.timeout(8000), ...(cancellation ? [cancellation] : [])]);
    const collected = new Map<string, RemoteTrack>();
    const perProvider = Math.max(5, Math.min(PAGE_SIZE, maxItems));
    await Promise.all(providers.map(async (provider) => {
      const signal = AbortSignal.any([limitSignal, provider.signal]);
      try {
        const raw = record(await this.limit.run(signal, () => provider.api.search({ query: clean, cursor: null, limit: perProvider, signal })));
        signal.throwIfAborted();
        for (const item of tracks(raw.items, provider)) {
          const prior = collected.get(item.track.id);
          collected.set(item.track.id, prior ? mergeTracks(prior, item) : item);
        }
      } catch {
        // Skip failed provider and keep results from healthy providers
      }
    }));
    const list = [...collected.values()];
    if (list.length) {
      await this.library.rememberRemote(list, limitSignal);
    }
    return list.slice(0, maxItems).map((item) => item.track);
  }

  cancelSearch(id: string): void {
    if (this.current?.id === id) this.current.controller.abort();
  }

  activeTrackIds(): string[] {
    const ids = new Set(this.session?.items.keys());
    const visit = (nodes: HomePageDTO['nodes']) => {
      for (const node of nodes) {
        if ('children' in node) visit(node.children);
        if (node.type === 'track') ids.add(node.track.id);
        const action = node.type === 'section' ? node.link?.action : 'action' in node ? node.action : undefined;
        if (action?.type === 'playTrack') ids.add(trackKeyToId(action.key));
      }
    };
    for (const provider of this.providers.values()) {
      for (const page of provider.homePages.activePages()) visit(page.nodes);
      for (const page of provider.playlistPages.activePages()) for (const track of page.tracks) ids.add(track.id);
    }
    return [...ids];
  }

  async home(route: HomeRoute, cursor: string | null): Promise<HomePageDTO> {
    const pageId = homePageId(route.pageId);
    const provider = this.providers.get(providerKey(route));
    if (!provider) throw new HostError('UNKNOWN', '该页面的曲库已停用或不可用。', true, 'openPlugins');
    return await provider.homePages.get(JSON.stringify([pageId, route.selection, cursor]),
      () => this.loadHome(provider, pageId, route.selection, cursor));
  }

  private async loadHome(provider: Provider, pageId: string, selection: string | undefined, cursor: string | null): Promise<HomePageDTO> {
    const { api } = provider;
    const signal = AbortSignal.any([provider.signal, AbortSignal.timeout(12_000)]);
    const params = { cursor, limit: PAGE_SIZE, signal };
    const nativeHome = api.registration.methods.includes('home') && api.home;
    let raw: unknown;
    if (nativeHome) {
      raw = await this.limit.run(signal, () => nativeHome.call(api, {
        ...params, pageId, selection, ...(this.remoteArtwork && { artworkJsonLookup: true as const }),
      }));
    } else if (pageId === 'home' && !selection && api.registration.methods.includes('discover')
      && (api.registration.discoverSections ?? DISCOVER_SECTIONS).includes('recommend')) {
      const page = record(await this.limit.run(signal, () => api.discover({ ...params, section: 'recommend' })));
      raw = {
        nodes: readItems(page.items).map((value, index) => {
          const row = record(value);
          return typeof row.trackId === 'string'
            ? { type: 'track', id: `track-${index}`, track: row }
            : { type: 'playlist', id: `playlist-${index}`, playlist: row };
        }),
        nextCursor: page.nextCursor,
      };
    } else {
      throw new HostError('UNKNOWN', '该曲库未提供此页面。');
    }
    signal.throwIfAborted();
    const songs = new Map<string, RemoteTrack>();
    const result = projectHome(raw, {
      track: (value) => {
        const song = track(value, provider);
        const previous = songs.get(song.track.id);
        songs.set(song.track.id, previous ? mergeTracks(previous, song) : song);
        return song.track;
      },
      playlist: (value) => playlistSummary(record(value), provider),
      playlistId: (value) => catalogPlaylistId(provider, text(value)),
      previewTracks: rankPreviewTracks,
      artwork: provider.artwork,
    });
    if (songs.size) await this.library.rememberRemote([...songs.values()], signal);
    signal.throwIfAborted();
    return {
      ...result,
      nextCursor: result.nextCursor === cursor ? null : result.nextCursor,
    };
  }

  async discover(section: DiscoverSection, scope: CatalogScope, categoryId?: string): Promise<DiscoverSnapshot> {
    const providers = this.select(scope, 'discover')
      .filter(({ api }) => (api.registration.discoverSections ?? DISCOVER_SECTIONS).includes(section));
    const selected = section === 'playlists' && categoryId ? this.playlistCategories(providers, scope).get(categoryId) : undefined;
    const relevant = section === 'playlists' && categoryId ? providers.filter((entry) => selected?.sources.has(entry)) : providers;
    const output: DiscoverSnapshot = {
      section, scope, hasActiveCatalogs: this.select(scope).length > 0, sectionSupported: providers.length > 0,
      editorials: [], playlists: [], ranks: [], tracks: [], partialErrors: [],
    };
    const limit = AbortSignal.timeout(12_000);
    const entries = await Promise.all(relevant.map(async (provider) => {
      const { api, signal: providerSignal } = provider;
      const signal = AbortSignal.any([limit, providerSignal]);
      const category = selected?.sources.get(provider);
      const includeCategories = section === 'playlists' && !category && (provider.categories?.expiresAt ?? 0) <= Date.now();
      try {
        const raw = record(await this.limit.run(signal, () => api.discover({
          section, cursor: null, limit: PAGE_SIZE, signal,
          ...(category ? { categoryId: category } : {}),
          ...(includeCategories ? { includeCategories: true } : {}),
        })));
        signal.throwIfAborted();
        if (includeCategories && raw.playlistCategoriesUnavailable !== true) {
          // Missing metadata is valid for older plugins. They continue to serve the unfiltered page.
          provider.categories = { items: readCategories(raw.playlistCategories), expiresAt: Date.now() + CATEGORY_TTL };
        }
        const songs: RemoteTrack[] = [];
        const playlists: PlaylistSummary[] = [];
        const ranks: DiscoverSnapshot['ranks'] = [];
        for (const item of readItems(raw.items)) {
          const row = record(item);
          if (typeof row.trackId === 'string') { songs.push(track(row, provider)); continue; }
          const detail = playlistSummary(row, provider);
          if (section === 'ranks') {
            ranks.push({
              id: detail.id, playlistId: detail.id, name: detail.name, artwork: detail.artwork,
              previewTracks: rankPreviewTracks(row.previewTracks, detail.id), group: optional(row.rankGroup, 64),
            });
          } else playlists.push(detail);
        }
        const categoryError = raw.playlistCategoriesUnavailable === true ? {
          pluginId: api.registration.pluginId, pluginName: api.registration.pluginName,
          error: catalogError(new HostError('UNKNOWN', '歌单分类加载失败。', true)),
        } : undefined;
        return { songs, playlists, ranks, error: categoryError };
      } catch (error) {
        return { error: { pluginId: api.registration.pluginId, pluginName: api.registration.pluginName, error: catalogError(error) } };
      }
    }));
    const songs = new Map<string, RemoteTrack>();
    for (const entry of entries) {
      if (entry.error) output.partialErrors.push(entry.error);
      output.playlists.push(...(entry.playlists ?? []));
      output.ranks.push(...(entry.ranks ?? []));
      for (const item of entry.songs ?? []) {
        const previous = songs.get(item.track.id);
        songs.set(item.track.id, previous ? mergeTracks(previous, item) : item);
      }
    }
    if (section === 'playlists') {
      output.playlistCategories = [...this.playlistCategories(providers, scope).values()]
        .map(({ category }) => category).sort((a, b) => Number(Boolean(b.hot)) - Number(Boolean(a.hot)));
    }
    output.tracks = [...songs.values()].map((item) => item.track);
    await this.library.rememberRemote([...songs.values()]);
    return output;
  }

  private playlistCategories(providers: Provider[], scope: CatalogScope) {
    const categories = new Map<string, { category: DiscoverPlaylistCategory; sources: Map<Provider, string> }>();
    const active = providers.filter((provider) => !provider.signal.aborted);
    const length = Math.max(0, ...active.map((provider) => provider.categories?.items.length ?? 0));
    // Interleave so one platform doesn't supply every visible shortcut in the combined view.
    for (let i = 0; i < length; i++) {
      for (const provider of active) {
        const item = provider.categories?.items[i];
        if (!item) continue;
        const id = scope.kind === 'all' ? item.name.normalize('NFKC').toLowerCase()
          : JSON.stringify([provider.api.registration.providerKey, item.id]);
        let result = categories.get(id);
        if (!result) {
          result = { category: { ...item, id }, sources: new Map() };
          categories.set(id, result);
        }
        result.category.hot ||= item.hot;
        if (!result.sources.has(provider)) result.sources.set(provider, item.id);
      }
    }
    return categories;
  }

  async playlist(scope: CatalogScope, playlistId: string, cancellation?: AbortSignal): Promise<PlaylistDetail> {
    const [pluginId, key, rawId] = splitPlaylistId(playlistId);
    const provider = this.select(scope, 'getPlaylist').find(({ api }) =>
      api.registration.pluginId === pluginId && api.registration.providerKey === key);
    if (!provider) throw new HostError('UNKNOWN', '该歌单的曲库已停用或不可用。', true, 'openPlugins');
    const { api } = provider;
    const signal = AbortSignal.any([provider.signal, AbortSignal.timeout(12_000), ...(cancellation ? [cancellation] : [])]);
    const result = new Map<string, RemoteTrack>();
    const visited = new Set<string>();
    let playlist: PlaylistSummary | undefined;
    let cursor: string | null = null;
    for (let page = 0; page < 40; page++) {
      const raw = record(await this.limit.run(signal, () => api.getPlaylist({ playlistId: rawId, cursor, limit: 50, signal })));
      signal.throwIfAborted();
      playlist ??= playlistSummary({ ...record(raw.playlist), playlistId: rawId }, provider);
      for (const item of tracks(raw.items, provider)) result.set(item.track.id, item);
      const next = readCursor(raw.nextCursor);
      if (!next || next === cursor || visited.has(next) || result.size >= MAX_RESULTS) break;
      visited.add(next);
      cursor = next;
    }
    await this.library.rememberRemote([...result.values()], signal);
    signal.throwIfAborted();
    const found = [...result.values()].map((item) => item.track);
    return {
      playlist: { ...playlist!, trackIds: found.map(({ id }) => id), trackCount: found.length, subtitle: `${found.length} 首歌曲` },
      tracks: found,
    };
  }

  async playlistPage(scope: CatalogScope, playlistId: string, cursor: string | null = null): Promise<PlaylistDetail> {
    const [pluginId, key, rawId] = splitPlaylistId(playlistId);
    const provider = this.select(scope, 'getPlaylist').find(({ api }) =>
      api.registration.pluginId === pluginId && api.registration.providerKey === key);
    if (!provider) throw new HostError('UNKNOWN', '该歌单的曲库已停用或不可用。', true, 'openPlugins');
    return await provider.playlistPages.get(JSON.stringify([rawId, cursor]), () => this.loadPlaylistPage(provider, rawId, cursor));
  }

  private async loadPlaylistPage(provider: Provider, rawId: string, cursor: string | null): Promise<PlaylistDetail> {
    const signal = AbortSignal.any([provider.signal, AbortSignal.timeout(12_000)]);
    const raw = record(await this.limit.run(signal, () =>
      provider.api.getPlaylist({ playlistId: rawId, cursor, limit: 50, signal })));
    signal.throwIfAborted();
    const pageItems = tracks(raw.items, provider);
    await this.library.rememberRemote(pageItems, signal);
    signal.throwIfAborted();
    const playlist = playlistSummary({ ...record(raw.playlist), playlistId: rawId }, provider);
    const next = readCursor(raw.nextCursor);
    return {
      playlist,
      tracks: pageItems.map(({ track: item }) => item),
      nextCursor: next && next !== cursor ? next : null,
    };
  }

  private hasMore(session: SearchSession): boolean {
    return session.items.size < MAX_RESULTS && session.pages.some((page) => !page.done && !page.error);
  }

  private project(id: string, session: SearchSession, pending: Set<PageState>, finished: boolean): CatalogSearchState {
    const groups = new Map<string, PageState[]>();
    for (const page of session.pages) {
      const id = page.provider.api.registration.pluginId;
      const group = groups.get(id) ?? [];
      group.push(page);
      groups.set(id, group);
    }
    const providers = [...groups].map(([pluginId, pages]): ProviderSearchStatus => {
      const resultCount = pages.reduce((sum, page) => sum + page.count, 0);
      const error = pages.find((page) => page.error)?.error;
      return {
        pluginId, pluginName: pages[0].provider.api.registration.pluginName, resultCount, error,
        status: pages.some((page) => pending.has(page)) ? 'loading' : error ? 'error' : resultCount ? 'ready' : 'empty',
      };
    });
    const failed = providers.filter((provider) => provider.status === 'error').length;
    return {
      requestId: id, query: session.query, scope: session.scope, providers, finished,
      items: [...session.items.values()].map(({ track }) => track), hasMore: finished && this.hasMore(session),
      nextCursor: finished ? session.cursor : null,
      partialError: failed ? { code: 'CATALOG_PARTIAL_ERROR', message: `${failed} 个曲库查询失败，可单独重试。`, retryable: true } : null,
    };
  }

  async resolveExternalPlaylist(rawInput: string, pluginId?: string): Promise<PlaylistDetail> {
    const trimmed = rawInput.trim();
    if (!trimmed) throw new HostError('UNKNOWN', '请输入歌单分享链接或歌单 ID。');
    const scope: CatalogScope = pluginId ? { kind: 'plugin', pluginId } : { kind: 'all' };
    const candidates = this.select(scope, 'getPlaylist');
    if (candidates.length === 0) {
      throw new HostError('UNKNOWN', pluginId ? '所选曲库插件未启用或不可用。' : '暂无已启用的曲库插件，请先在插件中心启用。', true, 'openPlugins');
    }

    let resolved: { provider: Provider; playlistId: string } | undefined;
    let lastError: string | undefined;

    for (const provider of candidates) {
      const { api } = provider;
      if (api.registration.methods.includes('resolvePlaylistRef') && api.resolvePlaylistRef) {
        const signal = AbortSignal.any([provider.signal, AbortSignal.timeout(10_000)]);
        try {
          const out = record(await this.limit.run(signal, () => api.resolvePlaylistRef!({ input: trimmed, signal })));
          const id = optional(out.playlistId, 256)?.trim();
          if (id) {
            resolved = { provider, playlistId: id };
            break;
          }
        } catch (err) {
          lastError = err instanceof Error ? err.message : '链接解析失败';
          if (pluginId) throw new HostError('UNKNOWN', lastError);
        }
      } else if (pluginId && /^(\d{1,100}|gcid_[A-Za-z0-9]{1,100}|collection_[A-Za-z0-9_]{1,100})$/.test(trimmed)) {
        resolved = { provider, playlistId: trimmed };
        break;
      }
    }

    if (!resolved) {
      throw new HostError(
        'UNKNOWN',
        lastError || '未能识别该链接，请确认已安装对应平台的最新曲库插件，或手动选择曲库后输入歌单 ID。'
      );
    }

    const { registration } = resolved.provider.api;
    const encodedId = `catalog:${registration.pluginId}:${registration.providerKey}:${resolved.playlistId}`;
    const detail = await this.playlist({ kind: 'plugin', pluginId: registration.pluginId }, encodedId);
    if (detail.tracks.length === 0) {
      throw new HostError('UNKNOWN', '该歌单暂无可导入的歌曲，请确认歌单为公开状态。');
    }
    return detail;
  }

  private select(scope: CatalogScope, method?: 'search' | 'discover' | 'getPlaylist' | 'resolvePlaylistRef'): Provider[] {
    return [...this.providers.values()]
      .filter(({ api }) => (scope.kind === 'all' || api.registration.pluginId === scope.pluginId)
        && (!method || api.registration.methods.includes(method)))
      .sort((a, b) => providerKey(a.api.registration).localeCompare(providerKey(b.api.registration)));
  }
}

class PageCache<T> {
  private readonly pages = new Map<string, { page: T; expiresAt: number }>();
  private readonly pending = new Map<string, Promise<T>>();

  constructor(private readonly maximum: number) {}

  *activePages(): Iterable<T> {
    for (const { page, expiresAt } of this.pages.values()) if (expiresAt > Date.now()) yield page;
  }

  async get(key: string, load: () => Promise<T>): Promise<T> {
    const cached = this.pages.get(key);
    this.pages.delete(key);
    if (cached && cached.expiresAt > Date.now()) {
      this.pages.set(key, cached);
      return cached.page;
    }
    const pending = this.pending.get(key);
    if (pending) return pending;
    const task = load();
    this.pending.set(key, task);
    try {
      const page = await task;
      this.pages.set(key, { page, expiresAt: Date.now() + PAGE_TTL });
      if (this.pages.size > this.maximum) this.pages.delete(this.pages.keys().next().value!);
      return page;
    } finally {
      this.pending.delete(key);
    }
  }
}

class WorkLimit {
  private running = 0;
  private readonly waiters = new Set<() => void>();

  constructor(private readonly maximum: number) {}

  async run<T>(signal: AbortSignal | undefined, work: () => Promise<T>): Promise<T> {
    signal?.throwIfAborted();
    if (this.running >= this.maximum) {
      await new Promise<void>((resolve, reject) => {
        const abort = () => { this.waiters.delete(start); reject(signal?.reason); };
        const start = () => { signal?.removeEventListener('abort', abort); this.running++; resolve(); };
        this.waiters.add(start);
        signal?.addEventListener('abort', abort, { once: true });
      });
    } else this.running++;
    try { signal?.throwIfAborted(); return await work(); }
    finally {
      this.running--;
      const first = this.waiters.values().next().value;
      if (first) { this.waiters.delete(first); first(); }
    }
  }
}

function track(raw: unknown, provider: Provider): RemoteTrack {
  const reg = provider.api.registration;
  const row = record(raw);
  const platform = text(row.platform, 128);
  const trackId = text(row.trackId, 256);
  if (!reg.platforms.includes(platform)) throw new HostError('UNKNOWN', '曲库返回了未声明的平台。');
  const key = { kind: 'remote', platform, trackId } as const;
  const artists = Array.isArray(row.artists) ? row.artists.slice(0, 32).map((value) => text(value, 256)) : [];
  const cover = provider.cover(row.artworkUrl, row.artworkLookupUrl, row.artworkLookupOrigins, row.artworkLargeUrl);
  const item: TrackSummary = {
    key, id: trackKeyToId(key), title: text(row.title, 512), artists, artistText: artists.join('、'),
    album: optional(row.album, 512), durationMs: Number.isSafeInteger(row.durationMs) && Number(row.durationMs) >= 0
      && Number(row.durationMs) <= 24 * 3600_000 ? Number(row.durationMs) : null,
    artwork: cover?.artwork ?? NO_ARTWORK,
    genres: readGenres(row.genres),
    providerId: reg.pluginId, providerName: reg.pluginName, providerIds: [reg.pluginId],
    qualities: Array.isArray(row.qualities) ? QUALITIES.filter((quality) => (row.qualities as unknown[]).includes(quality)) : undefined,
  };
  const hints = readLyricHints(row.lyricHints);
  const sourceBinding = catalogLxBinding(platform, row);
  return {
    track: item, lyricText: optional(row.lyricText, 256 * 1024),
    ...(cover && { artworkSource: { ...cover.source, provider: providerKey(reg), principal: provider.api.artworkPrincipal } }),
    ...(hints && { lyricHints: { [providerKey(reg)]: hints } }),
    ...(sourceBinding && { sourceBinding, sourceBindingProviderId: reg.pluginId }),
  };
}

function catalogLxBinding(platform: string, row: Record<string, unknown>) {
  const bindings = row.sourceBindings && typeof row.sourceBindings === 'object' ? row.sourceBindings as Record<string, unknown> : undefined;
  return readSourceBinding(platform, bindings?.lx ?? bindings);
}

function playlistSummary(row: Record<string, unknown>, provider: Provider): PlaylistSummary {
  const reg = provider.api.registration;
  const id = text(row.playlistId, 128);
  return {
    id: catalogPlaylistId(provider, id), name: text(row.title ?? row.name, 256),
    subtitle: optional(row.subtitle, 256) ?? '', description: optional(row.description, 2000) ?? '',
    curator: optional(row.curator, 128) ?? reg.pluginName, providerId: reg.pluginId,
    artwork: provider.artwork(row.artworkUrl, row.artworkLookupUrl, row.artworkLookupOrigins),
    trackIds: [], trackCount: Number.isSafeInteger(row.trackCount) && Number(row.trackCount) >= 0 ? Number(row.trackCount) : 0,
  };
}

function catalogPlaylistId(provider: Provider, playlistId: string): string {
  const { pluginId, providerKey } = provider.api.registration;
  return `catalog:${pluginId}:${providerKey}:${playlistId}`;
}

function catalogError(error: unknown): DesktopError {
  const mapped = errorResult(error);
  return error instanceof HostError ? mapped : { ...mapped, message: '曲库暂时不可用。', retryable: true };
}
function mergeTracks(first: RemoteTrack, second: RemoteTrack): RemoteTrack {
  const cover = isPlaceholderArtwork(first.track.artwork) ? second : first;
  return {
    track: {
      ...first.track, artwork: cover.track.artwork, providerIds: [...new Set([...(first.track.providerIds ?? []), ...(second.track.providerIds ?? [])])],
      qualities: [...new Set([...(first.track.qualities ?? []), ...(second.track.qualities ?? [])])],
      ...(second.track.genres?.length ? { genres: [...new Set([...(first.track.genres ?? []), ...second.track.genres])] } : {}),
    },
    artworkSource: cover.artworkSource,
    lyricText: first.lyricText ?? second.lyricText,
    lyricHints: second.lyricHints ? { ...first.lyricHints, ...second.lyricHints } : first.lyricHints,
    sourceBinding: first.sourceBinding ?? second.sourceBinding,
    sourceBindingProviderId: first.sourceBinding ? first.sourceBindingProviderId : second.sourceBindingProviderId,
  };
}
function readLyricHints(value: unknown): Record<string, string> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const entries = Object.entries(value).slice(0, 12).filter(([key, hint]) =>
    /^[a-zA-Z][\w.-]{0,63}$/.test(key) && typeof hint === 'string' && hint.length <= 2048 && !hint.includes('\0'));
  return entries.length ? Object.fromEntries(entries) : undefined;
}
function readLyricLines(value: unknown): LyricLine[] {
  if (value === null) return [];
  if (!Array.isArray(value) || value.length > 2000) throw new HostError('UNKNOWN', '曲库返回了无效的歌词。');
  let bytes = 0;
  return value.map((line) => {
    const row = record(line);
    const startMs = integer(row.startMs, 0, LYRIC_TIME_LIMIT);
    const endMs = row.endMs === undefined ? undefined : integer(row.endMs, startMs, LYRIC_TIME_LIMIT);
    const content = text(row.text, 4096);
    const translation = row.translation === undefined ? undefined : text(row.translation, 4096);
    bytes += Buffer.byteLength(content) + Buffer.byteLength(translation ?? '');
    if (bytes > LYRIC_BYTE_LIMIT) throw new HostError('UNKNOWN', '曲库返回的歌词过长。');
    return { startMs, endMs, text: content, translation };
  }).sort((a, b) => a.startMs - b.startMs);
}
function readCategories(value: unknown): DiscoverPlaylistCategory[] {
  if (!Array.isArray(value)) return [];
  const categories = new Map<string, DiscoverPlaylistCategory>();
  for (const row of value.slice(0, 256)) {
    const id = optional(row?.id, 128)?.trim();
    const name = optional(row?.name, 64)?.trim();
    if (!id || id.includes('\0') || !name || name.includes('\0') || name === '全部') continue;
    const previous = categories.get(id);
    categories.set(id, { id, name, group: optional(row.group, 64)?.trim() || previous?.group, hot: row.hot === true || previous?.hot });
  }
  return [...categories.values()];
}
function readGenres(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const names = [...new Set(value.slice(0, 24).flatMap((item) => optional(item, 64)?.trim() || []))];
  return names.length ? names : undefined;
}
function rankPreviewTracks(value: unknown, rankId: string) {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 10).flatMap((item, index) => {
    const row = record(item);
    const title = optional(row.title ?? row.name, 512)?.trim();
    const artistText = optional(row.artistText ?? row.artist, 512)?.trim();
    return title ? [{ id: `${rankId}:preview:${index}`, title, artistText: artistText ?? '' }] : [];
  });
}
function splitPlaylistId(id: string): [string, string, string] {
  const match = /^catalog:([\w.-]+):([\w.-]+):(.+)$/.exec(id);
  if (!match) throw new HostError('UNKNOWN', '歌单不存在。');
  return [match[1], match[2], match[3]];
}
function optional(value: unknown, max: number): string | undefined {
  return typeof value === 'string' && value.length <= max ? value : undefined;
}
function readItems(input: unknown): unknown[] {
  if (!Array.isArray(input) || input.length > 50) throw new HostError('UNKNOWN', '曲库返回了无效的列表。');
  return input;
}
function tracks(value: unknown, provider: Provider): RemoteTrack[] { return readItems(value).map((item) => track(item, provider)); }
function readCursor(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  return text(value, 2048);
}
function providerKey(reg: Pick<Registration, 'pluginId' | 'providerKey'>): string { return `${reg.pluginId}\u0000${reg.providerKey}`; }
function scopeKey(scope: CatalogScope): string { return scope.kind === 'all' ? '' : scope.pluginId; }
