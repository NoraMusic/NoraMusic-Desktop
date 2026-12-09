import type { DesktopClient } from '../../shared';
import { LEGACY_PREFERENCES_KEY, projectLegacyPreferences } from '../../shared/legacyPreferences';

const inFlight = new WeakMap<DesktopClient, Promise<void>>();

export function migrateLegacyPreferences(client: DesktopClient): Promise<void> {
  const active = inFlight.get(client);
  if (active) return active;
  const migration = migrate(client).finally(() => inFlight.delete(client));
  inFlight.set(client, migration);
  return migration;
}

async function migrate(client: DesktopClient): Promise<void> {
  try {
    const raw = window.localStorage.getItem(LEGACY_PREFERENCES_KEY);
    if (raw === null) return;
    let previous: unknown;
    try { if (raw.length <= 512 * 1024) previous = JSON.parse(raw); } catch { /* Discard corrupt legacy data. */ }
    const patch = projectLegacyPreferences(previous);
    const result = await client.settings.migrateLegacy(patch);
    if (result.ok) window.localStorage.removeItem(LEGACY_PREFERENCES_KEY);
    else window.localStorage.setItem(LEGACY_PREFERENCES_KEY, JSON.stringify(patch));
  } catch { /* An unavailable preference store must not interrupt bootstrap. */ }
}
