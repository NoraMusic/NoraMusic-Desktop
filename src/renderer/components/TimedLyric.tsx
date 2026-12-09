import React from 'react';
import type { LyricLine } from '../../shared';

export function TimedLyric({ line, positionMs, enabled }: { line: LyricLine; positionMs: number; enabled: boolean }) {
  if (!enabled || !line.words?.length) return <>{line.text}</>;
  return <span aria-label={line.text}>{line.words.map((word, index) => {
    const fraction = Math.min(1, Math.max(0, (positionMs - word.startMs) / Math.max(1, word.endMs - word.startMs)));
    return <span key={index} aria-hidden="true" className="timed-lyric-word" style={{ '--lyric-progress': `${fraction * 100}%` } as React.CSSProperties}>{word.text}</span>;
  })}</span>;
}
