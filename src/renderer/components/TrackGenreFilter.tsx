import React from 'react';
import type { TrackSummary } from '../../shared';
import { useUI } from '../state/UIContext';
import { ChevDownIcon } from './Icons';

export function trackGenres(tracks: readonly TrackSummary[]): string[] {
  return [...new Set(tracks.flatMap(({ genres }) => genres ?? []))];
}

export function TrackGenreFilter({
  genres,
  selection,
  onSelect,
}: {
  genres: string[];
  selection: string;
  onSelect: (genre: string) => void;
}) {
  const ui = useUI();
  if (!genres.length) return null;

  const inlineGenres = genres.length <= 5 ? genres : genres.slice(0, 4);
  const overflowGenres = genres.length <= 5 ? [] : genres.slice(4);
  const overflowSelected = overflowGenres.includes(selection);

  return (
    <div className="pl-genre-pills" role="tablist" aria-label="按歌曲曲风筛选">
      <button
        type="button"
        role="tab"
        aria-selected={selection === ''}
        className={`pl-genre-pill ${selection === '' ? 'active' : ''}`}
        onClick={() => onSelect('')}
      >
        全部曲风
      </button>
      {inlineGenres.map((genre) => (
        <button
          key={genre}
          type="button"
          role="tab"
          aria-selected={selection === genre}
          className={`pl-genre-pill ${selection === genre ? 'active' : ''}`}
          onClick={() => onSelect(selection === genre ? '' : genre)}
        >
          {genre}
        </button>
      ))}
      {overflowGenres.length > 0 && (
        <button
          type="button"
          className={`pl-genre-pill pl-genre-more ${overflowSelected ? 'active' : ''}`}
          onClick={(e) => {
            e.stopPropagation();
            ui.openSelectMenu(
              e.currentTarget,
              [
                { value: '', label: '全部曲风' },
                ...overflowGenres.map((g) => ({ value: g, label: g })),
              ],
              selection,
              onSelect
            );
          }}
        >
          <span>{overflowSelected ? selection : `更多 (${overflowGenres.length})`}</span>
          <ChevDownIcon size={11} />
        </button>
      )}
    </div>
  );
}
