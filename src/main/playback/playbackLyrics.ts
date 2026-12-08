import type { LyricTimeline, TrackSummary } from '../../shared';
import type { CatalogService } from '../catalog/catalogService';
import type { LibraryService } from '../library/libraryService';

export class PlaybackLyrics {
  private track?: TrackSummary;
  private timeline: LyricTimeline;
  private request?: AbortController;
  private attemptedRevision?: number;
  private closed = false;

  constructor(
    private readonly library: Pick<LibraryService, 'lyrics'>,
    private readonly catalog: Pick<CatalogService, 'getLyrics' | 'lyricsRevision'>,
    private readonly changed: (timeline: LyricTimeline) => void,
  ) {
    this.timeline = library.lyrics(undefined, null, 0);
  }

  select(track: TrackSummary | null, playId: string | null, offsetMs: number): LyricTimeline {
    this.request?.abort();
    this.track = track ?? undefined;
    this.timeline = this.library.lyrics(track?.key, playId, offsetMs);
    this.attemptedRevision = undefined;
    this.refresh();
    return this.timeline;
  }

  setOffset(offsetMs: number): LyricTimeline {
    this.timeline = this.track?.key.kind === 'local'
      ? this.library.lyrics(this.track.key, this.timeline.playId, offsetMs)
      : { ...this.timeline, offsetMs };
    return this.timeline;
  }

  refresh(): void {
    const { track } = this;
    if (this.closed || track?.key.kind !== 'remote' || !this.timeline.playId || this.timeline.lines.length) return;
    const revision = this.catalog.lyricsRevision;
    if (this.attemptedRevision === revision) return;
    this.attemptedRevision = revision;
    this.request?.abort();
    const request = new AbortController();
    this.request = request;
    void this.catalog.getLyrics(track, request.signal).then((lines) => {
      if (request.signal.aborted || !lines.length) return;
      this.timeline = { ...this.timeline, source: 'provider', lines };
      this.changed(this.timeline);
    }).catch(() => {}).finally(() => {
      if (this.request === request) this.request = undefined;
    });
  }

  close(): void {
    this.closed = true;
    this.request?.abort();
  }
}
