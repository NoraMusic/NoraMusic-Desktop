import { createHash, randomUUID } from 'node:crypto';
import { trackKeyToId, type TrackKey, type TrackSummary } from '../../shared';
import type { CloudSubscription } from '../../shared/cloud';
import { NO_ARTWORK, RECENT_HISTORY_LIMIT, type LibraryService, type RemoteTrack } from '../library/libraryService';
import { isLibraryPlaylistId } from '../library/playlistId';
import { readSyncedLxBinding } from '../plugin/lxMetadata';
import { hostname, httpsUrl } from '../plugin/network';
import { HostError } from '../runtime/hostError';
import { badCloudResponse, object } from './cloudApi';

export interface TrackSnapshot {
  schemaVersion: 1; key: string; title: string; artistNames: string[]; albumTitle?: string; durationMs?: number;
  coverUrl?: string;
  lxBinding?: Record<string, unknown>;
}
export interface RecentSnapshot { track: TrackSnapshot; playedAtMs: number }
export interface RecentRoomData { roomId: string; name: string; lastSeenAtMs: number }
export interface RemotePlaylist {
  title: string; description: string; tracks: TrackSnapshot[];
  origins?: string[]; platform?: string; coverUrl?: string; createdAtMs?: number;
}
export interface PlaylistOrderData { ids: string[]; updatedAtMs: number }
export interface SubscriptionData { name: string; url: string }
export type Entity =
  | { type: 'favorite'; id: string; value: { track: TrackSnapshot; favoritedAtMs?: number } | null }
  | { type: 'recent'; id: string; value: RecentSnapshot | null }
  | { type: 'room-recent'; id: string; value: RecentRoomData | null }
  | { type: 'library-playlist' | 'legacy-playlist'; id: string; value: RemotePlaylist | null }
  | { type: 'playlist-order'; id: 'default'; value: PlaylistOrderData | null }
  | { type: 'plugin-subscription' | 'source-subscription'; id: string; value: SubscriptionData | null };
export type Row = Entity & { version: number };
export interface Baseline { row: Row; local: Entity | undefined }
export interface Pending { id: string; baseVersion: number; entity: Entity; local: Entity | undefined }
export type EntityMap<T = Entity> = Map<string, T>;

const CAP_ID = /^[\w-]{1,128}$/;
const PLATFORM = /^[a-z0-9_-]{1,32}$/;
const PLAYLIST_ORIGINS = new Set(['local', 'collected', 'imported', 'jsonImported', 'legacyPlatform']);
export function entityKey(entity: Pick<Entity, 'type' | 'id'>) { return `${entity.type}/${entity.id}`; }
export const keyHash = (value: string): string => createHash('sha256').update(value).digest('hex');
export const legacyLocalId = (id: string): string => `cloud-v1-${id}`;
export const subscriptionType = (kind: CloudSubscription['kind']) => kind === 'repository' ? 'plugin-subscription' : 'source-subscription';
export const isSubscription = (type: Entity['type']) => type === 'plugin-subscription' || type === 'source-subscription';

