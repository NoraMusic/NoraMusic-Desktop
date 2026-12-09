import type { DiscoverSection, Quality } from '../../shared';
import type { HostPluginKind } from '../contracts/plugin';

export interface NmpPermissionDeclaration {
  key: string;
  name: string;
  required?: boolean;
  origins?: string[];
  reason: string;
}

export interface NmpProviderDeclaration {
  key: string;
  platforms: string[];
  methods: CatalogMethod[];
  discoverSections?: DiscoverSection[];
}

export type CatalogMethod = 'search' | 'home' | 'discover' | 'getPlaylist' | 'getLyrics' | 'resolvePlaylistRef';

export const LUOXUE_SOURCE_ID = 'com.noramusic.source.luoxue';

export interface NmpPlaybackSourceDeclaration {
  protocol: 'lx' | 'ceru-v3';
  mode?: never;
  platforms: Record<string, Quality[]>;
  mediaPermission: string;
  requestPermission?: string;
  providerId?: string;
}

export type NmpSourceDeclaration = NmpPlaybackSourceDeclaration | { protocol: 'lx'; mode: 'import' };

export interface NmpUiDeclaration {
  home: string;
}

export interface NmpManifest {
  formatVersion: number;
  apiVersion: number;
  id: string;
  publisherId: string;
  name: string;
  icon?: string;
  ui?: NmpUiDeclaration;
  description?: string;
  version: string;
  minAppVersion: string;
  kind: HostPluginKind;
  entry: string;
  storageSchemaVersion: number;
  providers?: NmpProviderDeclaration[];
  permissions?: NmpPermissionDeclaration[];
  source?: NmpSourceDeclaration;
}

export interface ManifestValidation {
  manifest: NmpManifest;
  permissionFingerprint: string;
}

export interface ManifestValidationError {
  path: string;
  message: string;
}

export type ManifestValidationResult =
  | { ok: true; data: ManifestValidation }
  | { ok: false; errors: ManifestValidationError[] };

const idPattern = /^[a-z0-9]+(?:[._-][a-z0-9]+)*$/;
const versionPattern = /^(?:0|[1-9]\d{0,8})\.(?:0|[1-9]\d{0,8})\.(?:0|[1-9]\d{0,8})(?:-(?:0|[1-9]\d*|[0-9]*[A-Za-z-][\w-]*)(?:\.(?:0|[1-9]\d*|[0-9]*[A-Za-z-][\w-]*))*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const safeRelativePath = /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9._/-]+$/;
const iconExtensions: Record<string, string> = {
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
};
const dataIconPattern = /^data:image\/(svg\+xml|png|webp|jpeg);base64,[A-Za-z0-9+/=]+$/;
const MAX_INLINE_ICON = 24 * 1024;
const unsafeSvgPattern = /<\s*script\b|javascript:|on[a-z]+\s*=/i;
const supportedMethods = new Set<string>(['search', 'home', 'discover', 'getPlaylist', 'getLyrics', 'resolvePlaylistRef']);
const supportedKinds = new Set<HostPluginKind>(['catalog', 'lyrics', 'tool', 'sync', 'source']);
const supportedPermissionNames = new Set(['net.https']);
const sourceQualities = new Set<Quality>(['flac24bit', 'flac', '320k', '128k']);
const lxPlatforms = new Set(['kw', 'kg', 'tx', 'wy', 'mg', 'qs']);

