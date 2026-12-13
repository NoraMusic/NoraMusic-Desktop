import { rasterType } from '../catalog/remoteArtwork';
import {
  object, SHIPHUB_APP_PATH, shipHubDigest, ShipHubIntegrityError, shipHubPlatform, shipHubSize, type ShipHubClient,
} from '../distribution/shipHub';
import { HostError } from '../runtime/hostError';
import { MAX_ARTIFACT, MAX_ICON, readBoundedFile, sha256 } from './artifact';
import { compareVersions, isSafePluginIconUrl, isSafeSvgMarkup, isVersion } from './manifest';
import { boundedBody } from './network';
import { OFFICIAL_REPO_ID, type RegistryEntry } from './repositories';

const MAX_PAGES = 50;
const MAX_ITEMS = 1000;
const SVG_PREFIX = 'data:image/svg+xml;base64,';

export class ShipHubPluginStore {
  private readonly platform?: string;
  readonly url: string;
  readonly cacheKey: string;

  constructor(
    private readonly client: ShipHubClient,
    private readonly appVersion: string,
    platform: NodeJS.Platform,
  ) {
    this.platform = shipHubPlatform(platform);
    this.url = `${client.baseUrl}${SHIPHUB_APP_PATH}/assets`;
    this.cacheKey = JSON.stringify([this.url, this.platform, appVersion]);
  }

  async list(signal: AbortSignal): Promise<RegistryEntry[]> {
    if (!this.platform) throw new HostError('UNKNOWN', '当前系统不支持官方插件商店。');
    const params = { category: 'plugin', platform: this.platform, app_version: this.appVersion, include_shared: 'false' };
    const entries: RegistryEntry[] = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const data = await this.client.get('/assets', page === 1 ? params : { ...params, page: String(page) }, signal);
      if (!Array.isArray(data.items) || data.items.length > MAX_ITEMS) throw new Error('Invalid ShipHub plugin list');
      for (const row of data.items) {
        const entry = readEntry(row);
        if (entry && compareVersions(entry.minAppVersion, this.appVersion) <= 0) entries.push(entry);
      }
      if (entries.length >= MAX_ITEMS) return entries.slice(0, MAX_ITEMS);
      if (!data.items.length || !Number.isSafeInteger(data.total) || !Number.isSafeInteger(data.page_size)
        || page * Number(data.page_size) >= Number(data.total)) return entries;
      if (data.page !== page || Number(data.page_size) < 1) throw new Error('Invalid ShipHub pagination');
    }
    return entries;
  }

  async download(entry: RegistryEntry, signal: AbortSignal): Promise<Buffer> {
    if (!entry.assetId) throw new HostError('PLUGIN_UPDATE_FAILED', '官方插件缺少下载标识。');
    try {
      const data = await this.client.get(`/assets/plugin/${encodeURIComponent(entry.assetId)}`, {}, signal);
      const sha = shipHubDigest(data.sha256);
      if (!sha) throw new ShipHubIntegrityError('官方插件缺少有效的 SHA256，无法安装。');
      if (entry.sha256 && entry.sha256 !== sha || data.version !== undefined && data.version !== entry.version) {
        throw new HostError('PLUGIN_UPDATE_FAILED', '官方插件发布记录已变更，请同步商店后重试。', true);
      }
      const url = data.download_url;
      if (typeof url !== 'string' || !url.trim()) throw new Error('Missing ShipHub plugin download URL');
      const file = await this.client.download({
        url, fileName: 'plugin.nmp', sha256: sha, maxBytes: MAX_ARTIFACT,
        sizeBytes: shipHubSize(data.size_bytes, MAX_ARTIFACT),
      }, AbortSignal.any([signal, AbortSignal.timeout(60_000)]));
      try {
        const bytes = await readBoundedFile(file.path, MAX_ARTIFACT);
        if (sha256(bytes) !== sha) throw new ShipHubIntegrityError('下载文件 SHA256 校验失败。');
        return bytes;
      } finally { await file.cleanup(); }
    } catch (error) {
      if (error instanceof ShipHubIntegrityError) throw new HostError('PLUGIN_SIGNATURE_INVALID', error.message, true);
      if (error instanceof HostError) throw error;
      throw new HostError('PLUGIN_UPDATE_FAILED', '无法从 ShipHub 下载插件包，请稍后重试。', true);
    }
  }

  async readIcon(address: string, signal: AbortSignal): Promise<{ bytes: Buffer; mime: string } | undefined> {
    try {
      const response = await this.client.readAsset(address, AbortSignal.any([signal, AbortSignal.timeout(5_000)]),
        'image/svg+xml,image/png,image/jpeg,image/webp');
      const bytes = await boundedBody(response, MAX_ICON);
      const mime = rasterType(bytes) ?? (safeSvg(bytes.toString('utf8')) ? 'image/svg+xml' : undefined);
      if (mime) return { bytes, mime };
    } catch { /* The card can display the icon for its plugin type. */ }
  }
}

