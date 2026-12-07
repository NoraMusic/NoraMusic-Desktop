import { randomUUID } from 'node:crypto';
import { trackKeyToId } from '../../shared';
import type {
  CatalogScope, CatalogSearchState, DesktopError, DiscoverSection, DiscoverSnapshot, PlaylistDetail,
  PlaylistSummary, ProviderSearchStatus, TrackSummary,
} from '../../shared';
import { HostError, errorResult, record, text } from '../runtime/hostError';
import { NO_ARTWORK, type LibraryService, type RemoteTrack } from '../library/libraryService';
import { QUALITIES, readSourceBinding } from '../plugin/lxMetadata';
import type { CatalogProviderRegistration } from './providerRegistry';
import type { RemoteArtwork } from './remoteArtwork';

type PageInput = { cursor: string | null; limit: number; signal: AbortSignal };
type Registration = CatalogProviderRegistration & { generation: number };
export interface CatalogProvider {
  registration: Registration;
  allowsArtworkOrigin?(origin: string): boolean;
  search(input: PageInput & { query: string }): Promise<unknown>;
  discover(input: PageInput & { section: DiscoverSection }): Promise<unknown>;
  getPlaylist(input: PageInput & { playlistId: string }): Promise<unknown>;
}
interface Provider {
  api: CatalogProvider;
  signal: AbortSignal;
  artwork(value: unknown): TrackSummary['artwork'];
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
const DISCOVER_SECTIONS: DiscoverSection[] = ['recommend', 'ranks', 'playlists'];

export class CatalogService {
  private readonly providers = new Map<string, Provider>();
  private readonly limit = new WorkLimit(3);
  private generation = 0;
  private current?: { id: string; controller: AbortController };
  private session?: SearchSession;

  constructor(
    private readonly library: LibraryService,
    private readonly changed: (state: CatalogSearchState) => void = () => {},
    private readonly remoteArtwork?: RemoteArtwork,
  ) {}

