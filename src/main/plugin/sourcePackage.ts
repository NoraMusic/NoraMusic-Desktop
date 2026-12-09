import type { Quality, TrackSummary } from '../../shared';
import { HostError, record, text } from '../runtime/hostError';
import { buildMusicInfo, QUALITIES, readHandshake } from './lxMetadata';
import type { NmpPlaybackSourceDeclaration } from './manifest';
import { httpsUrl, lxMediaUrl, requestHeaders } from './network';
import type { GuestRunner } from './runnerClient';

export { LUOXUE_SOURCE_ID } from './manifest';
export const CERU_SOURCE_ID = 'com.noramusic.source.ceru';

export function validateSourceReady(source: NmpPlaybackSourceDeclaration, id: string, value: unknown): void {
  if (source.protocol === 'lx') {
    const advertised = readHandshake(value);
    if (Object.entries(source.platforms).every(([platform, qualities]) =>
      qualities.every((quality) => advertised.get(platform)?.includes(quality)))) return;
  } else {
    const ready = record(value);
    const qualities = ready.qualities;
    if (ready.id === id && ready.providerId === source.providerId && Array.isArray(qualities)
      && Object.values(source.platforms).flat().every((quality) => qualities.includes(quality))) return;
  }
  throw new HostError('SOURCE_RESOLVE_FAILED', '音源的实际解址能力与插件清单不一致。', true, 'openPlugins', id);
}

export function sourceTrackRequest(
  source: NmpPlaybackSourceDeclaration, id: string, track: TrackSummary, preferred: Quality, binding?: Record<string, unknown>,
) {
  if (track.key.kind !== 'remote') throw new HostError('SOURCE_MISSING_BINDING', '曲目缺少在线标识。');
  const { platform, trackId } = track.key;
  const available = Object.hasOwn(source.platforms, platform) ? source.platforms[platform] : undefined;
  if (!available) throw new HostError('SOURCE_UNSUPPORTED_PLATFORM', '当前音源未声明这首歌的平台。', true, 'chooseSource', id);
  const choices = QUALITIES.slice(QUALITIES.indexOf(preferred)).filter((quality) => available.includes(quality)
    && (!track.qualities?.length || track.qualities.includes(quality)));
  if (!choices.length) throw new HostError('SOURCE_RESOLVE_FAILED', '当前音质设置与该曲目可用音质不匹配。', true, 'chooseSource', id);
  const musicInfo = source.protocol === 'lx'
    ? buildMusicInfo(platform, trackId, track.title, track.artistText, track.album, binding)
    : undefined;
  return { platform, trackId, choices, musicInfo };
}

export async function resolveSourcePackage(
  runner: GuestRunner, source: NmpPlaybackSourceDeclaration, id: string, track: TrackSummary, preferred: Quality,
  binding: Record<string, unknown> | undefined, signal: AbortSignal,
) {
  const { platform, trackId, choices, musicInfo } = sourceTrackRequest(source, id, track, preferred, binding);
  for (const quality of choices) {
    try {
      const result = source.protocol === 'lx'
        ? await runner.invoke('lx.musicUrl', { source: platform, action: 'musicUrl', info: { type: quality, musicInfo } }, 7000, signal)
        : await runner.invoke('ceru.resolve', {
          ref: { pluginId: id, providerId: source.providerId, id: trackId, kind: 'track', scope: 'provider', data: { platform } },
          quality,
        }, 7000, signal);
      signal.throwIfAborted();
      const descriptor = typeof result === 'string' && source.protocol === 'lx' ? { url: result } : record(result);
      if (source.protocol === 'ceru-v3' && descriptor.ok !== true) continue;
      const actual = descriptor.quality ?? quality;
      if (!choices.includes(actual as Quality) || QUALITIES.indexOf(actual as Quality) < QUALITIES.indexOf(quality)) continue;
      const expiresAt = Number.isSafeInteger(descriptor.expiresAt) && Number(descriptor.expiresAt) > 0
        ? Number(descriptor.expiresAt) : undefined;
      if (expiresAt !== undefined && expiresAt <= Date.now()) continue;
      const parseUrl = source.protocol === 'lx' ? lxMediaUrl : httpsUrl;
      return { url: parseUrl(text(descriptor.url, 4096)), headers: requestHeaders(descriptor.headers), expiresAt, quality: actual as Quality };
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof HostError && error.code === 'PLUGIN_PERMISSION_REQUIRED') throw error;
      if (!runner.alive) break;
    }
  }
  throw new HostError('SOURCE_RESOLVE_FAILED', '当前音源未能为这首歌提供可播放的地址。', true, 'chooseSource', id);
}