export function projectLibrary(library: LibraryService): EntityMap {
  const result: EntityMap = new Map();
  const save = (entity: Entity) => result.set(entityKey(entity), entity);
  const { favoriteTrackIds, favoriteAddedAt, playlists, playlistOrder, recentHistory } = library.cloudCollections();
  for (const id of favoriteTrackIds) {
    const track = projectLibraryTrack(library, id);
    if (track && Buffer.byteLength(track.key) <= 128) {
      const favoritedAtMs = favoriteAddedAt.get(id);
      save({
        type: 'favorite',
        id: track.key,
        value: {
          track,
          ...(typeof favoritedAtMs === 'number' && Number.isSafeInteger(favoritedAtMs) && favoritedAtMs > 0
            ? { favoritedAtMs }
            : {}),
        },
      });
    }
  }
  for (const entry of recentHistory) {
    const track = projectLibraryTrack(library, entry.trackId);
    if (track && Buffer.byteLength(track.key) <= 128 && Number.isFinite(entry.playedAtMs) && entry.playedAtMs > 0) {
      save({ type: 'recent', id: track.key, value: { track, playedAtMs: entry.playedAtMs } });
    }
  }
  const syncableIds: string[] = [];
  for (const playlist of playlists) {
    const legacy = playlist.id.startsWith('cloud-v1-');
    const id = legacy ? playlist.id.slice('cloud-v1-'.length) : playlist.id;
    if (legacy ? !CAP_ID.test(id) : !isLibraryPlaylistId(id)) continue;
    syncableIds.push(playlist.id);
    const tracks = uniqueTracks(playlist.trackIds.flatMap((id) => projectLibraryTrack(library, id) ?? []));
    const stored = library.cloudPlaylist(playlist.id);
    const platform = stored?.cloudArtworkPlatform && PLATFORM.test(stored.cloudArtworkPlatform)
      ? stored.cloudArtworkPlatform
      : undefined;
    const coverUrl = cloudCoverUrl(stored?.cloudArtworkUrl ?? tracks[0]?.coverUrl);
    save({ type: legacy ? 'legacy-playlist' : 'library-playlist', id, value: {
      title: truncateBytes(playlist.name, 256) || '未命名歌单', description: truncateBytes(playlist.description ?? '', 2048),
      ...(platform && { platform, origins: ['imported'] }),
      ...(coverUrl && { coverUrl }),
      ...(typeof playlist.createdAtMs === 'number' && Number.isSafeInteger(playlist.createdAtMs) && playlist.createdAtMs > 0
        ? { createdAtMs: playlist.createdAtMs }
        : {}),
      tracks,
    } });
  }
  if (syncableIds.length >= 2) {
    save({
      type: 'playlist-order',
      id: 'default',
      value: { ids: syncableIds, updatedAtMs: playlistOrder.updatedAtMs || Date.now() },
    });
  }
  return result;
}

export function cloudSubscriptions(input: readonly Omit<CloudSubscription, 'installed'>[]): Entity[] {
  return input.flatMap(({ kind, name, url }) => {
    const safe = publicSubscriptionUrl(url);
    return safe ? [{ type: subscriptionType(kind), id: keyHash(safe), value: { url: safe, name: truncateBytes(name, 200) || '订阅' } }] : [];
  });
}

function publicSubscriptionUrl(input: unknown): string | undefined {
  if (typeof input !== 'string' || input.length > 2048) return;
  try {
    const url = httpsUrl(input);
    if (input.includes('?') || !hostname(url.hostname) || /\.(?:local|lan|internal|test|localhost|invalid)$/i.test(url.hostname)
      || /(?:token|secret|password|api[-_]?key|auth)[=/]/i.test(decodeURIComponent(url.pathname))) return;
    return url.href;
  } catch { return; }
}

function projectLibraryTrack(library: LibraryService, id: string): TrackSnapshot | undefined {
  const remote = library.remoteTrackById(id);
  const coverUrl = cloudCoverUrl(
    (remote?.artworkSource && !remote.artworkSource.lookup ? remote.artworkSource.url : undefined)
    ?? remote?.cloudArtworkUrl
    ?? (remote?.track.artwork.kind === 'remote' ? remote.track.artwork.url : undefined),
  );
  return projectTrack(library.trackById(id), coverUrl);
}

export function projectTrack(track: TrackSummary | undefined, coverUrl?: string): TrackSnapshot | undefined {
  if (track?.key.kind !== 'remote' || !PLATFORM.test(track.key.platform) || ['demo', 'local'].includes(track.key.platform)) return;
  const { trackId, platform } = track.key;
  if (!trackId.trim() || /[\x00\r\n]/.test(trackId) || Buffer.byteLength(trackId) > 512) return;
  let key: string;
  try { key = `${platform}:${encodeURIComponent(trackId)}`; } catch { return; }
  if (key.length > 600) return;
  const artistNames = track.artists.slice(0, 20).flatMap((name) => truncateBytes(name, 128) || []);
  const resolvedCover = cloudCoverUrl(coverUrl ?? (track.artwork.kind === 'remote' ? track.artwork.url : undefined));
  return {
    schemaVersion: 1, key, title: truncateBytes(track.title, 256) || '未知曲目', artistNames: artistNames.length ? artistNames : ['未知歌手'],
    ...(track.album && { albumTitle: truncateBytes(track.album, 256) }),
    ...(validDuration(track.durationMs) && { durationMs: track.durationMs }),
    ...(resolvedCover && { coverUrl: resolvedCover }),
  };
}

