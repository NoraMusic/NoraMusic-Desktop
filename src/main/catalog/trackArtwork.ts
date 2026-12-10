import { createHash } from 'node:crypto';
import type { ArtworkRef, TrackSummary } from '../../shared';
import { isPlaceholderArtwork } from '../../shared/playlistArtwork';
import { isLibraryPlaylistId } from '../library/playlistId';

export function catalogArtworkId(url: string): string | undefined {
  return /^app:\/\/noramusic\/catalog-art\/([a-f0-9]{64})$/.exec(url)?.[1];
}

export function withTrackArtwork(track: TrackSummary, cloudCoverUrl?: string): TrackSummary {
  if (!hasCatalogTrackArtwork(track)) return track;
  return { ...track, artwork: savedArtwork('track-art', track.id, cloudCoverUrl) };
}

export function cloudPlaylistArtwork(id: string, coverUrl: string): ArtworkRef {
  return savedArtwork('playlist-art', id, coverUrl);
}

export function hasCatalogTrackArtwork(track: TrackSummary): boolean {
  return track.key.kind === 'remote' && (isPlaceholderArtwork(track.artwork) || Boolean(catalogArtworkId(track.artwork.url)));
}

export function artworkTrackId(path: string): string | undefined {
  const id = decodeArtworkId(/^\/track-art\/([A-Za-z0-9_-]{1,2048})(?:\/[a-f0-9]{64})?$/.exec(path)?.[1]);
  if (id?.startsWith('remote:')) return id;
}

export function artworkPlaylistId(path: string): string | undefined {
  const id = decodeArtworkId(/^\/playlist-art\/([A-Za-z0-9_-]{1,171})\/[a-f0-9]{64}$/.exec(path)?.[1]);
  if (isLibraryPlaylistId(id)) return id;
}

function savedArtwork(route: string, id: string, coverUrl?: string): ArtworkRef {
  const key = Buffer.from(id).toString('base64url');
  // Change the renderer URL when a previously loaded placeholder gains a synced source.
  const revision = coverUrl ? `/${createHash('sha256').update(coverUrl).digest('hex')}` : '';
  return { kind: 'remote', url: `app://noramusic/${route}/${key}${revision}` };
}

function decodeArtworkId(key: string | undefined): string | undefined {
  if (!key) return;
  const id = Buffer.from(key, 'base64url').toString('utf8');
  if (Buffer.from(id).toString('base64url') === key) return id;
}
