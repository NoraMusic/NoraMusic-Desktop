import type { LyricLine, Quality, TrackSummary } from '../../shared';
import type { LyricExportFormat } from '../../shared/storageSettings';

export function downloadStem(template: string, track: TrackSummary, quality: Quality, sequence = 1): string {
  const fields: Record<string, string> = {
    t: track.title, s: track.artistText, a: track.album ?? '', u: track.key.kind === 'remote' ? track.key.trackId : track.key.fileId,
    q: quality === 'flac24bit' ? 'Hi-Res' : quality, d: String(sequence).padStart(2, '0'),
    '%': '%',
  };
  const raw = template.trim().replace(/%([tsauqd%])/g, (_, key: string) => fields[key]);
  let safe = raw.normalize('NFC').replace(/[<>:"/\\|?*\p{Cc}\p{Cf}]/gu, '_').trim().replace(/[. ]+$/g, '');
  if (!safe) safe = 'NoraMusic';
  if (/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(safe)) safe = `_${safe}`;
  while (Buffer.byteLength(safe) > 180) safe = Array.from(safe).slice(0, -1).join('');
  return safe.replace(/[. ]+$/g, '') || 'NoraMusic';
}

function lrcTime(ms: number): string {
  const value = Math.max(0, Math.round(ms));
  return `${String(Math.floor(value / 60_000)).padStart(2, '0')}:${String(Math.floor(value / 1000) % 60).padStart(2, '0')}.${String(value % 1000).padStart(3, '0')}`;
}

function xml(value: string): string {
  return value.replace(/[<>&"'\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, (char) => (
    { '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[char] ?? ''
  ));
}
const lineText = (value: string) => value.replace(/[\r\n]/g, ' ');

export function exportLyrics(format: LyricExportFormat, lines: LyricLine[]): string {
  const end = (line: LyricLine, index: number) => Math.max(line.startMs + 1, line.endMs ?? lines[index + 1]?.startMs ?? line.words?.at(-1)?.endMs ?? line.startMs + 3000);
  if (format === 'lyl') {
    return '[type:LyricifyLines]\n' + lines.map((line, index) => `[${line.startMs},${end(line, index)}]${lineText(line.text)}`).join('\n') + '\n';
  }
  if (format === 'ttml') {
    const rows = lines.map((line, index) => {
      const text = line.words?.length ? line.words.map((word) => {
        const begin = Math.max(0, word.startMs - line.startMs);
        const end = Math.max(begin + 1, word.endMs - line.startMs);
        return `<span begin="${begin}ms" end="${end}ms">${xml(word.text)}</span>`;
      }).join('') : xml(line.text);
      const translation = line.translation ? `<span ttm:role="x-translation">${xml(line.translation)}</span>` : '';
      return `<p begin="${line.startMs}ms" end="${end(line, index)}ms" xml:space="preserve">${text}${translation}</p>`;
    });
    return `<?xml version="1.0" encoding="UTF-8"?>\n<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata"><body><div>\n${rows.join('\n')}\n</div></body></tt>\n`;
  }
  return lines.flatMap((line, index) => {
    const time = `[${lrcTime(line.startMs)}]`;
    let text = lineText(line.text);
    if (format === 'spl') {
      const ending = end(line, index);
      if (line.words?.length) {
        const words = line.words;
        text = words.map((word, position) => {
          const start = word.startMs > line.startMs ? `<${lrcTime(word.startMs)}>` : '';
          const nextStart = words[position + 1]?.startMs ?? ending;
          const stop = word.endMs > word.startMs && word.endMs < nextStart ? `<${lrcTime(word.endMs)}>` : '';
          return start + lineText(word.text) + stop;
        }).join('');
      }
      text += `[${lrcTime(ending)}]`;
    }
    return [time + text, ...(line.translation ? [time + lineText(line.translation)] : [])];
  }).join('\n') + '\n';
}