export function parseTrack(value: unknown, bindings?: unknown): TrackSnapshot | undefined {
  const row = object(value);
  const key = remoteKey(row?.key);
  if (!row || row.schemaVersion !== 1 || !key || typeof row.title !== 'string' || !row.title.trim()
    || !Array.isArray(row.artistNames) || !row.artistNames.length || row.artistNames.some((name) => typeof name !== 'string' || !name.trim())) return;
  const lxBinding = readSyncedLxBinding(key.platform, key.trackId, object(bindings)?.[row.key as string]);
  const coverUrl = cloudCoverUrl(row.coverUrl);
  return {
    schemaVersion: 1, key: row.key as string, title: truncateBytes(row.title, 256),
    artistNames: row.artistNames.slice(0, 20).map((name) => truncateBytes(name, 128)),
    ...(typeof row.albumTitle === 'string' && { albumTitle: truncateBytes(row.albumTitle, 256) }),
    ...(validDuration(row.durationMs) && { durationMs: row.durationMs }),
    ...(coverUrl && { coverUrl }),
    ...(lxBinding && { lxBinding }),
  };
}

function remoteKey(value: unknown): Extract<TrackKey, { kind: 'remote' }> | undefined {
  if (typeof value !== 'string' || value.length > 600) return;
  const split = value.indexOf(':');
  const platform = value.slice(0, split);
  if (split < 1 || !PLATFORM.test(platform) || platform === 'local' || platform === 'demo') return;
  try {
    const trackId = decodeURIComponent(value.slice(split + 1));
    if (!trackId.trim() || /[\x00\r\n]/.test(trackId) || Buffer.byteLength(trackId) > 512 || encodeURIComponent(trackId) !== value.slice(split + 1)) return;
    return { kind: 'remote', platform, trackId };
  } catch { return; }
}

export function libraryTrack(snapshot: TrackSnapshot): TrackSummary {
  const key = remoteKey(snapshot.key)!;
  return { key, id: trackKeyToId(key), title: snapshot.title, artists: snapshot.artistNames, artistText: snapshot.artistNames.join('、'),
    album: snapshot.albumTitle, durationMs: snapshot.durationMs ?? null, artwork: NO_ARTWORK };
}

export function cloudTrack(snapshot: TrackSnapshot): RemoteTrack {
  return {
    track: libraryTrack(snapshot),
    cloudLxBinding: snapshot.lxBinding,
    cloudArtworkUrl: snapshot.coverUrl,
  };
}