  register(api: CatalogProvider): () => void {
    const key = providerKey(api.registration);
    if (this.providers.has(key)) throw new HostError('UNKNOWN', 'Provider 已经注册。');
    const controller = new AbortController();
    const scope = randomUUID();
    const entry = {
      api, signal: controller.signal,
      artwork: (value: unknown) => this.remoteArtwork?.issue(value, scope, controller.signal,
        (origin) => api.allowsArtworkOrigin?.(origin) === true) ?? NO_ARTWORK,
    };
    this.providers.set(key, entry);
    this.generation++;
    return () => {
      if (this.providers.get(key) !== entry) return;
      this.providers.delete(key);
      this.generation++;
      controller.abort();
    };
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

  cancelSearch(id: string): void {
    if (this.current?.id === id) this.current.controller.abort();
  }

  async discover(section: DiscoverSection, scope: CatalogScope): Promise<DiscoverSnapshot> {
    const providers = this.select(scope, 'discover')
      .filter(({ api }) => (api.registration.discoverSections ?? DISCOVER_SECTIONS).includes(section));
    const output: DiscoverSnapshot = {
      section, scope, hasActiveCatalogs: this.select(scope).length > 0, sectionSupported: providers.length > 0,
      editorials: [], playlists: [], ranks: [], tracks: [], partialErrors: [],
    };
    const limit = AbortSignal.timeout(8000);
    const entries = await Promise.all(providers.map(async (provider) => {
      const { api, signal: providerSignal } = provider;
      const signal = AbortSignal.any([limit, providerSignal]);
      try {
        const raw = record(await this.limit.run(signal, () => api.discover({ section, cursor: null, limit: PAGE_SIZE, signal })));
        signal.throwIfAborted();
        const songs: RemoteTrack[] = [];
        const playlists: PlaylistSummary[] = [];
        const ranks: DiscoverSnapshot['ranks'] = [];
        for (const item of readItems(raw.items)) {
          const row = record(item);
          if (typeof row.trackId === 'string') { songs.push(track(row, provider)); continue; }
          const detail = playlistSummary(row, provider);
          if (section === 'ranks') {
            const preview = tracks(row.previewTracks ?? [], provider);
            songs.push(...preview);
            ranks.push({ id: detail.id, playlistId: detail.id, name: detail.name, artwork: detail.artwork, previewTracks: preview.map((entry) => entry.track) });
          } else playlists.push(detail);
        }
        return { songs, playlists, ranks };
      } catch (error) {
        return { error: { pluginId: api.registration.pluginId, pluginName: api.registration.pluginName, error: catalogError(error) } };
      }
    }));
    const songs = new Map<string, RemoteTrack>();
    for (const entry of entries) {
      if (entry.error) { output.partialErrors.push(entry.error); continue; }
      output.playlists.push(...entry.playlists!);
      output.ranks.push(...entry.ranks!);
      for (const item of entry.songs!) {
        const previous = songs.get(item.track.id);
        songs.set(item.track.id, previous ? mergeTracks(previous, item) : item);
      }
    }
    output.tracks = [...songs.values()].map((item) => item.track);
    await this.library.rememberRemote([...songs.values()]);
    return output;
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
      cursor = readCursor(raw.nextCursor);
      if (!cursor || visited.has(cursor) || result.size >= MAX_RESULTS) break;
      visited.add(cursor);
    }
    await this.library.rememberRemote([...result.values()], signal);
    signal.throwIfAborted();
    const found = [...result.values()].map((item) => item.track);
    return {
      playlist: { ...playlist!, trackIds: found.map(({ id }) => id), trackCount: found.length, subtitle: `${found.length} 首歌曲` },
      tracks: found,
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

  private select(scope: CatalogScope, method?: 'search' | 'discover' | 'getPlaylist'): Provider[] {
    return [...this.providers.values()]
      .filter(({ api }) => (scope.kind === 'all' || api.registration.pluginId === scope.pluginId)
        && (!method || api.registration.methods.includes(method)))
      .sort((a, b) => providerKey(a.api.registration).localeCompare(providerKey(b.api.registration)));
  }
}

class WorkLimit {
  private running = 0;
  private readonly waiters = new Set<() => void>();

  constructor(private readonly maximum: number) {}

  async run<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
    signal.throwIfAborted();
    if (this.running >= this.maximum) {
      await new Promise<void>((resolve, reject) => {
        const abort = () => { this.waiters.delete(start); reject(signal.reason); };
        const start = () => { signal.removeEventListener('abort', abort); this.running++; resolve(); };
        this.waiters.add(start);
        signal.addEventListener('abort', abort, { once: true });
      });
    } else this.running++;
    try { signal.throwIfAborted(); return await work(); }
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
  const item: TrackSummary = {
    key, id: trackKeyToId(key), title: text(row.title, 512), artists, artistText: artists.join('、'),
    album: optional(row.album, 512), durationMs: Number.isSafeInteger(row.durationMs) && Number(row.durationMs) >= 0
      && Number(row.durationMs) <= 24 * 3600_000 ? Number(row.durationMs) : null,
    artwork: provider.artwork(row.artworkUrl), providerId: reg.pluginId, providerName: reg.pluginName, providerIds: [reg.pluginId],
    qualities: Array.isArray(row.qualities) ? QUALITIES.filter((quality) => (row.qualities as unknown[]).includes(quality)) : undefined,
  };
  const bindings = row.sourceBindings && typeof row.sourceBindings === 'object' ? row.sourceBindings as Record<string, unknown> : undefined;
  return { track: item, lyricText: optional(row.lyricText, 256 * 1024), sourceBinding: readSourceBinding(platform, bindings?.lx ?? bindings) };
}

function playlistSummary(row: Record<string, unknown>, provider: Provider): PlaylistSummary {
  const reg = provider.api.registration;
  const id = text(row.playlistId, 128);
  return {
    id: `catalog:${reg.pluginId}:${reg.providerKey}:${id}`, name: text(row.title ?? row.name, 256),
    subtitle: optional(row.subtitle, 256) ?? '', description: optional(row.description, 2000) ?? '',
    curator: optional(row.curator, 128) ?? reg.pluginName, providerId: reg.pluginId, artwork: provider.artwork(row.artworkUrl),
    trackIds: [], trackCount: Number.isSafeInteger(row.trackCount) && Number(row.trackCount) >= 0 ? Number(row.trackCount) : 0,
  };
}

function catalogError(error: unknown): DesktopError {
  const mapped = errorResult(error);
  return error instanceof HostError ? mapped : { ...mapped, message: '曲库暂时不可用。', retryable: true };
}
function mergeTracks(first: RemoteTrack, second: RemoteTrack): RemoteTrack {
  return {
    track: {
      ...first.track, providerIds: [...new Set([...(first.track.providerIds ?? []), ...(second.track.providerIds ?? [])])],
      qualities: [...new Set([...(first.track.qualities ?? []), ...(second.track.qualities ?? [])])],
    },
    lyricText: first.lyricText ?? second.lyricText,
    sourceBinding: first.sourceBinding ?? second.sourceBinding,
  };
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
function providerKey(reg: Registration): string { return `${reg.pluginId}\u0000${reg.providerKey}`; }
function scopeKey(scope: CatalogScope): string { return scope.kind === 'all' ? '' : scope.pluginId; }
