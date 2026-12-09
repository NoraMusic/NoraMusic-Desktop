import type { LyricLine } from './dto';

export function activeLyricIndex(lines: readonly LyricLine[], positionMs: number): number {
  let lo = 0;
  let hi = lines.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (lines[mid].startMs <= positionMs) lo = mid + 1;
    else hi = mid;
  }
  const line = lines[lo - 1];
  return line && (line.endMs === undefined || line.endMs > positionMs) ? lo - 1 : -1;
}