const TYPES = new Set(['favorite', 'room-recent', 'library-playlist', 'playlist-order', 'plugin-subscription', 'source-subscription']);
export function parseSnapshot(raw: unknown): { cursor: number; rows: EntityMap<Row>; recents: RecentSnapshot[] } {
  const snapshot = object(raw);
  if (!snapshot || snapshot.schemaVersion !== 1 || !isVersion(snapshot.cursor) || !Array.isArray(snapshot.entities) || !Array.isArray(snapshot.tombstones)) throw badCloudResponse();
  const lxBindings = new Map<string, unknown>();
  for (const entry of snapshot.entities) {
    const row = object(entry);
    if ((row?.entityType === 'favorite-lx' || row?.entityType === 'library-playlist-lx') && typeof row.entityId === 'string') {
      lxBindings.set(`${row.entityType.slice(0, -3)}/${row.entityId}`, object(row.payload)?.lxBindings);
    }
  }
  const rows: EntityMap<Row> = new Map();
  const recentRows = new Map<string, { version: number; value: RecentSnapshot | null }>();
  for (const [records, deleted] of [[snapshot.entities, false], [snapshot.tombstones, true]] as const) {
    for (const raw of records) {
      const row = object(raw);
      if (row?.entityType === 'recent') {
        const { entityId, version } = row;
        if (typeof entityId !== 'string' || !isVersion(version) || (recentRows.get(entityId)?.version ?? -1) > version) continue;
        if (deleted) {
          recentRows.set(entityId, { version, value: null });
          if (remoteKey(entityId) && Buffer.byteLength(entityId) <= 128) {
            rows.set(`recent/${entityId}`, { type: 'recent', id: entityId, value: null, version });
          }
        } else {
          const payload = object(row.payload);
          const track = parseTrack(payload?.track);
          const playedAtMs = typeof payload?.playedAt === 'string' ? Date.parse(payload.playedAt) : NaN;
          if (track?.key === entityId && Number.isFinite(playedAtMs) && playedAtMs > 0) {
            const value = { track, playedAtMs };
            recentRows.set(entityId, { version, value });
            if (Buffer.byteLength(entityId) <= 128) {
              rows.set(`recent/${entityId}`, { type: 'recent', id: entityId, value, version });
            }
          }
        }
        continue;
      }
      if (!row || typeof row.entityType !== 'string' || !TYPES.has(row.entityType)) continue;
      if (typeof row.entityId !== 'string' || !isVersion(row.version)) throw badCloudResponse();
      const entity = parseEntity(row.entityType as Entity['type'], row.entityId, row.payload, deleted,
        lxBindings.get(`${row.entityType}/${row.entityId}`));
      if (!entity) continue;
      const key = entityKey(entity);
      if ((rows.get(key)?.version ?? -1) <= row.version) rows.set(key, { ...entity, version: row.version });
    }
  }
  const recents = [...recentRows.values()].flatMap(({ value }) => value ?? [])
    .sort((a, b) => b.playedAtMs - a.playedAtMs).slice(0, RECENT_HISTORY_LIMIT);
  return { cursor: snapshot.cursor, rows, recents };
}

function parseEntity(type: Entity['type'], id: string, raw: unknown, deleted: boolean, lxBindings?: unknown): Entity | undefined {
  const payload = object(raw);
  if (type === 'favorite') {
    if (!remoteKey(id) || Buffer.byteLength(id) > 128) return;
    if (deleted || payload?.present === false) return { type, id, value: null };
    const track = parseTrack(payload?.track ?? payload?.trackSnapshot, lxBindings);
    if (!track || track.key !== id) throw badCloudResponse();
    const favoritedAtMs = typeof payload?.favoritedAtMs === 'number' && Number.isSafeInteger(payload.favoritedAtMs) && payload.favoritedAtMs > 0
      ? payload.favoritedAtMs
      : undefined;
    return { type, id, value: { track, ...(favoritedAtMs && { favoritedAtMs }) } };
  }
  if (type === 'room-recent') {
    if (!CAP_ID.test(id)) return;
    if (deleted) return { type, id, value: null };
    const name = typeof payload?.name === 'string' ? truncateBytes(payload.name, 120) : '';
    const lastSeenAtMs = typeof payload?.lastSeenAt === 'string' ? Date.parse(payload.lastSeenAt) : NaN;
    if (!name || !Number.isFinite(lastSeenAtMs) || lastSeenAtMs <= 0) return;
    return { type, id, value: { roomId: id, name, lastSeenAtMs } };
  }
  if (type === 'library-playlist') {
    if (!isLibraryPlaylistId(id)) return;
    if (deleted) return { type, id, value: null };
    if (!payload || !Array.isArray(payload.tracks) || typeof payload.title !== 'string') throw badCloudResponse();
    const origins = Array.isArray(payload.origins)
      ? [...new Set(payload.origins.filter((origin): origin is string => typeof origin === 'string' && PLAYLIST_ORIGINS.has(origin)))]
      : [];
    const platform = typeof payload.platform === 'string' && PLATFORM.test(payload.platform) ? payload.platform : undefined;
    const coverUrl = cloudCoverUrl(payload.coverUrl);
    const createdAtMs = typeof payload.createdAtMs === 'number' && Number.isSafeInteger(payload.createdAtMs) && payload.createdAtMs > 0
      ? payload.createdAtMs : undefined;
    return { type, id, value: { title: truncateBytes(payload.title, 256) || '未命名歌单', description: truncateBytes(typeof payload.description === 'string' ? payload.description : '', 2048),
      ...(origins.length && { origins }), ...(platform && { platform }), ...(coverUrl && { coverUrl }), ...(createdAtMs && { createdAtMs }),
      tracks: uniqueTracks(payload.tracks.flatMap((track) => parseTrack(track, lxBindings) ?? [])) } };
  }
  if (type === 'playlist-order') {
    if (id !== 'default') return;
    if (deleted) return { type, id: 'default', value: null };
    if (!payload || !Array.isArray(payload.ids)) return;
    const isValidOrderId = (item: unknown): item is string => {
      if (typeof item !== 'string' || item.length === 0 || item.length > 160) return false;
      if (item.startsWith('cloud-v1-')) return CAP_ID.test(item.slice('cloud-v1-'.length));
      return isLibraryPlaylistId(item);
    };
    const ids = [...new Set(payload.ids.filter(isValidOrderId))].slice(0, 2000);
    const updatedAtMs = typeof payload.updatedAtMs === 'number' && Number.isSafeInteger(payload.updatedAtMs) && payload.updatedAtMs >= 0
      ? payload.updatedAtMs : 0;
    return { type, id: 'default', value: { ids, updatedAtMs } };
  }
  if (type === 'plugin-subscription' || type === 'source-subscription') {
    if (!/^[a-f0-9]{64}$/.test(id)) return;
    if (deleted) return { type, id, value: null };
    const url = publicSubscriptionUrl(payload?.url);
    return url && keyHash(url) === id && typeof payload?.name === 'string' ? { type, id, value: { url, name: truncateBytes(payload.name, 200) || '订阅' } } : undefined;
  }
}

