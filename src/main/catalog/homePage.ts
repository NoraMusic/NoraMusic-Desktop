import type { ArtworkRef, HomeActionDTO, HomeFilterDTO, HomeNodeDTO, HomePageDTO, PlaylistSummary, RankPreviewTrack, TrackSummary } from '../../shared';
import { enumValue, HostError, integer, record, text } from '../runtime/hostError';

interface HomeMedia {
  artwork(value: unknown, lookup?: unknown, lookupOrigins?: unknown, jsonLookup?: unknown): ArtworkRef;
  track(value: unknown): TrackSummary;
  playlist(value: unknown): PlaylistSummary;
  playlistId(value: unknown): string;
  previewTracks(value: unknown, playlistId: string): RankPreviewTrack[];
}

const sizes = ['small', 'medium', 'large'] as const;
const MAX_NODES = 120;
const MAX_DEPTH = 8;

export function homePageId(value: unknown): string {
  const id = text(value);
  if (!/^[a-zA-Z0-9._:-]+$/.test(id)) {
    throw new HostError('UNKNOWN', '曲库页面 ID 无效。');
  }
  return id;
}

export function projectHome(value: unknown, media: HomeMedia): HomePageDTO {
  let remaining = MAX_NODES;

  function action(value: unknown): HomeActionDTO {
    const row = record(value);
    switch (row.type) {
      case 'openPage': return {
        type: 'openPage', pageId: homePageId(row.pageId),
        selection: row.selection == null ? undefined : text(row.selection, 256),
      };
      case 'openPlaylist': return { type: 'openPlaylist', playlistId: media.playlistId(row.playlistId) };
      case 'playPlaylist': return { type: 'playPlaylist', playlistId: media.playlistId(row.playlistId), shuffle: row.shuffle === true };
      case 'playTrack': return { type: 'playTrack', key: media.track(row.track).key };
      default: throw invalidHome();
    }
  }

  function list(values: unknown, depth: number): HomeNodeDTO[] {
    if (!Array.isArray(values) || depth > MAX_DEPTH || values.length > remaining) throw invalidHome();
    const ids = new Set<string>();
    const nodes: HomeNodeDTO[] = [];
    for (const value of values) {
      if (--remaining < 0) throw invalidHome();
      const row = record(value);
      const id = text(row.id);
      if (ids.has(id)) throw invalidHome();
      ids.add(id);
      switch (row.type) {
        case 'group': {
          const layout = enumValue(row.layout, ['stack', 'row', 'grid'] as const);
          const children = list(row.children, depth + 1);
          const columns = layout === 'grid' && row.columns !== undefined ? integer(row.columns, 1, 6) : undefined;
          const presentation = row.presentation === 'artwork-card' || row.presentation === 'artwork-header' ? row.presentation : undefined;
          nodes.push({ type: 'group', id, layout, columns, children, filter: readFilter(row.filter, children), presentation });
          break;
        }
        case 'section': {
          const link = row.link === undefined ? undefined : record(row.link);
          nodes.push({
            type: 'section', id, title: optional(row.title, 160), subtitle: optional(row.subtitle, 500),
            link: link && { label: text(link.label, 120), action: action(link.action) },
            children: list(row.children, depth + 1),
          });
          break;
        }
        case 'text':
          nodes.push({
            type: 'text', id, text: text(row.text, 2000),
            size: enumValue(row.size ?? 'medium', sizes),
            tone: enumValue(row.tone ?? 'default', ['default', 'muted', 'accent'] as const),
          });
          break;
        case 'spacer':
          nodes.push({ type: 'spacer', id, size: enumValue(row.size ?? 'medium', sizes) });
          break;
        case 'image':
          nodes.push({
            type: 'image', id, artwork: media.artwork(row.artworkUrl, row.artworkLookupUrl, row.artworkLookupOrigins, row.artworkLookupJson),
            alt: row.action === undefined ? optional(row.alt, 256) ?? '' : text(row.alt, 256),
            shape: row.shape === 'circle' ? 'circle' : undefined,
            ratio: enumValue(row.ratio ?? 'square', ['square', 'wide', 'portrait'] as const),
            action: row.action === undefined ? undefined : action(row.action),
          });
          break;
        case 'track':
          nodes.push({ type: 'track', id, track: media.track(row.track), style: enumValue(row.style ?? 'row', ['row', 'card'] as const) });
          break;
        case 'playlist': {
          const playlist = media.playlist(row.playlist);
          const style = enumValue(row.style ?? 'cover', ['cover', 'feature', 'preview'] as const);
          nodes.push({
            type: 'playlist', id, playlist, style,
            previewTracks: style === 'preview' ? media.previewTracks(record(row.playlist).previewTracks, playlist.id) : [],
          });
          break;
        }
        case 'feed':
          nodes.push({
            type: 'feed', id, pageId: homePageId(row.pageId),
            selection: row.selection == null ? undefined : text(row.selection, 256), label: optional(row.label, 80),
          });
          break;
        case 'choices': {
          if (!Array.isArray(row.options) || row.options.length > 256) throw invalidHome();
          const seen = new Set<string>();
          const options = row.options.map((value) => {
            const option = record(value);
            const id = text(option.id, 256);
            const link = action(option.action);
            if (seen.has(id) || link.type !== 'openPage') throw invalidHome();
            seen.add(id);
            return { id, label: text(option.label, 80), group: optional(option.group, 80), action: link };
          });
          const selected = text(row.selected, 256);
          if (!seen.has(selected)) throw invalidHome();
          const shortcuts = row.shortcuts === undefined ? 8 : integer(row.shortcuts, 0, 12);
          nodes.push({ type: 'choices', id, label: text(row.label, 80), selected, shortcuts, options });
          break;
        }
        case 'button':
          nodes.push({ type: 'button', id, label: text(row.label, 120), action: action(row.action) });
          break;
        default:
          // Newer plugins can add optional layout nodes without losing the rest of the page.
          break;
      }
    }
    return nodes;
  }

  try {
    const page = record(value);
    return {
      title: optional(page.title, 160),
      nodes: list(page.nodes, 0),
      nextCursor: page.nextCursor == null ? null : text(page.nextCursor, 2048),
    };
  } catch {
    throw invalidHome();
  }
}

function readFilter(value: unknown, children: HomeNodeDTO[]): HomeFilterDTO | undefined {
  if (value === undefined) return;
  const filter = record(value);
  if (!Array.isArray(filter.options) || filter.options.length > 32) throw invalidHome();
  const childIds = new Set(children.map(({ id }) => id));
  const optionIds = new Set<string>();
  const options = filter.options.map((value) => {
    const row = record(value);
    const id = text(row.id);
    if (optionIds.has(id) || !Array.isArray(row.show) || row.show.length > MAX_NODES) throw invalidHome();
    optionIds.add(id);
    const show = row.show.filter((id): id is string => typeof id === 'string' && childIds.has(id));
    return { id, label: text(row.label, 80), show };
  });
  return options.length ? { label: text(filter.label, 80), options } : undefined;
}

function optional(value: unknown, limit: number): string | undefined {
  return typeof value === 'string' && value.length <= limit ? value.trim() || undefined : undefined;
}

function invalidHome(): HostError {
  return new HostError('UNKNOWN', '曲库返回了无效的主页内容。');
}
