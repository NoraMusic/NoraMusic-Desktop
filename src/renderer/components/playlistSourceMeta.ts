import type { PlaylistSummary, TrackSummary } from '../../shared';

export interface ImportedPlaylistMeta {
  platformKey: string;
  shortLabel: string;
  fullLabel: string;
  badgeLabel: string;
  glyph: string;
  color: string;
  syncTimeLabel: string | null;
}

interface PlatformInfo {
  platformKey: string;
  shortLabel: string;
  fullLabel: string;
  badgeLabel: string;
  glyph: string;
  color: string;
}

const PLATFORM_MAP: Record<string, PlatformInfo> = {
  wy: {
    platformKey: 'wy',
    shortLabel: '网易云',
    fullLabel: '网易云音乐',
    badgeLabel: '网易云导入',
    glyph: '网',
    color: '#EC4141',
  },
  tx: {
    platformKey: 'tx',
    shortLabel: 'QQ音乐',
    fullLabel: 'QQ音乐',
    badgeLabel: 'QQ音乐导入',
    glyph: 'Q',
    color: '#31C27C',
  },
  kg: {
    platformKey: 'kg',
    shortLabel: '酷狗',
    fullLabel: '酷狗音乐',
    badgeLabel: '酷狗导入',
    glyph: '酷',
    color: '#2E6BE6',
  },
  kw: {
    platformKey: 'kw',
    shortLabel: '酷我',
    fullLabel: '酷我音乐',
    badgeLabel: '酷我导入',
    glyph: '我',
    color: '#F5B800',
  },
  mg: {
    platformKey: 'mg',
    shortLabel: '咪咕',
    fullLabel: '咪咕音乐',
    badgeLabel: '咪咕导入',
    glyph: '咪',
    color: '#E60026',
  },
  qs: {
    platformKey: 'qs',
    shortLabel: '汽水',
    fullLabel: '汽水音乐',
    badgeLabel: '汽水导入',
    glyph: '汽',
    color: '#00D1B2',
  },
};

function matchPlatformFromText(text: string): PlatformInfo | null {
  const lower = text.toLowerCase();
  if (lower.includes('wy') || lower.includes('ncm') || lower.includes('netease') || text.includes('网易')) {
    return PLATFORM_MAP.wy;
  }
  if (lower.includes('tx') || lower.includes('qq') || lower.includes('tencent')) {
    return PLATFORM_MAP.tx;
  }
  if (lower.includes('kg') || lower.includes('kugou') || text.includes('酷狗')) {
    return PLATFORM_MAP.kg;
  }
  if (lower.includes('kw') || lower.includes('kuwo') || text.includes('酷我')) {
    return PLATFORM_MAP.kw;
  }
  if (lower.includes('mg') || lower.includes('migu') || text.includes('咪咕')) {
    return PLATFORM_MAP.mg;
  }
  if (lower.includes('qs') || lower.includes('qishui') || text.includes('汽水')) {
    return PLATFORM_MAP.qs;
  }
  return null;
}

export function formatSyncTimeLabel(timestampMs?: number): string | null {
  if (!timestampMs || !Number.isFinite(timestampMs) || timestampMs <= 0) return null;
  const date = new Date(timestampMs);
  if (Number.isNaN(date.getTime())) return null;
  const now = new Date();
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const isSameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (isSameDay) return `今天 ${hh}:${mm}`;
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const isYesterday =
    date.getFullYear() === yesterday.getFullYear() &&
    date.getMonth() === yesterday.getMonth() &&
    date.getDate() === yesterday.getDate();
  if (isYesterday) return `昨天 ${hh}:${mm}`;
  return `${date.getMonth() + 1}月${date.getDate()}日 ${hh}:${mm}`;
}

function inferDominantRemotePlatform(playlist: PlaylistSummary, tracks?: TrackSummary[]): {
  platform: PlatformInfo | null;
  ratio: number;
  count: number;
} {
  const counts = new Map<string, number>();
  let total = 0;

  if (playlist.trackIds.length > 0) {
    for (const id of playlist.trackIds) {
      total += 1;
      if (id.startsWith('remote:')) {
        const parts = id.split(':');
        const plat = parts[1]?.toLowerCase();
        if (plat && PLATFORM_MAP[plat]) {
          counts.set(plat, (counts.get(plat) ?? 0) + 1);
        }
      }
    }
  } else if (tracks && tracks.length > 0) {
    for (const track of tracks) {
      total += 1;
      if (track.key.kind === 'remote') {
        const plat = track.key.platform.toLowerCase();
        if (PLATFORM_MAP[plat]) {
          counts.set(plat, (counts.get(plat) ?? 0) + 1);
        }
      }
    }
  }

  if (total === 0 || counts.size === 0) return { platform: null, ratio: 0, count: 0 };

  let bestPlat = '';
  let bestCount = 0;
  for (const [plat, c] of counts.entries()) {
    if (c > bestCount) {
      bestPlat = plat;
      bestCount = c;
    }
  }
  return {
    platform: PLATFORM_MAP[bestPlat] ?? null,
    ratio: bestCount / total,
    count: bestCount,
  };
}

/**
 * UI-only presentation helper to identify externally imported playlists
 * without changing any backend protocol or library schema.
 */
export function getImportedPlaylistMeta(
  playlist: PlaylistSummary,
  tracks?: TrackSummary[]
): ImportedPlaylistMeta | null {
  if (!playlist.custom || playlist.systemFavorites) return null;

  const syncTimeLabel = formatSyncTimeLabel(playlist.createdAtMs);

  // 1. Explicit providerId or curator/subtitle/description signal
  if (playlist.providerId) {
    const plat = matchPlatformFromText(playlist.providerId);
    if (plat) return { ...plat, syncTimeLabel };
  }

  const metaText = `${playlist.curator || ''} ${playlist.subtitle || ''} ${playlist.description || ''}`.trim();
  if (metaText && /导入|外部/.test(metaText)) {
    const plat = matchPlatformFromText(metaText) ?? inferDominantRemotePlatform(playlist, tracks).platform;
    if (plat) return { ...plat, syncTimeLabel };
    return {
      platformKey: 'external',
      shortLabel: '外部导入',
      fullLabel: '外部歌单',
      badgeLabel: '外部导入',
      glyph: '外',
      color: '#71717A',
      syncTimeLabel,
    };
  }

  // 2. Structural heuristic for playlists imported from a single external platform
  const { platform, ratio, count } = inferDominantRemotePlatform(playlist, tracks);
  if (!platform) return null;

  const totalCount = Math.max(playlist.trackCount, playlist.trackIds.length, tracks?.length ?? 0);
  const looksLikeImportedFavorites = /^(我喜欢|我喜欢的音乐|.+喜欢的音乐)$/.test(playlist.name.trim());
  const isLargeSinglePlatformCollection = totalCount >= 20 && count >= 15 && ratio >= 0.85;

  if (isLargeSinglePlatformCollection || (looksLikeImportedFavorites && totalCount >= 1 && ratio >= 0.85)) {
    return { ...platform, syncTimeLabel };
  }

  return null;
}
