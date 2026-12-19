import { AI_PROVIDERS } from '../../shared/remoteSettings';
import type { DesktopSettings } from '../../shared';
import { DEFAULT_AUDIO_SETTINGS, validEqValues } from '../../shared/audioSettings';
import { LYRIC_FORMATS, QUALITY_ORDER } from '../../shared/storageSettings';
import { BACKGROUND_PRESETS, DEFAULT_LYRIC_BEHAVIOR } from '../../shared/settings';
import { normalizeAccelerator, RESERVED_SHORTCUTS } from '../../shared/shortcuts';
import { backgroundType } from './backgroundService';
import { DEFAULT_SETTINGS, DEFAULT_SHORTCUTS } from '../runtime/defaultSnapshot';
import type { DesktopStorage } from '../library/storage';
import { HostError } from '../runtime/hostError';

const SETTINGS_ID = 'active';

/**
 * Persists the small, user-editable desktop settings object as one atomic
 * document. Keeping this boundary in the host means every window observes the
 * same settings revision and renderer input never reaches SQLite directly.
 */
export class SettingsService {
  private value: DesktopSettings = cloneSettings(DEFAULT_SETTINGS);
  private persisted = new Set<string>();
  private migratedLegacy = false;
  private writeChain: Promise<unknown> = Promise.resolve();

  constructor(private readonly storage: DesktopStorage) {}

  async restore(): Promise<DesktopSettings> {
    const [[saved], [migration]] = await Promise.all([
      this.storage.read<Partial<DesktopSettings>>('settings'), this.storage.read<boolean>('settings-migration'),
    ]);
    this.migratedLegacy = migration === true;
    if (saved) {
      this.persisted = new Set(Object.keys(saved));
      this.value = normalizeSettings({ ...this.value, ...saved });
    }
    return this.snapshot();
  }

  snapshot(): DesktopSettings {
    return cloneSettings(this.value);
  }

  async patch(input: Partial<DesktopSettings>): Promise<DesktopSettings> {
    if (!isPlainRecord(input)) throw new HostError('UNKNOWN', '设置参数无效。');
    const work = this.writeChain.then(async () => {
      const next = normalizeSettings({ ...this.value, ...input });
      await this.storage.write([{ namespace: 'settings', id: SETTINGS_ID, value: next }]);
      this.value = next;
      for (const key of Object.keys(input)) this.persisted.add(key);
      return this.snapshot();
    });
    this.writeChain = work.catch(() => {});
    return await work;
  }

  async migrateLegacy(prepare: () => Promise<Partial<DesktopSettings>>): Promise<DesktopSettings> {
    const work = this.writeChain.then(async () => {
      if (this.migratedLegacy) return this.snapshot();
      const legacy = await prepare();
      const fields = Object.fromEntries(Object.entries(legacy).filter(([key]) => !this.persisted.has(key)));
      const next = normalizeSettings({ ...this.value, ...fields });
      await this.storage.write([
        { namespace: 'settings', id: SETTINGS_ID, value: next },
        { namespace: 'settings-migration', id: 'renderer-v1', value: true },
      ]);
      this.value = next;
      this.migratedLegacy = true;
      return this.snapshot();
    });
    this.writeChain = work.catch(() => {});
    return work;
  }

  async resetShortcuts(): Promise<DesktopSettings> {
    return this.patch({ globalShortcuts: DEFAULT_SHORTCUTS });
  }

  async resetLyrics(): Promise<DesktopSettings> {
    return this.patch({
      lyricOffsetMs: DEFAULT_SETTINGS.lyricOffsetMs,
      lrcFonts: [...DEFAULT_SETTINGS.lrcFonts],
      lrcSize: DEFAULT_SETTINGS.lrcSize,
      lrcWeight: DEFAULT_SETTINGS.lrcWeight,
      lrcColor: DEFAULT_SETTINGS.lrcColor,
      lrcShadow: DEFAULT_SETTINGS.lrcShadow,
      lrcAlign: DEFAULT_SETTINGS.lrcAlign,
      lrcMaskOn: DEFAULT_SETTINGS.lrcMaskOn,
      lrcMaskColor: DEFAULT_SETTINGS.lrcMaskColor,
      lrcShowTrans: DEFAULT_SETTINGS.lrcShowTrans,
      lrcDoubleLine: DEFAULT_SETTINGS.lrcDoubleLine,
      lrcAlwaysSongInfo: DEFAULT_SETTINGS.lrcAlwaysSongInfo,
      dlUseCustomStyle: DEFAULT_SETTINGS.dlUseCustomStyle,
      dlStyle: DEFAULT_SETTINGS.dlStyle,
      dlSubMode: DEFAULT_SETTINGS.dlSubMode,
      dlAlign: DEFAULT_SETTINGS.dlAlign,
      dlFontSize: DEFAULT_SETTINGS.dlFontSize,
      dlBgAlpha: DEFAULT_SETTINGS.dlBgAlpha,
      ...DEFAULT_LYRIC_BEHAVIOR,
    });
  }

}

