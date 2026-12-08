import type { TrackSummary } from '../../shared';

export function trackGenres(tracks: readonly TrackSummary[]): string[] {
  return [...new Set(tracks.flatMap(({ genres }) => genres ?? []))];
}

export function TrackGenreFilter({ genres, selection, onSelect }: {
  genres: string[];
  selection: string;
  onSelect: (genre: string) => void;
}) {
  if (!genres.length) return null;
  return (
    <div className="chips">
      <select className="chip discover-filter-select" aria-label="按歌曲曲风筛选"
        value={selection} onChange={(event) => onSelect(event.target.value)}>
        <option value="">全部曲风</option>
        {genres.map((genre) => <option key={genre} value={genre}>{genre}</option>)}
      </select>
    </div>
  );
}