function cloudCoverUrl(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 2048) return;
  try {
    const url = new URL(value);
    const https = httpsUrl(url.href.replace(/^http:/, 'https:'));
    if (hostname(https.hostname) && !/\.(?:local|lan|internal|localhost)$/i.test(https.hostname)) return url.href;
  } catch { return; }
}

export function legacyRows(data: unknown): Row[] {
  if (!Array.isArray(data)) throw badCloudResponse();
  return data.map((raw) => {
    const item = object(raw);
    if (typeof item?.id !== 'string' || !CAP_ID.test(item.id) || typeof item.title !== 'string' || !isVersion(item.version) || !Array.isArray(item.entries)) throw badCloudResponse();
    const entries = item.entries.map(object).sort((a, b) => Number(a?.position ?? 0) - Number(b?.position ?? 0));
    const tracks = entries.flatMap((row) => parseTrack(row?.snapshot) ?? []);
    return { type: 'legacy-playlist', id: item.id, version: item.version, value: {
      title: truncateBytes(item.title, 256) || '未命名歌单', description: truncateBytes(typeof item.description === 'string' ? item.description : '', 2048), tracks: uniqueTracks(tracks),
    } };
  });
}

export function planSync(local: EntityMap, remote: EntityMap<Row>, baseline: EntityMap<Baseline>, pending: EntityMap<Pending>): Pending[] {
  const plan: Pending[] = [];
  for (const key of new Set([...local.keys(), ...baseline.keys(), ...pending.keys()])) {
    const previous = baseline.get(key);
    const retry = pending.get(key);
    const onDevice = local.get(key);
    const inCloud = remote.get(key);
    const anchor = retry ? retry.local : previous?.local;
    const identity = onDevice ?? anchor ?? retry?.entity ?? previous?.row;
    if (!identity) continue;
    const serverVersion = inCloud?.version ?? 0;
    if (!onDevice?.value && !inCloud?.value) continue;
    // Recent plays and recent rooms are capped locally; missing from local history is not an explicit cloud delete.
    if ((identity.type === 'recent' || identity.type === 'room-recent') && !onDevice?.value) continue;
    const backfillRecentCover = onDevice?.type === 'recent' && onDevice.value && inCloud?.type === 'recent' && inCloud.value
      && Boolean(onDevice.value.track.coverUrl && !inCloud.value.track.coverUrl);
    const backfillFavoriteCover = onDevice?.type === 'favorite' && onDevice.value && inCloud?.type === 'favorite' && inCloud.value
      && Boolean(onDevice.value.track.coverUrl && !inCloud.value.track.coverUrl);
    const backfillPlaylistCover = onDevice?.type === 'library-playlist' && onDevice.value && inCloud?.type === 'library-playlist' && inCloud.value
      && hasMissingPlaylistCover(onDevice.value, inCloud.value);
    if (onDevice?.type === 'recent' && onDevice.value && inCloud?.type === 'recent' && inCloud.value
      && onDevice.value.playedAtMs <= inCloud.value.playedAtMs && !backfillRecentCover) continue;
    if (onDevice?.type === 'room-recent' && onDevice.value && inCloud?.type === 'room-recent' && inCloud.value
      && onDevice.value.lastSeenAtMs <= inCloud.value.lastSeenAtMs) continue;
    if (inCloud && !inCloud.value && (!previous || previous.row.version !== serverVersion || previous.row.value)) continue;
    if (identity.type === 'legacy-playlist' && !inCloud?.value) continue;
    if (previous?.row.value && !inCloud && !retry) continue;
    const backfillCover = backfillRecentCover || backfillFavoriteCover || backfillPlaylistCover;
    const changed = !same(onDevice, anchor) || backfillCover;
    // Retry only the same logical operation against the same version. A lost response
    // followed by a newer cloud revision is reconciled against the new snapshot.
    if (retry && !changed && serverVersion === retry.baseVersion) { plan.push(retry); continue; }
    if (!changed && !retry) continue;
    let desired: Entity = onDevice ?? { ...identity, value: null };
    if (desired.type === 'recent' && desired.value && inCloud?.type === 'recent' && inCloud.value) {
      desired = { ...desired, value: { ...desired.value, playedAtMs: Math.max(desired.value.playedAtMs, inCloud.value.playedAtMs) } };
    }
    if (onDevice?.value && inCloud?.value && (onDevice.type === 'library-playlist' || onDevice.type === 'legacy-playlist') && inCloud.type === onDevice.type) {
      const known = retry && same(retry.entity, inCloud) ? retry.local : previous?.local;
      const base = known?.type === identity.type ? known.value as RemotePlaylist | null : null;
      desired = { ...onDevice, value: mergePlaylist(base, onDevice.value, inCloud.value as RemotePlaylist) };
    }
    if (!same(desired, inCloud) || backfillCover) plan.push({ id: randomUUID(), baseVersion: serverVersion, entity: desired, local: onDevice });
  }
  return plan;
}