export function validateNmpManifest(input: unknown): ManifestValidationResult {
  const errors: ManifestValidationError[] = [];
  if (!isRecord(input)) return { ok: false, errors: [{ path: '', message: 'manifest must be an object' }] };

  const formatVersion = integer(input.formatVersion);
  const apiVersion = integer(input.apiVersion);
  const storageSchemaVersion = integer(input.storageSchemaVersion);
  const id = string(input.id);
  const publisherId = string(input.publisherId);
  const name = string(input.name);
  const version = string(input.version);
  const minAppVersion = string(input.minAppVersion);
  const kind = string(input.kind) as HostPluginKind;
  const entry = string(input.entry);

  if (formatVersion !== 1) errors.push({ path: 'formatVersion', message: 'must be 1' });
  if (apiVersion !== 1) errors.push({ path: 'apiVersion', message: 'must be 1' });
  if (storageSchemaVersion === null || storageSchemaVersion < 0) {
    errors.push({ path: 'storageSchemaVersion', message: 'must be a non-negative integer' });
  }
  if (!id || !idPattern.test(id) || id.length > 128) {
    errors.push({ path: 'id', message: 'must be a bounded lowercase package identifier' });
  }
  if (!publisherId || !idPattern.test(publisherId) || publisherId.length > 128) {
    errors.push({ path: 'publisherId', message: 'must be a bounded lowercase package identifier' });
  }
  if (!name || name.length > 120) errors.push({ path: 'name', message: 'must be 1-120 characters' });
  if (!isVersion(version)) errors.push({ path: 'version', message: 'must be SemVer' });
  if (!isVersion(minAppVersion)) {
    errors.push({ path: 'minAppVersion', message: 'must be SemVer' });
  }
  if (!supportedKinds.has(kind)) errors.push({ path: 'kind', message: 'unsupported plugin kind' });
  if (!entry || !safeRelativePath.test(entry) || !entry.endsWith('.js')) {
    errors.push({ path: 'entry', message: 'must be a safe relative JavaScript path' });
  }
  const rawIcon = input.icon === undefined ? undefined : string(input.icon);
  if (input.icon !== undefined && (!rawIcon || !isSafePluginIconRef(rawIcon))) {
    errors.push({ path: 'icon', message: 'must be a safe relative image path, base64 image data URI, or HTTPS URL' });
  }
  const ui = parseUi(input.ui, errors);

  const providers = parseProviders(input.providers, errors);
  const permissions = parsePermissions(input.permissions, errors);
  const source = kind === 'source' ? parseSource(id, input.source, permissions, errors) : undefined;
  if (kind === 'catalog' && providers.length === 0) {
    errors.push({ path: 'providers', message: 'catalog plugins need at least one provider' });
  }
  if (kind === 'source' && input.providers !== undefined) errors.push({ path: 'providers', message: 'source packages do not register catalogs' });
  if (kind !== 'source' && input.source !== undefined) errors.push({ path: 'source', message: 'only source packages declare a resolver' });
  if (kind === 'source' && storageSchemaVersion !== 0) errors.push({ path: 'storageSchemaVersion', message: 'these source protocols do not use package KV' });
  if (new Set(providers.map(({ key }) => key)).size !== providers.length) errors.push({ path: 'providers', message: 'duplicate provider key' });
  if (new Set(permissions.map(({ key }) => key)).size !== permissions.length) errors.push({ path: 'permissions', message: 'duplicate permission key' });

  if (errors.length) return { ok: false, errors };
  const manifest: NmpManifest = {
    formatVersion: formatVersion!,
    apiVersion: apiVersion!,
    id,
    publisherId,
    name,
    ...(rawIcon ? { icon: rawIcon } : {}),
    ...(ui ? { ui } : {}),
    description: string(input.description).slice(0, 1000) || undefined,
    version,
    minAppVersion,
    kind,
    entry,
    storageSchemaVersion: storageSchemaVersion!,
    ...(providers.length ? { providers } : {}),
    ...(permissions.length ? { permissions } : {}),
    ...(source && { source }),
  };
  return {
    ok: true,
    data: {
      manifest,
      permissionFingerprint: fingerprintPermissions(permissions),
    },
  };
}

function parseUi(raw: unknown, errors: ManifestValidationError[]): NmpUiDeclaration | undefined {
  if (raw === undefined) return undefined;
  if (!isRecord(raw)) {
    errors.push({ path: 'ui', message: 'must be an object' });
    return undefined;
  }
  const home = string(raw.home);
  if (!home || home.length > 2048) {
    errors.push({ path: 'ui.home', message: 'must be a safe relative .html path or HTTPS URL' });
    return undefined;
  }
  if (home.startsWith('https://')) {
    try {
      const url = new URL(home);
      if (url.protocol !== 'https:' || url.username || url.password) {
        errors.push({ path: 'ui.home', message: 'must be a valid HTTPS URL without credentials' });
        return undefined;
      }
      return { home };
    } catch {
      errors.push({ path: 'ui.home', message: 'must be a valid HTTPS URL' });
      return undefined;
    }
  }
  if (!safeRelativePath.test(home) || !home.endsWith('.html')) {
    errors.push({ path: 'ui.home', message: 'must be a safe relative .html path or HTTPS URL' });
    return undefined;
  }
  return { home };
}

