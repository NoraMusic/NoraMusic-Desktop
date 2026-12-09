import type { LyricLine, LyricWord } from '../../shared';

const timestamp = /\[(\d{1,3}):([0-5]?\d)(?:[.:](\d{1,6}))?\]/g;
const wordTimestamp = /<(\d{1,3}):([0-5]?\d)(?:[.:](\d{1,6}))?>/g;
const durationLine = /^\[(\d{1,9}),(\d{1,9})\](.*)$/;
const qrcTextFirst = /([^()]+?)\((\d{1,9}),(\d{1,7})\)/g;
const yrcWord = /\((\d{1,9}),(\d{1,7})(?:,\d{1,4})?\)([^()]*)/g;
const krcWord = /<(\d{1,9}),(\d{1,7}),\d{1,4}>([^<]*)/g;

const time = (minute: string, second: string, precision = '') => Number(minute) * 60_000 + Number(second) * 1000 + Number(precision.slice(0, 3).padEnd(3, '0'));

export function parseLrc(input: string): LyricLine[] {
  const metadataOffset = Number(input.match(/\[offset:\s*([+-]?\d{1,7})\]/i)?.[1] ?? 0);
  const isLyricifyLines = /^\s*\[type:LyricifyLines\]\s*$/im.test(input);
  const adjusted = (ms: number) => Math.max(0, ms - metadataOffset);
  const lines = new Map<number, LyricLine>();
  const standaloneEnds = new Set<number>();
  const add = (line: LyricLine) => {
    if (!line.text.trim()) return;
    const previous = lines.get(line.startMs);
    if (!previous) lines.set(line.startMs, line);
    else if (line.words && !previous.words) lines.set(line.startMs, { ...line, translation: previous.text !== line.text ? previous.text : previous.translation });
    else if (!previous.translation && previous.text !== line.text) previous.translation = line.text;
  };
  for (const raw of input.split(/\r?\n/, 20_000)) {
    const line = raw.trim().slice(0, 8192);
    const duration = durationLine.exec(line);
    if (duration) {
      const [, start, durationOrEnd, content] = duration;
      const base = Number(start);
      if (isLyricifyLines) {
        const startMs = adjusted(base);
        add({ startMs, endMs: Math.max(startMs + 1, adjusted(Number(durationOrEnd))), text: content });
        continue;
      }
      let words: LyricWord[];
      if (content.startsWith('<')) {
        words = Array.from(content.matchAll(krcWord), ([, offset, span, text]) => ({ text, startMs: adjusted(base + Number(offset)), endMs: adjusted(base + Number(offset) + Number(span)) }));
      } else if (content.startsWith('(')) {
        words = Array.from(content.matchAll(yrcWord), ([, wordStart, span, text]) => ({ text, startMs: adjusted(Number(wordStart)), endMs: adjusted(Number(wordStart) + Number(span)) }));
      } else {
        words = Array.from(content.matchAll(qrcTextFirst), ([, text, wordStart, span]) => ({ text, startMs: adjusted(Number(wordStart)), endMs: adjusted(Number(wordStart) + Number(span)) }));
      }
      words = words.filter((word) => word.text).slice(0, 256);
      const startMs = adjusted(base);
      add({ startMs, endMs: Math.max(startMs + 1, adjusted(base + Number(durationOrEnd))), text: words.length ? words.map(({ text }) => text).join('') : content, ...(words.length && { words }) });
      continue;
    }
    const timeTags: RegExpExecArray[] = [];
    let opening = 0;
    for (const tag of line.matchAll(timestamp)) {
      if (timeTags.length >= 32 || line.slice(opening, tag.index).trim()) break;
      timeTags.push(tag);
      opening += tag[0].length;
    }
    if (!timeTags.length) continue;
    const content = line.slice(opening).replace(timestamp, (match) => `<${match.slice(1, -1)}>`);
    if (!content.trim()) {
      for (const [, minute, second, precision] of timeTags) standaloneEnds.add(adjusted(time(minute, second, precision)));
      continue;
    }
    const text = content.replace(wordTimestamp, '').trim().slice(0, 4096);
    const tags = [...content.matchAll(wordTimestamp)].slice(0, 256);
    const last = tags.at(-1);
    const hasEnd = last && last.index + last[0].length === content.length;
    for (const [, minute, second, precision] of timeTags) {
      const ms = time(minute, second, precision);
      const shift = ms - time(timeTags[0][1], timeTags[0][2], timeTags[0][3]);
      const startMs = adjusted(ms);
      const words: LyricWord[] = [];
      if (tags.length) {
        const prefix = content.slice(0, tags[0].index);
        if (prefix.trim()) words.push({ text: prefix, startMs, endMs: adjusted(time(tags[0][1], tags[0][2], tags[0][3]) + shift) });
        for (let index = 0; index < tags.length; index++) {
          const tag = tags[index];
          const next = tags[index + 1];
          const part = content.slice(tag.index + tag[0].length, next?.index);
          const start = adjusted(time(tag[1], tag[2], tag[3]) + shift);
          if (part) words.push({ text: part, startMs: start, endMs: next ? adjusted(time(next[1], next[2], next[3]) + shift) : start });
        }
      }
      const endMs = hasEnd ? adjusted(time(last[1], last[2], last[3]) + shift) : undefined;
      add({ startMs, text, ...(endMs !== undefined && endMs > startMs && { endMs }), ...(words.length && { words }) });
    }
  }
  const sorted = [...lines.values()].sort((a, b) => a.startMs - b.startMs);
  const cuts = [...standaloneEnds].sort((a, b) => a - b);
  let cut = 0;
  return sorted.map((line, index) => {
    while (cut < cuts.length && cuts[cut] <= line.startMs) cut++;
    const next = sorted[index + 1]?.startMs;
    const boundary = cut < cuts.length ? Math.min(cuts[cut], next ?? Infinity) : next;
    const endMs = line.endMs ?? boundary;
    const words = line.words?.map((word) => ({ ...word, endMs: word.endMs > word.startMs ? word.endMs : Math.max(word.startMs + 100, endMs ?? word.startMs + 600) }));
    return { ...line, endMs, ...(words && { words }) };
  });
}