function hasMissingPlaylistCover(local: RemotePlaylist, remote: RemotePlaylist): boolean {
  if (local.coverUrl && !remote.coverUrl) return true;
  const remoteCovers = new Map(remote.tracks.map(({ key, coverUrl }) => [key, coverUrl]));
  return local.tracks.some(({ key, coverUrl }) => Boolean(coverUrl && remoteCovers.has(key) && !remoteCovers.get(key)));
}

function mergePlaylist(base: RemotePlaylist | null, local: RemotePlaylist, remote: RemotePlaylist): RemotePlaylist {
  const localKeys = new Set(local.tracks.map(({ key }) => key));
  const remoteKeys = new Set(remote.tracks.map(({ key }) => key));
  const baseKeys = new Set(base?.tracks.map(({ key }) => key));
  const keptLocal = local.tracks.filter(({ key }) => remoteKeys.has(key) || !baseKeys.has(key));
  const keptRemote = remote.tracks.filter(({ key }) => localKeys.has(key) || !baseKeys.has(key));
  const localChanged = base && JSON.stringify(base.tracks.map(({ key }) => key)) !== JSON.stringify(local.tracks.map(({ key }) => key));
  const remoteCovers = new Map(keptRemote.map(({ key, coverUrl }) => [key, coverUrl]));
  const localCovers = new Map(keptLocal.map(({ key, coverUrl }) => [key, coverUrl]));
  return {
    ...remote,
    coverUrl: remote.coverUrl ?? local.coverUrl,
    title: !base || base.title === local.title ? remote.title : local.title,
    description: !base || base.description === local.description ? remote.description : local.description,
    tracks: uniqueTracks(localChanged ? [...keptLocal, ...keptRemote] : [...keptRemote, ...keptLocal]).map((track) => {
      const coverUrl = track.coverUrl ?? remoteCovers.get(track.key) ?? localCovers.get(track.key);
      return coverUrl ? { ...track, coverUrl } : track;
    }),
  };
}

