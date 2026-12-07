import type { LyricLine } from '../../shared';

const timestamp = /\[(\d{1,3}):([0-5]?\d)(?:[.:](\d{1,3}))?\]/g;

export function parseLrc(input: string): LyricLine[] {
  const metadataOffset = Number(input.match(/\[offset:([+-]?\d{1,7})\]/i)?.[1] ?? 0);
  const lines = new Map<number, LyricLine>();
  for (const line of input.split(/\r?\n/).slice(0, 20_000)) {
    const timeTags = [...line.matchAll(timestamp)].slice(0, 32);
    const text = line.replace(timestamp, '').trim().slice(0, 4096);
    if (!text) continue;
    for (const [, minute, second, precision = ''] of timeTags) {
      const ms = Number(minute) * 60_000 + Number(second) * 1000 + Number(precision.padEnd(3, '0'));
      const startMs = Math.max(0, ms - metadataOffset);
      const previous = lines.get(startMs);
      if (!previous) lines.set(startMs, { startMs, text });
      else if (!previous.translation && previous.text !== text) previous.translation = text;
    }
  }
  const sorted = [...lines.values()].sort((a, b) => a.startMs - b.startMs);
  return sorted.map((line, index) => ({ ...line, endMs: sorted[index + 1]?.startMs }));
}
