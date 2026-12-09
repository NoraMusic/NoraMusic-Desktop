import { afterEach, expect, it, vi } from 'vitest';
import { LEGACY_PREFERENCES_KEY } from '../../shared/legacyPreferences';
import { MemoryDesktopClient } from '../client';
import { migrateLegacyPreferences } from '../client/migrateLegacyPreferences';

afterEach(() => vi.unstubAllGlobals());

it('sends one allowlisted migration and clears the old local storage entry on success', async () => {
  const client = new MemoryDesktopClient({ persist: false });
  try {
    const stored = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value),
      removeItem: (key: string) => stored.delete(key),
    });
    const settings = await client.settings.read();
    const migrate = vi.spyOn(client.settings, 'migrateLegacy').mockResolvedValue(settings);
    const bands = [0, 0, -2, 0, 0, 4, 0, 0, 0, 0];
    window.localStorage.setItem(LEGACY_PREFERENCES_KEY, JSON.stringify({
      proEqOn: true, proEqVals: bands, customEqPresets: { 我的预设: bands }, lrcAnim: false,
      bgSrc: 'blob:invalid', dlnaDevices: ['mock-tv'], proxyPass: 'secret', aiApiKey: 'secret',
      cloudServerUrl: 'https://example.org?token=secret',
    }));
    await Promise.all([migrateLegacyPreferences(client), migrateLegacyPreferences(client)]);
    expect(migrate).toHaveBeenCalledExactlyOnceWith({
      proEqOn: true, proEqVals: bands, customEqPresets: { 我的预设: bands }, lrcAnim: false,
    });
    expect(window.localStorage.getItem(LEGACY_PREFERENCES_KEY)).toBeNull();
  } finally {
    client.dispose();
  }
});
