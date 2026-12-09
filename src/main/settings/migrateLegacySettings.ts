import { isAbsolute } from 'node:path';
import type { DesktopSettings } from '../../shared';
import { projectLegacyPreferences } from '../../shared/legacyPreferences';
import { cloudBase } from '../cloud/cloudApi';
import { configuredBase } from '../plugin/network';
import { validateDirectory } from '../storage/fileTransfer';
import { readProxy } from './networkSettingsService';

export async function prepareLegacySettings(input: unknown): Promise<Partial<DesktopSettings>> {
  const patch = projectLegacyPreferences(input);
  if (patch.proxyMode === 'http' || patch.proxyMode === 'socks5') {
    try { Object.assign(patch, readProxy({ ...patch, trustSystemCert: patch.trustSystemCert ?? true }).config); }
    catch { delete patch.proxyMode; delete patch.proxyHost; delete patch.proxyPort; delete patch.proxyUser; }
  }
  if (patch.aiBaseUrl) {
    try { patch.aiBaseUrl = configuredBase(patch.aiBaseUrl); }
    catch { delete patch.aiBaseUrl; }
  }
  if (patch.cloudServerUrl) {
    try { patch.cloudServerUrl = cloudBase(patch.cloudServerUrl); }
    catch { delete patch.cloudServerUrl; }
  }
  await Promise.all((['cacheDir', 'downloadDir'] as const).map(async (key) => {
    const path = patch[key];
    if (path && isAbsolute(path)) patch[key] = await validateDirectory(path).catch(() => undefined);
    else delete patch[key];
    if (patch[key] === undefined) delete patch[key];
  }));
  return patch;
}