function parseSource(
  id: string, raw: unknown, permissions: NmpPermissionDeclaration[], errors: ManifestValidationError[],
): NmpSourceDeclaration | undefined {
  if (!isRecord(raw)) {
    errors.push({ path: 'source', message: 'expected a music source declaration' });
    return;
  }
  if (raw.mode === 'import') {
    if (id !== LUOXUE_SOURCE_ID || raw.protocol !== 'lx' || permissions.length
      || ['platforms', 'mediaPermission', 'requestPermission', 'providerId'].some((key) => Object.hasOwn(raw, key))) {
      errors.push({ path: 'source', message: 'the LX importer cannot declare playback capabilities or permissions' });
      return;
    }
    return { protocol: 'lx', mode: 'import' };
  }
  if (raw.mode !== undefined || (raw.protocol !== 'lx' && raw.protocol !== 'ceru-v3') || !isRecord(raw.platforms)) {
    errors.push({ path: 'source', message: 'expected an lx or ceru-v3 resolver and a platform map' });
    return;
  }
  const { protocol, mediaPermission, requestPermission, providerId } = raw;
  const permissionsByKey = new Map(permissions.map((item) => [item.key, item]));
  if (typeof mediaPermission !== 'string' || permissionsByKey.get(mediaPermission)?.required !== true) {
    errors.push({ path: 'source.mediaPermission', message: 'must reference a required HTTPS permission' });
  }
  if (requestPermission !== undefined && (protocol !== 'lx' || typeof requestPermission !== 'string' || !permissionsByKey.has(requestPermission))) {
    errors.push({ path: 'source.requestPermission', message: 'must reference a declared LX request permission' });
  }
  if (protocol === 'ceru-v3'
    ? typeof providerId !== 'string' || providerId.length > 128 || !idPattern.test(providerId)
    : providerId !== undefined) {
    errors.push({ path: 'source.providerId', message: 'only ceru-v3 requires a provider ID' });
  }
  const entries = Object.entries(raw.platforms);
  const platforms: Record<string, Quality[]> = Object.create(null);
  if (entries.length < 1 || entries.length > 32) {
    errors.push({ path: 'source.platforms', message: 'must declare between 1 and 32 platforms' });
  }
  for (const [platform, qualities] of entries) {
    if (platform.length > 128 || !idPattern.test(platform) || (protocol === 'lx' && !lxPlatforms.has(platform))
      || !Array.isArray(qualities) || !qualities.length || qualities.length > sourceQualities.size
      || new Set(qualities).size !== qualities.length || qualities.some((quality) => !sourceQualities.has(quality))) {
      errors.push({ path: `source.platforms.${platform}`, message: 'invalid platform or quality list' });
    } else platforms[platform] = qualities;
  }
  return {
    protocol, platforms, mediaPermission: string(mediaPermission),
    ...(typeof requestPermission === 'string' && { requestPermission }),
    ...(typeof providerId === 'string' && { providerId }),
  };
}

export function normalizeOrigin(value: string): string | null {
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash) {
      return null;
    }
    if (parsed.port || parsed.hostname.endsWith('.') || parsed.hostname.includes('*')) return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

export function compareVersions(left: string, right: string): number {
  const split = (version: string) => {
    const bare = version.split('+')[0];
    const dash = bare.indexOf('-');
    return { release: (dash < 0 ? bare : bare.slice(0, dash)).split('.').map(Number),
      pre: dash < 0 ? undefined : bare.slice(dash + 1).split('.') };
  };
  const { release: a, pre: aPre } = split(left);
  const { release: b, pre: bPre } = split(right);
  for (let index = 0; index < 3; index += 1) {
    if (a[index] !== b[index]) return a[index] > b[index] ? 1 : -1;
  }
  if (!aPre || !bPre) return aPre ? -1 : bPre ? 1 : 0;
  for (let index = 0; index < Math.max(aPre.length, bPre.length); index++) {
    const x = aPre[index];
    const y = bPre[index];
    if (x === y) continue;
    if (x === undefined || y === undefined) return x === undefined ? -1 : 1;
    const xn = /^\d+$/.test(x);
    const yn = /^\d+$/.test(y);
    if (xn && yn && x.length !== y.length) return x.length < y.length ? -1 : 1;
    if (xn !== yn) return xn ? -1 : 1;
    return x < y ? -1 : 1;
  }
  return 0;
}

export const isVersion = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= 80 && versionPattern.test(value) && !value.includes('_');
export const isStableVersion = (value: string): boolean => !value.split('+')[0].includes('-');

export function fingerprintPermissions(permissions: NmpPermissionDeclaration[]): string {
  return permissions
    .map((permission) => ({
      key: permission.key,
      name: permission.name,
      required: permission.required === true,
      origins: [...(permission.origins ?? [])].sort(),
      reason: permission.reason,
    }))
    .sort((a, b) => a.key.localeCompare(b.key))
    .map((permission) => stableJson(permission))
    .join('|');
}

