import { expect, it } from 'vitest';
import { trackKeyToId, type LyricLine, type LyricTimeline, type TrackSummary } from '../../shared';
import { PlaybackLyrics } from '../playback/playbackLyrics';

it('keeps the current song and offset when an older plugin request finishes late', async () => {
  const pending: Array<{ signal: AbortSignal; resolve(lines: LyricLine[]): void }> = [];
  const updates: LyricTimeline[] = [];
  const lyrics = new PlaybackLyrics({
    lyrics: (key, playId, offsetMs) => ({
      trackId: key ? trackKeyToId(key) : null, playId, offsetMs, source: 'none', lines: [],
    }),
  }, {
    lyricsRevision: 1,
    getLyrics: (_track, signal) => new Promise((resolve) => pending.push({ signal, resolve })),
  }, (timeline) => updates.push(timeline));

  const first = remoteTrack('first');
  const second = remoteTrack('second');
  lyrics.select(first, 'play-first', 0);
  lyrics.select(second, 'play-second', 0);
  lyrics.setOffset(200);
  expect(pending[0].signal.aborted).toBe(true);

  const line = { startMs: 500, text: '第二首' };
  pending[1].resolve([line]);
  await Promise.resolve();
  pending[0].resolve([{ startMs: 0, text: '第一首' }]);
  await Promise.resolve();

  expect(updates).toEqual([{
    trackId: second.id, playId: 'play-second', offsetMs: 200, source: 'provider', lines: [line],
  }]);
  expect(lyrics.setOffset(0).lines).toEqual([line]);
});

function remoteTrack(trackId: string): TrackSummary {
  const key = { kind: 'remote', platform: 'sample', trackId } as const;
  return {
    key, id: trackKeyToId(key), title: trackId, artists: [], artistText: '', durationMs: null,
    artwork: { kind: 'asset', url: 'app://noramusic/placeholder.svg' },
  };
}
