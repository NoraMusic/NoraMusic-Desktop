import type { TrackSummary } from '../../shared';
import { isPlaceholderArtwork } from '../../shared/playlistArtwork';

export function catalogArtworkId(url: string): string | undefined {
  return /^app:\/\/noramusic\/catalog-art\/([a-f0-9]{64})$/.exec(url)?.[1];
}

export function withTrackArtwork(track: TrackSummary): TrackSummary {
  if (!hasCatalogTrackArtwork(track)) return track;
  const key = Buffer.from(track.id).toString('base64url');
  return { ...track, artwork: { kind: 'remote', url: `app://noramusic/track-art/${key}` } };
}

export function hasCatalogTrackArtwork(track: TrackSummary): boolean {
  return track.key.kind === 'remote' && (isPlaceholderArtwork(track.artwork) || Boolean(catalogArtworkId(track.artwork.url)));
}

export function artworkTrackId(path: string): string | undefined {
  const key = /^\/track-art\/([A-Za-z0-9_-]{1,2048})$/.exec(path)?.[1];
  if (!key) return;
  const bytes = Buffer.from(key, 'base64url');
  const id = bytes.toString('utf8');
  if (id.startsWith('remote:') && Buffer.from(id).toString('base64url') === key) return id;
}
