import type { DesktopSettings } from '../../shared';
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
  private writeChain: Promise<unknown> = Promise.resolve();

  constructor(private readonly storage: DesktopStorage) {}

  async restore(): Promise<DesktopSettings> {
    const [saved] = await this.storage.read<Partial<DesktopSettings>>('settings');
    if (saved) this.value = normalizeSettings({ ...this.value, ...saved });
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
      return this.snapshot();
    });
    this.writeChain = work.catch(() => {});
    return await work;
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
    return { ...item, keys: typeof saved?.keys === 'string' && saved.keys.length <= 64 ? saved.keys : item.keys };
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

  value.accentIdx = boundedInt(value.accentIdx, 0, 32, DEFAULT_SETTINGS.accentIdx);
  value.lrcSize = boundedInt(value.lrcSize, 8, 96, DEFAULT_SETTINGS.lrcSize);
  value.dlFontSize = boundedInt(value.dlFontSize, 8, 96, DEFAULT_SETTINGS.dlFontSize);
  value.lyricOffsetMs = boundedInt(value.lyricOffsetMs, -120_000, 120_000, DEFAULT_SETTINGS.lyricOffsetMs);
  for (const key of ['lrcWeight', 'lrcColor', 'lrcShadow', 'lrcMaskColor'] as const) {
    if (typeof value[key] !== 'string' || value[key].length > 64) value[key] = DEFAULT_SETTINGS[key];
  }

  for (const key of [
    'crossfade',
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
  return cloneSettings(value);
}

function cloneSettings(value: DesktopSettings): DesktopSettings {
  return {
    ...value,
    lrcFonts: [...value.lrcFonts],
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
