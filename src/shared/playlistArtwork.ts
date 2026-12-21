import type { ArtworkRef, PlaylistSummary } from './dto';

export const NO_ARTWORK = { kind: 'asset', url: 'app://noramusic/placeholder.svg' } as const;

export type ArtworkSize = 'card' | 'large';

// The renderer only chooses a display size. Source URLs stay in the host.
export function sizedArtworkUrl(url: string, size?: ArtworkSize): string {
  return size && /^app:\/\/noramusic\/(?:catalog|track|playlist)-art\/[^?#]+$/.test(url)
    ? `${url}?size=${size}` : url;
}

export function isPlaceholderArtwork(artwork: ArtworkRef): boolean {
  return artwork.url === NO_ARTWORK.url || (artwork.kind === 'asset' && artwork.url === '/placeholder.svg');
}

export function updatePlaylistTracks(
  playlist: PlaylistSummary,
  trackIds: string[],
  findArtwork: (id: string) => ArtworkRef | undefined,
  placeholder: ArtworkRef = NO_ARTWORK,
): PlaylistSummary {
  const next = { ...playlist, trackIds, trackCount: trackIds.length, subtitle: `${trackIds.length} 首歌曲` };
  const isPlaceholder = (art: ArtworkRef) => art.url === placeholder.url || isPlaceholderArtwork(art);
  if (next.customArtwork || (!isPlaceholder(next.artwork) && !next.artworkTrackId)) return next;

  for (const id of trackIds) {
    const artwork = findArtwork(id);
    if (artwork?.url && !isPlaceholder(artwork)) return { ...next, artwork, artworkTrackId: id };
  }
  return { ...next, artwork: placeholder, artworkTrackId: undefined };
}