function parseProviders(input: unknown, errors: ManifestValidationError[]): NmpProviderDeclaration[] {
  if (input === undefined) return [];
  if (!Array.isArray(input) || input.length > 16) {
    errors.push({ path: 'providers', message: 'must be an array' });
    return [];
  }
  const providers: NmpProviderDeclaration[] = [];
  input.forEach((raw, index) => {
    if (!isRecord(raw)) {
      errors.push({ path: `providers[${index}]`, message: 'must be an object' });
      return;
    }
    const key = string(raw.key);
    const platforms = stringArray(raw.platforms);
    const methods = stringArray(raw.methods);
    const sections = stringArray(raw.discoverSections);
    if (!key || !idPattern.test(key)) errors.push({ path: `providers[${index}].key`, message: 'invalid key' });
    if (!platforms.length || platforms.some((platform) => !idPattern.test(platform))) {
      errors.push({ path: `providers[${index}].platforms`, message: 'must contain valid platform identifiers' });
    }
    if (!methods.length || methods.some((method) => !supportedMethods.has(method))) {
      errors.push({ path: `providers[${index}].methods`, message: 'contains an unsupported method' });
    }
    if (raw.discoverSections !== undefined && (!Array.isArray(raw.discoverSections)
      || !methods.includes('discover') || sections.length !== raw.discoverSections.length
      || sections.some((section) => !['recommend', 'ranks', 'playlists'].includes(section)))) {
      errors.push({ path: `providers[${index}].discoverSections`, message: 'invalid discovery sections' });
    }
    if (key && platforms.length && methods.length && methods.every((method) => supportedMethods.has(method))) {
      providers.push({
        key, platforms: [...new Set(platforms)], methods: [...new Set(methods)] as NmpProviderDeclaration['methods'],
        ...(sections.length && { discoverSections: [...new Set(sections)] as DiscoverSection[] }),
      });
    }
  });
  return providers;
}

function parsePermissions(input: unknown, errors: ManifestValidationError[]): NmpPermissionDeclaration[] {
  if (input === undefined) return [];
  if (!Array.isArray(input) || input.length > 32) {
    errors.push({ path: 'permissions', message: 'must be an array' });
    return [];
  }
  const permissions: NmpPermissionDeclaration[] = [];
  input.forEach((raw, index) => {
    if (!isRecord(raw)) {
      errors.push({ path: `permissions[${index}]`, message: 'must be an object' });
      return;
    }
    const key = string(raw.key);
    const name = string(raw.name);
    const reason = string(raw.reason);
    const rawOrigins = raw.origins;
    const origins = rawOrigins === undefined ? [] : stringArray(rawOrigins);
    if (!key || key.length > 128 || !idPattern.test(key)) errors.push({ path: `permissions[${index}].key`, message: 'invalid key' });
    if (!supportedPermissionNames.has(name)) errors.push({ path: `permissions[${index}].name`, message: 'unsupported permission' });
    if (!reason || reason.length > 240) errors.push({ path: `permissions[${index}].reason`, message: 'must be 1-240 characters' });
    if (!Array.isArray(rawOrigins) || !origins.length || origins.length > 32 || origins.length !== rawOrigins.length) {
      errors.push({ path: `permissions[${index}].origins`, message: 'must be an array of strings' });
    }
    const normalizedOrigins = origins.map(normalizeOrigin);
    if (normalizedOrigins.some((origin) => origin === null)) {
      errors.push({ path: `permissions[${index}].origins`, message: 'origins must be exact HTTPS origins' });
    }
    if (key && supportedPermissionNames.has(name) && reason && normalizedOrigins.every(Boolean)) {
      permissions.push({
        key,
        name: name as NmpPermissionDeclaration['name'],
        required: raw.required === true,
        origins: [...new Set(normalizedOrigins as string[])].sort(),
        reason,
      });
    }
  });
  return permissions;
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (isRecord(value)) {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function string(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string').map((item) => item.trim()).filter(Boolean) : [];
}

function integer(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) ? value : null;
}

export function iconMimeForPath(path: string): string | undefined {
  if (!path || path.length > 240 || !safeRelativePath.test(path)) return undefined;
  const lower = path.toLowerCase();
  for (const [ext, mime] of Object.entries(iconExtensions)) {
    if (lower.endsWith(ext)) return mime;
  }
  return undefined;
}

export function isSafeSvgMarkup(svg: string): boolean {
  return svg.includes('<svg') && !unsafeSvgPattern.test(svg);
}

export function isSafePluginIconUrl(value: string): boolean {
  if (!value) return false;
  if (value.startsWith('data:image/')) {
    if (value.length > MAX_INLINE_ICON || !dataIconPattern.test(value)) return false;
    if (value.startsWith('data:image/svg+xml;base64,')) {
      try {
        const decoded = Buffer.from(value.slice('data:image/svg+xml;base64,'.length), 'base64').toString('utf8');
        return isSafeSvgMarkup(decoded);
      } catch {
        return false;
      }
    }
    return true;
  }
  if (value.length > 1024 || !value.startsWith('https://')) return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' && !parsed.username && !parsed.password && !parsed.port && !parsed.hash;
  } catch {
    return false;
  }
}

export function isSafePluginIconRef(value: string): boolean {
  return Boolean(iconMimeForPath(value)) || isSafePluginIconUrl(value);
}
