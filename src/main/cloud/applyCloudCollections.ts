import type { StorageEntry } from '../library/storage';
import { NO_ARTWORK, type CloudCollectionChanges, type LibraryService } from '../library/libraryService';
import { cloudTrack, isSubscription, legacyLocalId, libraryTrack, same, type Baseline, type EntityMap, type Row, type TrackSnapshot } from './cloudEntities';

export function applyCloudCollections(library: LibraryService, start: EntityMap, current: EntityMap, remote: EntityMap<Row>,
  baseline: EntityMap<Baseline>, save: (baseline: Baseline[]) => StorageEntry): CloudCollectionChanges {
  const tracks: CloudCollectionChanges['tracks'] = [];
  const favorites: CloudCollectionChanges['favorites'] = [];
  const playlists: CloudCollectionChanges['playlists'] = [];
  let playlistOrder: CloudCollectionChanges['playlistOrder'];
  const mirror: Baseline[] = [];
  const importTrack = (snapshot: TrackSnapshot): string => {
    const item = cloudTrack(snapshot);
    tracks.push(item);
    return item.track.id;
  };
  for (const [key, row] of remote) {
    const before = start.get(key);
    const latest = current.get(key);
    if (isSubscription(row.type) || row.type === 'recent' || row.type === 'room-recent') {
      mirror.push({ row, local: before });
      continue;
    }
    if (!same(before, latest)) {
      // A user edit landed during the request. Retain their local edit and compare it to this baseline on the next run.
      mirror.push({ row, local: before });
      continue;
    }
    mirror.push({ row, local: row.value ? row : undefined });
    const changed = !same(latest, row);
    if (row.type === 'favorite') {
      if (row.value) {
        const id = importTrack(row.value.track);
        if (changed) favorites.push({ id, present: true, favoritedAtMs: row.value.favoritedAtMs });
      } else if (changed && latest?.type === 'favorite' && latest.value) {
        favorites.push({ id: libraryTrack(latest.value.track).id, present: false });
      }
    } else if (row.type === 'library-playlist' || row.type === 'legacy-playlist') {
      const id = row.type === 'legacy-playlist' ? legacyLocalId(row.id) : row.id;
      if (!row.value) { if (changed) playlists.push({ id }); continue; }
      const ids = row.value.tracks.map(importTrack);
      const previous = library.cloudPlaylist(id);
      if (!changed && row.value.coverUrl === previous?.cloudArtworkUrl && row.value.platform === previous?.cloudArtworkPlatform) continue;
      // Keep this device's tracks and insert them at their prior positions when possible.
      previous?.trackIds.forEach((trackId, index) => { if (trackId.startsWith('local:')) ids.splice(index, 0, trackId); });
      playlists.push({ id, value: {
        ...previous,
        id, name: row.value.title, description: row.value.description, artwork: previous?.artwork ?? NO_ARTWORK,
        cloudArtworkUrl: row.value.coverUrl, cloudArtworkPlatform: row.value.platform,
        createdAtMs: previous?.createdAtMs ?? row.value.createdAtMs ?? Date.now(),
        curator: previous?.curator ?? '云同步', custom: true, trackIds: ids, trackCount: ids.length, subtitle: `${ids.length} 首歌曲`,
      } });
    } else if (row.type === 'playlist-order') {
      if (row.value && changed) playlistOrder = row.value;
    }
  }
  // Preserve a paused category's baseline and outbox even when it wasn't read this run.
  for (const [key, entry] of baseline) if (!remote.has(key)) mirror.push(entry);
  return { tracks, favorites, playlists, ...(playlistOrder && { playlistOrder }), storage: save(mirror) };
}
