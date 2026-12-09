import { basename, dirname, extname, isAbsolute, resolve, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { TrackSummary } from '../../shared';
import { HostError } from '../runtime/hostError';
import { readUserText } from '../settings/audioSettingsService';

interface Entry { id?: string; path?: string; title?: string; artist?: string }

export async function readQueueImport(path: string): Promise<Entry[]> {
  const data = await readUserText(path, 2 * 1024 * 1024);
  return parseQueueImport(data, path);
}

export function parseQueueImport(data: string, path: string): Entry[] {
  if (/\.json$/i.test(path)) {
    let value: unknown;
    try { value = JSON.parse(data); } catch { throw new HostError('UNKNOWN', '歌单 JSON 格式不正确。'); }
    const rows = Array.isArray(value) ? value : (value as { tracks?: unknown } | null)?.tracks;
    if (!Array.isArray(rows)) throw new HostError('UNKNOWN', '歌单缺少曲目列表。');
    return rows.slice(0, 2000).map((item): Entry => {
      if (typeof item === 'string') return { id: item };
      if (!item || typeof item !== 'object') return {};
      const track = item.track ?? item;
      const string = (field: unknown) => typeof field === 'string' ? field.slice(0, 4096) : undefined;
      const key = track.key ?? track.trackKey;
      const remote = key?.kind === 'remote' && typeof key.trackId === 'string' && typeof key.platform === 'string'
        ? `remote:${key.platform}:${key.trackId}` : undefined;
      const local = key?.kind === 'local' && typeof key.fileId === 'string' ? `local:${key.fileId}` : undefined;
      return { id: string(track.id) ?? remote ?? local, path: string(track.path), title: string(track.title), artist: string(track.artistText ?? track.artist) };
    });
  }
  const entries: Entry[] = [];
  let caption = '';
  for (const raw of data.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('#EXTINF:')) { caption = line.slice(line.indexOf(',') + 1); continue; }
    if (!line || line.startsWith('#')) continue;
    let location: string | undefined;
    try {
      location = line.startsWith('file://') ? fileURLToPath(line)
        : isAbsolute(line) || win32.isAbsolute(line) ? line
        : /^[\w+.-]+:/.test(line) ? undefined : resolve(dirname(path), line.replace(/\\/g, '/'));
    } catch { /* An invalid local path may still match the EXTINF metadata. */ }
    const separator = caption.indexOf(' - ');
    const title = separator === -1 ? caption : caption.slice(separator + 3);
    entries.push({ path: location, title: title || (location && basename(location, extname(location))), artist: separator === -1 ? undefined : caption.slice(0, separator) });
    caption = '';
    if (entries.length >= 2000) break;
  }
  return entries;
}

export function matchQueue(entries: Entry[], known: { track: TrackSummary; path?: string }[]): TrackSummary[] {
  const byId = new Map<string, TrackSummary>();
  const byPath = new Map<string, TrackSummary>();
  const byTitle = new Map<string, TrackSummary | null>();
  const byArtistAndTitle = new Map<string, TrackSummary | null>();
  const text = (value: string) => value.normalize('NFKC').trim().toLowerCase();
  const canonicalPath = (value: string) => process.platform === 'win32' ? win32.normalize(value).toLowerCase() : value;
  const add = (map: Map<string, TrackSummary | null>, key: string, track: TrackSummary) => {
    map.set(key, map.has(key) ? null : track);
  };
  for (const { track, path } of known) {
    if (track.localFileMissing) continue;
    byId.set(track.id, track);
    if (path) byPath.set(canonicalPath(path), track);
    add(byTitle, text(track.title), track);
    add(byArtistAndTitle, JSON.stringify([text(track.title), text(track.artistText)]), track);
  }
  const matches: TrackSummary[] = [];
  for (const entry of entries) {
    const exact = (entry.id && byId.get(entry.id)) || (entry.path && byPath.get(canonicalPath(entry.path)));
    const track = exact || (entry.title && (entry.artist
      ? byArtistAndTitle.get(JSON.stringify([text(entry.title), text(entry.artist)]))
      : byTitle.get(text(entry.title))));
    if (track) matches.push(track);
  }
  return matches;
}
