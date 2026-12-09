import type { DesktopSettings } from './dto';
import { validEqValues } from './audioSettings';
import { BACKGROUND_PRESETS } from './settings';

export const LEGACY_PREFERENCES_KEY = 'noramusic.desktop.v1.preferences';

const FIELDS = [
  'bgEnabled', 'bgOpacity', 'bgBlur', 'bgBrightness', 'bgSbBlur', 'bgSbOpacity', 'bgSbColor', 'crossfade',
  'proEqOn', 'proEqPreset', 'fpEqPreset', 'fxBassOn', 'fxBassGain', 'fxBassLevel', 'fxSurroundOn', 'fxSurroundRoom',
  'fxBalanceOn', 'fxBalanceVal', 'fxLoudnessOn', 'fxLoudnessLevel', 'visBounceLyric', 'visBgMotion', 'visAudioSpectrum',
  'cacheMaxGb', 'autoCache', 'fileNameTpl', 'tagBasic', 'tagCover', 'tagLyrics', 'downloadLyricFile', 'lyricExportFormat', 'lyricExtMode', 'lyricCustomExt',
  'lrcShadow', 'lrcMaskColor', 'lrcAnim', 'lrcWordByWord', 'lrcStatusBar',
  'proxyMode', 'proxyPort', 'proxyUser', 'trustSystemCert', 'aiProvider', 'aiModel',
  'cloudSyncPlaylists', 'cloudSyncPlugins',
] as const satisfies readonly (keyof DesktopSettings)[];

export function projectLegacyPreferences(value: unknown): Partial<DesktopSettings> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const input = value as Record<string, unknown>;
  const result: Record<string, unknown> = {};
  for (const field of FIELDS) {
    const entry = input[field];
    if (typeof entry === 'boolean' || typeof entry === 'number' && Number.isFinite(entry) || typeof entry === 'string' && entry.length <= 2048) result[field] = entry;
  }
  for (const field of ['aiBaseUrl', 'cloudServerUrl'] as const) {
    const endpoint = input[field];
    if (typeof endpoint !== 'string' || endpoint.length > 2048 || /[?#]/.test(endpoint)) continue;
    try {
      const url = new URL(endpoint);
      if (!url.username && !url.password && (url.protocol === 'https:' || url.protocol === 'http:')) result[field] = endpoint;
    } catch { /* Legacy drafts may be incomplete. */ }
  }
  if (typeof input.proxyHost === 'string' && input.proxyHost.length <= 300 && !/[@?#]/.test(input.proxyHost)) result.proxyHost = input.proxyHost;
  if (BACKGROUNDS.has(input.bgSrc as string)) result.bgSrc = input.bgSrc;
  if (validEqValues(input.proEqVals)) result.proEqVals = input.proEqVals;
  if (input.customEqPresets && typeof input.customEqPresets === 'object' && !Array.isArray(input.customEqPresets)) {
    result.customEqPresets = Object.fromEntries(Object.entries(input.customEqPresets).filter(([name, bands]) => !!name && name.length <= 64 && validEqValues(bands)).slice(0, 64));
  }
  if (typeof (input.aiOrbEnabled ?? input.aiShowOrb) === 'boolean') result.aiShowOrb = input.aiOrbEnabled ?? input.aiShowOrb;
  if (typeof input.cacheQualityCap === 'string') result.cacheQualityCap = input.cacheQualityCap === 'hires' ? 'flac24bit' : input.cacheQualityCap;
  if (typeof input.cacheDir === 'string' && input.cacheDir.length <= 4096 && input.cacheDir !== '~/Library/Caches/NoraMusic/music-cache') result.cacheDir = input.cacheDir;
  if (typeof input.downloadDir === 'string' && input.downloadDir.length <= 4096 && input.downloadDir !== '~/Music/NoraMusic/songs') result.downloadDir = input.downloadDir;
  return result as Partial<DesktopSettings>;
}

const BACKGROUNDS = new Set<string>(BACKGROUND_PRESETS.map(({ src }) => src));