function readEntry(value: unknown): RegistryEntry | undefined {
  const item = object(value);
  if (!item) return;
  const payload = object(item.payload);
  const preview = object(item.preview);
  const compatibility = object(item.compatibility);
  const artifact = object(item.artifact);
  const id = item.plugin_id ?? payload?.plugin_id ?? payload?.id ?? item.slug ?? item.id;
  const rawAssetId = item.plugin_id ?? item.asset_id ?? item.id ?? item.slug ?? id;
  const assetId = Number.isSafeInteger(rawAssetId) ? String(rawAssetId) : rawAssetId;
  const version = item.version ?? payload?.version;
  const minimum = item.min_app_version ?? compatibility?.min_app_version ?? payload?.min_app_version ?? payload?.minAppVersion;
  if (!packageId(id) || typeof assetId !== 'string' || !assetId || assetId.length > 128
    || assetId !== assetId.trim() || /[\u0000-\u001f]/.test(assetId) || assetId === '.' || assetId === '..' || !isVersion(version)
    || (minimum != null && !isVersion(minimum))) return;
  const publisher = item.publisher_id ?? payload?.publisher_id ?? payload?.publisherId ?? payload?.publisher;
  const name = boundedText(item.name ?? payload?.name, 120) ?? id;
  const rawKind = item.plugin_type ?? payload?.plugin_type ?? payload?.kind ?? item.kind ?? payload?.category ?? item.category;
  const kind = rawKind === 'source' || rawKind === 'music_source' || rawKind === 'music-source' || rawKind === '音源'
    || id.includes('.source.') ? 'source' : 'catalog';
  const rawTags = item.tags ?? payload?.tags;
  const tags = Array.isArray(rawTags) ? [...new Set(rawTags.slice(0, 24).flatMap((value) => boundedText(value, 60) ?? []))] : [];
  const inlineIcon = readSvg(payload?.icon_svg);
  const previewIconUrl = inlineIcon ? undefined : boundedText(preview?.icon_url, 4096);

  return {
    id, assetId, version, kind, name, tags, minAppVersion: minimum ?? '0.0.0',
    publisherId: packageId(publisher) ? publisher : 'noramusic',
    apiVersion: 1, description: boundedText(item.description ?? payload?.description, 1000) ?? '',
    sha256: shipHubDigest(item.sha256 ?? artifact?.sha256), repoId: OFFICIAL_REPO_ID, previewIconUrl,
    icon: inlineIcon ?? (previewIconUrl ? `/plugin-icon/${sha256(previewIconUrl)}` : undefined),
  };
}

function packageId(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 128 && /^[a-z0-9]+(?:[._-][a-z0-9]+)*$/.test(value);
}

function boundedText(value: unknown, limit: number): string | undefined {
  return typeof value === 'string' && !value.includes('\0') ? value.trim().slice(0, limit) || undefined : undefined;
}

function safeSvg(value: string): boolean {
  return /^(?:\s*<\?xml[^>]*\?>)?\s*<svg[\s>]/i.test(value) && isSafeSvgMarkup(value);
}

function readSvg(value: unknown): string | undefined {
  if (typeof value !== 'string') return;
  const svg = value.trim();
  if (svg.startsWith(SVG_PREFIX) && isSafePluginIconUrl(svg)) return svg;
  if (Buffer.byteLength(svg) <= MAX_ICON && safeSvg(svg)) return SVG_PREFIX + Buffer.from(svg).toString('base64');
}