function normalizeSettings(input: Partial<DesktopSettings>): DesktopSettings {
  const value = cloneSettings(DEFAULT_SETTINGS);
  for (const key of Object.keys(DEFAULT_SETTINGS)) {
    if (Object.hasOwn(input, key)) Object.assign(value, { [key]: input[key as keyof DesktopSettings] });
  }
  value.lrcFonts = Array.isArray(value.lrcFonts)
    ? value.lrcFonts.filter((font) => typeof font === 'string' && font.length <= 128).slice(0, 16)
    : [...DEFAULT_SETTINGS.lrcFonts];
  const bindings = Array.isArray(value.globalShortcuts) ? value.globalShortcuts : [];
  value.globalShortcuts = DEFAULT_SHORTCUTS.map((item) => {
    const saved = bindings.find((binding) => isPlainRecord(binding) && binding.id === item.id);
    const mac = process.platform === 'darwin';
    const normalized = typeof saved?.keys === 'string' && saved.keys.length <= 64 ? normalizeAccelerator(saved.keys, mac) : null;
    return { ...item, keys: normalized === null || RESERVED_SHORTCUTS.has(normalized) ? normalizeAccelerator(item.keys, mac)! : normalized };
  });

  if (!['light', 'dark', 'auto'].includes(value.themeMode)) value.themeMode = DEFAULT_SETTINGS.themeMode;
  if (!['macos', 'windows'].includes(value.osStyle)) value.osStyle = DEFAULT_SETTINGS.osStyle;
  if (!['soft', 'standard', 'clear'].includes(value.glassLevel)) value.glassLevel = DEFAULT_SETTINGS.glassLevel;
  if (!['128k', '320k', 'flac', 'flac24bit'].includes(value.prefQuality)) {
    value.prefQuality = DEFAULT_SETTINGS.prefQuality;
  }
  if (!['left', 'center', 'right'].includes(value.lrcAlign)) value.lrcAlign = DEFAULT_SETTINGS.lrcAlign;
  if (!['glass', 'float', 'compact'].includes(value.dlStyle)) value.dlStyle = DEFAULT_SETTINGS.dlStyle;
  if (!['trans', 'next', 'none'].includes(value.dlSubMode)) value.dlSubMode = DEFAULT_SETTINGS.dlSubMode;
  if (!['left', 'center', 'right'].includes(value.dlAlign)) value.dlAlign = DEFAULT_SETTINGS.dlAlign;

  const bgType = typeof value.bgSrc === 'string' ? backgroundType(value.bgSrc) : undefined;
  const preset = BACKGROUND_PRESETS.find((item) => item.src === value.bgSrc);
  if (!bgType && !preset) value.bgSrc = DEFAULT_SETTINGS.bgSrc;
  value.bgFileName = bgType && typeof value.bgFileName === 'string' ? value.bgFileName.slice(0, 256) : preset?.name ?? DEFAULT_SETTINGS.bgFileName;
  value.bgIsVideo = bgType?.startsWith('video/') ?? false;
  if (typeof value.bgSbColor !== 'string' || !/^#[0-9a-f]{6}$/i.test(value.bgSbColor)) value.bgSbColor = '';
  for (const [key, maximum] of [['bgOpacity', 100], ['bgBlur', 40], ['bgBrightness', 150], ['bgSbBlur', 40], ['bgSbOpacity', 100]] as const) {
    value[key] = boundedInt(value[key], 0, maximum, DEFAULT_SETTINGS[key]);
  }
  value.accentIdx = boundedInt(value.accentIdx, 0, 32, DEFAULT_SETTINGS.accentIdx);
  value.lrcSize = boundedInt(value.lrcSize, 8, 96, DEFAULT_SETTINGS.lrcSize);
  value.dlFontSize = boundedInt(value.dlFontSize, 8, 96, DEFAULT_SETTINGS.dlFontSize);
  value.dlBgAlpha = boundedInt(value.dlBgAlpha, 25, 92, DEFAULT_SETTINGS.dlBgAlpha ?? 74);
  value.lyricOffsetMs = boundedInt(value.lyricOffsetMs, -120_000, 120_000, DEFAULT_SETTINGS.lyricOffsetMs);
  for (const key of ['lrcWeight', 'lrcColor', 'lrcShadow', 'lrcMaskColor'] as const) {
    if (typeof value[key] !== 'string' || value[key].length > 64) value[key] = DEFAULT_SETTINGS[key];
  }

  for (const key of [
    'trustSystemCert', 'aiShowOrb', 'cloudSyncPlaylists', 'cloudSyncPlugins',
    'autoCache', 'tagBasic', 'tagCover', 'tagLyrics', 'downloadLyricFile',
    'crossfade', 'proEqOn', 'fxBassOn', 'fxSurroundOn', 'fxBalanceOn', 'fxLoudnessOn',
    'visBounceLyric', 'visBgMotion', 'visAudioSpectrum',
    'bgEnabled',
    'lrcAnim',
    'lrcWordByWord',
    'lrcStatusBar',
    'lrcMaskOn',
    'lrcShowTrans',
    'lrcDoubleLine',
    'lrcAlwaysSongInfo',
    'dlUseCustomStyle',
    'globalKeysEnabled',
    'minimizeToTray',
    'pagePreload',
    'hdMediaCover',
  ] as const) {
    if (typeof value[key] !== 'boolean') value[key] = DEFAULT_SETTINGS[key];
  }
  value.proEqVals = validEqValues(value.proEqVals) ? value.proEqVals : DEFAULT_AUDIO_SETTINGS.proEqVals;
  value.customEqPresets = Object.fromEntries(isPlainRecord(value.customEqPresets) ? Object.entries(value.customEqPresets)
    .filter(([name, bands]) => name.length > 0 && name.length <= 64 && validEqValues(bands)).slice(0, 64) : []);
  for (const field of ['proEqPreset', 'fpEqPreset', 'outputDevice', 'abDeviceA', 'abDeviceB'] as const) {
    if (typeof value[field] !== 'string' || value[field].length > 256) value[field] = DEFAULT_SETTINGS[field];
  }
  if (value.abActive !== 'A' && value.abActive !== 'B') value.abActive = 'A';
  value.fxBassGain = boundedInt(value.fxBassGain, 0, 100, DEFAULT_SETTINGS.fxBassGain);
  value.fxBalanceVal = boundedInt(value.fxBalanceVal, -100, 100, DEFAULT_SETTINGS.fxBalanceVal);
  if (!['轻度', '中度', '重度'].includes(value.fxBassLevel)) value.fxBassLevel = DEFAULT_SETTINGS.fxBassLevel;
  if (!['关闭', '小房间', '中厅堂', '大教堂'].includes(value.fxSurroundRoom)) value.fxSurroundRoom = DEFAULT_SETTINGS.fxSurroundRoom;
  if (!['轻度', '标准', '强力'].includes(value.fxLoudnessLevel)) value.fxLoudnessLevel = DEFAULT_SETTINGS.fxLoudnessLevel;
  value.cacheMaxGb = boundedInt(value.cacheMaxGb, 1, 100, DEFAULT_SETTINGS.cacheMaxGb);
  if (!QUALITY_ORDER.includes(value.cacheQualityCap)) value.cacheQualityCap = DEFAULT_SETTINGS.cacheQualityCap;
  if (!LYRIC_FORMATS.some(({ value: format }) => format === value.lyricExportFormat)) value.lyricExportFormat = DEFAULT_SETTINGS.lyricExportFormat;
  if (value.lyricExtMode !== 'follow' && value.lyricExtMode !== 'custom') value.lyricExtMode = DEFAULT_SETTINGS.lyricExtMode;
  if (typeof value.lyricCustomExt !== 'string' || !/^\.[a-z0-9]{1,12}$/i.test(value.lyricCustomExt)) value.lyricCustomExt = DEFAULT_SETTINGS.lyricCustomExt;
  if (typeof value.fileNameTpl !== 'string' || value.fileNameTpl.length > 256) value.fileNameTpl = DEFAULT_SETTINGS.fileNameTpl;
  for (const field of ['cacheDir', 'downloadDir'] as const) if (typeof value[field] !== 'string' || value[field].length > 4096) value[field] = '';
  if (!['none', 'system', 'http', 'socks5'].includes(value.proxyMode)) value.proxyMode = DEFAULT_SETTINGS.proxyMode;
  if (!AI_PROVIDERS.some(({ id }) => id === value.aiProvider)) value.aiProvider = DEFAULT_SETTINGS.aiProvider;
  for (const [key, limit] of [['proxyHost', 300], ['proxyPort', 5], ['proxyUser', 255], ['aiBaseUrl', 2048], ['cloudServerUrl', 2048], ['aiModel', 256]] as const) {
    if (typeof value[key] !== 'string' || value[key].length > limit || /[\x00-\x1f\x7f]/.test(value[key])) value[key] = DEFAULT_SETTINGS[key];
  }
  return cloneSettings(value);
}

function cloneSettings(value: DesktopSettings): DesktopSettings {
  return {
    ...value,
    lrcFonts: [...value.lrcFonts],
    proEqVals: [...value.proEqVals],
    customEqPresets: Object.fromEntries(Object.entries(value.customEqPresets).map(([name, bands]) => [name, [...bands]])),
    globalShortcuts: value.globalShortcuts.map((shortcut) => ({ ...shortcut })),
  };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function boundedInt(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max
    ? value
    : fallback;
}
