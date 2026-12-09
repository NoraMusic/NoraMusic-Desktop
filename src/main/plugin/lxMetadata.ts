import { basename, extname } from 'node:path';
import type { PluginImportPreflight, Quality } from '../../shared';
import { HostError } from '../runtime/hostError';
import { sha256 } from './artifact';

export const QUALITIES = ['flac24bit', 'flac', '320k', '128k'] as const satisfies readonly Quality[];
const PLATFORMS = new Set(['kw', 'kg', 'tx', 'wy', 'mg', 'qs']);
const FILE_HASH = /^[a-f0-9]{32}$/i;

interface LxArtifact {
  kind: 'lx';
  script: string;
  dto: NonNullable<PluginImportPreflight['sourceDraft']>;
}

export function inspectLx(bytes: Buffer, fileName: string): LxArtifact | { kind: 'ceru' | 'unknown' } {
  let script: string;
  try { script = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { return { kind: 'unknown' }; }
  if (/\b(?:exports\s*\.\s*manifest|module\s*\.\s*exports\s*\.\s*manifest)\s*=/.test(script)) return { kind: 'ceru' };
  const isLxScript =
    /\blx\s*\.\s*(?:on|send|EVENT_NAMES)\b/.test(script) ||
    (/(?:globalThis|window)\s*\.\s*lx\b|(?:\bconst|\blet|\bvar)\s*\{[^}]*\b(?:EVENT_NAMES|on|send)\b[^}]*\}\s*=\s*(?:(?:globalThis|window)\s*\.\s*)?lx\b/.test(script) &&
      /\bEVENT_NAMES\b/.test(script));
  if (!isLxScript) return { kind: 'unknown' };
  const header = /^\s*\/\*[*!]?([\s\S]{0,8000}?)\*\//.exec(script)?.[1] ?? '';
  const read = (tag: string, max: number) => new RegExp(`(?:^|\\n)\\s*\\*?\\s*@${tag}\\s+([^\\r\\n]+)`, 'i')
    .exec(header)?.[1].trim().slice(0, max);
  return {
    kind: 'lx', script,
    dto: {
      name: read('name', 120) ?? (basename(fileName, extname(fileName)).slice(0, 120) || 'LX 音源'),
      version: read('version', 80) ?? '未标注',
      author: read('author', 120) ?? '未标注',
      description: read('description', 1000) ?? '',
      scriptDigest: sha256(bytes), pendingOrigins: [], platforms: [], qualities: [],
    },
  };
}

export function readHandshake(value: unknown): Map<string, Quality[]> {
  const result = new Map<string, Quality[]>();
  if (isRecord(value) && isRecord(value.sources)) {
    for (const [platform, raw] of Object.entries(value.sources)) {
      if (!PLATFORMS.has(platform) || !isRecord(raw) || raw.type !== 'music'
        || !Array.isArray(raw.actions) || !raw.actions.includes('musicUrl') || !Array.isArray(raw.qualitys)) continue;
      const qualities = QUALITIES.filter((quality) => (raw.qualitys as unknown[]).includes(quality));
      if (qualities.length) result.set(platform, qualities);
    }
  }
  if (!result.size) throw new HostError('SOURCE_UNSUPPORTED_PLATFORM', 'LX 握手未声明可用的 musicUrl 平台。', true, 'chooseSource');
  return result;
}

export function readSourceBinding(platform: string, input: unknown): Record<string, unknown> | undefined {
  if (!PLATFORMS.has(platform) || !isRecord(input)) return;
  const fields = ['id', 'musicId', 'songId', 'songmid', 'mid', 'hash', 'mediaMid', 'copyrightId', 'albumId', 'albumMid', 'strMediaMid'];
  const binding: Record<string, unknown> = Object.create(null);
  for (const key of fields) {
    const value = input[key];
    if (typeof value === 'string' && /^[\w.-]{1,200}$/.test(value)) binding[key] = value;
    else if (Number.isSafeInteger(value) && Number(value) >= 0) binding[key] = value;
  }
  const qualityHashes = input.qualityHashes;
  if (platform === 'kg' && isRecord(qualityHashes)) {
    const hashes = Object.fromEntries(QUALITIES.flatMap((quality) => {
      const hash = qualityHashes[quality];
      return typeof hash === 'string' && FILE_HASH.test(hash) ? [[quality, hash]] : [];
    }));
    if (Object.keys(hashes).length) binding.qualityHashes = hashes;
  }
  return Object.keys(binding).length ? binding : undefined;
}

export function readSyncedLxBinding(platform: string, trackId: string, value: unknown): Record<string, unknown> | undefined {
  const binding = readSourceBinding(platform, value);
  if (binding?.songmid !== trackId) return;
  if (platform === 'kg' && (typeof binding.hash !== 'string' || !FILE_HASH.test(binding.hash)
    || binding.hash.toLowerCase() !== trackId.toLowerCase())) return;
  return binding;
}

/** Reuse the IDs that the platform's catalog uses as its canonical track key. */
export function deriveLxBinding(platform: string, trackId: string): Record<string, unknown> | undefined {
  if (platform === 'kg' && FILE_HASH.test(trackId)) return { id: trackId, songmid: trackId, hash: trackId };
  if (platform === 'tx' && /^[a-z0-9]{14}$/i.test(trackId)) return { id: trackId, songmid: trackId, mid: trackId };
  if (['kw', 'wy', 'qs'].includes(platform) && /^\d{1,32}$/.test(trackId)) {
    return { id: trackId, musicId: trackId, songmid: trackId, songId: trackId };
  }
}

export function buildMusicInfo(
  platform: string, trackId: string, title: string, artists: string, album: string | undefined,
  binding: Record<string, unknown> | undefined,
): Record<string, unknown> {
  const ids = readSourceBinding(platform, binding);
  if (!ids) throw new HostError('SOURCE_MISSING_BINDING', '曲库未提供当前平台需要的 LX 曲目字段。', true, 'chooseSource');
  const { qualityHashes, ...fields } = ids;
  const hashes = isRecord(qualityHashes) ? qualityHashes : {};
  const qualitys = QUALITIES.flatMap((type) => {
    const hash = hashes[type] ?? (platform === 'kg' && type === '128k' ? fields.hash : undefined);
    return hash ? [{ type, hash }] : [];
  });
  const mediaMid = fields.strMediaMid ?? fields.mediaMid;
  const info = {
    ...fields,
    id: fields.id ?? (platform === 'mg' ? fields.copyrightId : undefined) ?? trackId,
    ...(mediaMid !== undefined && { strMediaMid: mediaMid, mediaMid }),
    albumName: album ?? '',
  };
  return {
    ...info, name: title, singer: artists, source: platform,
    meta: { ...info, qualitys, _qualitys: Object.fromEntries(qualitys.map((quality) => [quality.type, quality])) },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}