export function same(a: Entity | undefined, b: Entity | undefined): boolean { return signature(a) === signature(b); }
function signature(entity: Entity | undefined): string | undefined {
  if (!entity?.value) return;
  if (entity.type === 'favorite') return `${entity.id}@${entity.value.favoritedAtMs ?? 0}`;
  if (entity.type === 'recent') return `${entity.id}@${entity.value.playedAtMs}|${entity.value.track.coverUrl ?? ''}`;
  if (entity.type === 'room-recent') return `${entity.id}@${entity.value.lastSeenAtMs}|${entity.value.name}`;
  if (entity.type === 'playlist-order') return JSON.stringify(entity.value.ids);
  if ('tracks' in entity.value) return JSON.stringify([entity.value.title, entity.value.description, entity.value.tracks.map(({ key }) => key)]);
  return JSON.stringify(entity.value);
}

export function v2Operations(pending: Pending[]): Record<string, unknown>[] {
  return pending.map(({ id, baseVersion, entity }) => {
    let payload: object = entity.value ?? {};
    if (entity.type === 'favorite' && entity.value) {
      const { lxBinding: _binding, ...track } = entity.value.track;
      payload = { track, ...(entity.value.favoritedAtMs && { favoritedAtMs: entity.value.favoritedAtMs }) };
    } else if (entity.type === 'recent' && entity.value) {
      const { lxBinding: _binding, ...track } = entity.value.track;
      payload = { track, playedAt: new Date(entity.value.playedAtMs).toISOString() };
    } else if (entity.type === 'room-recent' && entity.value) {
      payload = { roomId: entity.value.roomId, name: entity.value.name, lastSeenAt: new Date(entity.value.lastSeenAtMs).toISOString() };
    } else if (entity.type === 'library-playlist' && entity.value) {
      const { title, description, origins = ['local'], platform, coverUrl, createdAtMs, tracks } = entity.value;
      payload = { id: entity.id, title, description, origins, ...(platform && { platform }), ...(coverUrl && { coverUrl }),
        ...(createdAtMs && { createdAtMs }),
        tracks: tracks.map(({ lxBinding: _binding, ...track }) => track) };
    } else if (entity.type === 'playlist-order' && entity.value) {
      payload = { ids: entity.value.ids, updatedAtMs: entity.value.updatedAtMs };
    }
    if (Buffer.byteLength(JSON.stringify(payload)) > 500 * 1024) throw new HostError('UNKNOWN', '一项同步数据超过服务器的 512 KiB 限制。');
    return { operationId: id, baseVersion, entityType: entity.type, entityId: entity.id, operation: entity.value ? 'upsert' : 'delete', payload };
  });
}

export function chunks<T>(items: T[], size: (item: T) => number): T[][] {
  const batches: T[][] = [];
  let current: T[] = [];
  let length = 0;
  for (const item of items) {
    const bytes = size(item);
    if (current.length === 100 || length + bytes > 950 * 1024 && current.length) {
      batches.push(current);
      current = [];
      length = 0;
    }
    current.push(item);
    length += bytes + 1;
  }
  if (current.length) batches.push(current);
  return batches;
}

export function isVersion(value: unknown): value is number { return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0; }
function validDuration(value: unknown): value is number { return isVersion(value) && value <= 86_400_000; }
function uniqueTracks(items: TrackSnapshot[]): TrackSnapshot[] { return [...new Map(items.map((track) => [track.key, track])).values()]; }
function truncateBytes(value: string, max: number): string {
  const trimmed = value.trim();
  if (Buffer.byteLength(trimmed) <= max) return trimmed;
  let text = '';
  let length = 0;
  for (const char of trimmed) {
    length += Buffer.byteLength(char);
    if (length > max) break;
    text += char;
  }
  return text;
}
