import { randomUUID } from 'node:crypto';
import type { PluginRepoDTO } from '../../shared';
import type { HostPluginKind } from '../contracts/plugin';
import type { DesktopStorage } from '../library/storage';
import { HostError, record, text } from '../runtime/hostError';
import { isDigest, MAX_ARTIFACT, sha256, type PublisherKey } from './artifact';
import { compareVersions, isSafePluginIconUrl, isStableVersion, isVersion } from './manifest';
import { boundedBody, httpsUrl, type NetworkBroker } from './network';

export interface RegistryEntry {
  id: string;
  publisherId: string;
  keyId?: string;
  version: string;
  minAppVersion: string;
  url: string;
  sha256?: string;
  sizeBytes?: number;
  apiVersion: number;
  name: string;
  icon?: string;
  description: string;
  kind: HostPluginKind;
  repoId: string;
}

interface Repository {
  dto: PluginRepoDTO;
  entries: RegistryEntry[];
  etag?: string;
  // The ETag only applies to the endpoint that supplied the cached index.
  indexUrl?: string;
}

export const OFFICIAL_REPO_ID = 'noramusic-official';
const OFFICIAL_RAW_BASE = 'https://raw.githubusercontent.com/NoraMusic/NoraMusic-Plugins/';
const OFFICIAL_CONTENTS_BASE = 'https://api.github.com/repos/NoraMusic/NoraMusic-Plugins/contents/';
export const OFFICIAL_REPO_URL = `${OFFICIAL_RAW_BASE}main/registry.json`;
const PREVIOUS_OFFICIAL_REPO_URL = 'https://raw.githubusercontent.com/mynora-dot/NoraMusic-Plugins/main/registry.json';

export class Repositories {
  private readonly repos = new Map<string, Repository>();

  constructor(
    private readonly storage: DesktopStorage,
    private readonly network: NetworkBroker,
    private readonly keys: ReadonlyMap<string, PublisherKey>,
    private readonly appVersion: string,
    private readonly officialKeys: ReadonlyMap<string, PublisherKey> = new Map(),
    private readonly shutdown?: AbortSignal,
  ) {}

  async restore(): Promise<void> {
    for (const repo of await this.storage.read<Repository>('pluginRepo')) {
      if (repo.dto.id === OFFICIAL_REPO_ID || repo.dto.official) {
        // 不再内置官方插件商店：清理历史残留的官方仓库记录
        await this.storage.write([{ namespace: 'pluginRepo', id: repo.dto.id }]).catch(() => {});
        continue;
      }
      const normalizedUrl = normalizeRepoUrl(repo.dto.url);
      this.repos.set(repo.dto.id, { ...repo, dto: { ...repo.dto, url: normalizedUrl, official: false } });
    }
  }

  list(): PluginRepoDTO[] { return [...this.repos.values()].map(({ dto }) => ({ ...dto })); }

  entries(): RegistryEntry[] {
    return [...this.repos.values()].filter(({ dto }) => dto.enabled)
      .flatMap(({ entries }) => entries)
      .filter((item) => item.apiVersion === 1 && compareVersions(item.minAppVersion, this.appVersion) <= 0);
  }

  isOfficial(_repoId: string, _keyId: string | undefined, _publisherId: string): boolean {
    return false;
  }

  shouldRefreshOfficial(): boolean {
    return false;
  }

  find(id: string, current?: { keyId?: string; repoId: string }): RegistryEntry | undefined {
    let matches = this.entries().filter((item) => item.id === id && isStableVersion(item.version));
    if (current?.repoId) {
      const fromSameRepo = matches.filter((item) => item.repoId === current.repoId);
      if (fromSameRepo.length) matches = fromSameRepo;
    }
    matches.sort((a, b) => compareVersions(b.version, a.version));
    return matches[0];
  }

  async add(name: string, value: string): Promise<void> {
    const url = normalizeRepoUrl(value);
    if ([...this.repos.values()].some((row) => row.dto.url === url)) throw new HostError('UNKNOWN', '这个商店源已存在。');
    if (this.repos.size >= 32) throw new HostError('UNKNOWN', '商店源数量达到上限。');
    const dto: PluginRepoDTO = {
      id: randomUUID(), name, url, official: false, enabled: true, lastSync: '尚未同步', lastError: null, pluginCount: 0,
    };
    await this.save({ dto, entries: [] });
    await this.sync(dto.id);
  }

  async remove(id: string): Promise<void> {
    const repo = this.repos.get(id);
    if (!repo) throw new HostError('UNKNOWN', '商店源不存在。');
    await this.storage.write([{ namespace: 'pluginRepo', id }]);
    this.repos.delete(id);
  }

  async sync(id?: string): Promise<void> {
    const selected = id ? [this.repos.get(id)] : [...this.repos.values()];
    for (const repo of selected) {
      this.shutdown?.throwIfAborted();
      if (!repo) throw new HostError('UNKNOWN', '商店源不存在。');
      let next: Repository;
      const targetUrl = normalizeRepoUrl(repo.dto.url);
      try {
        const cached = repo.etag && hasCachedIndex(repo) ? { url: repo.indexUrl ?? targetUrl, etag: repo.etag } : undefined;
        const file = await this.readStoreFile(targetUrl, false, 'index', cached);
        const dto = { ...repo.dto, url: targetUrl, lastSync: new Date().toISOString(), lastError: null };
        if (file.body === null) {
          next = { ...repo, dto };
        } else {
          const entries = readIndex(file.body, dto.id);
          dto.pluginCount = new Set(entries.map(({ id }) => id)).size;
          next = { dto, entries, etag: file.etag, indexUrl: file.url };
        }
      } catch (error) {
        this.shutdown?.throwIfAborted();
        const cache = hasCachedIndex(repo) ? '已保留上次有效结果。' : '暂无可用缓存。';
        next = { ...repo, dto: { ...repo.dto, lastError: `${indexFailure(error)}${cache}` } };
      }
      await this.save(next);
    }
  }

  async download(entry: RegistryEntry): Promise<Buffer> {
    const { body } = await this.readStoreFile(entry.url, false, 'package');
    if (!body || body.length === 0) {
      throw new HostError('PLUGIN_UPDATE_FAILED', '下载的插件包为空。');
    }
    return body;
  }

  private async readStoreFile(
    url: string, official: boolean, kind: 'index' | 'package', cached?: { url: string; etag: string },
  ): Promise<{ url: string; body: Buffer | null; etag?: string }> {
    const index = kind === 'index';
    const contents = official ? officialContentsUrl(url) : undefined;
    const lastIndexUrl = this.repos.get(OFFICIAL_REPO_ID)?.indexUrl;
    const preferContents = contents && lastIndexUrl?.startsWith(OFFICIAL_CONTENTS_BASE);
    const primary = preferContents ? contents : url;
    const fallback = preferContents ? url : contents;

    const read = async (target: string) => {
      const fromContents = target === contents;
      const headers: Record<string, string> = fromContents
        ? { accept: 'application/vnd.github.raw+json', 'user-agent': 'NoraMusic-Desktop' } : {};
      const etag = cached?.url === target ? cached.etag : undefined;
      if (etag) headers['if-none-match'] = etag;
      const origin = new URL(target).origin;
      const response = await this.network.request({
        url: target, headers, endpoint: 'configured', signal: this.deadline(index ? 8_000 : 20_000),
        authorize: () => {},
      });
      if (response.status === 304 && etag) return { url: target, body: null, etag };
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        throw new HostError('PLUGIN_UPDATE_FAILED', `${index ? '无法读取商店索引' : '无法下载插件包'}（HTTP ${response.status}）。`, true);
      }
      const body = await boundedBody(response, index ? 512 * 1024 : MAX_ARTIFACT);
      return { url: target, body, etag: response.headers.get('etag')?.slice(0, 256) };
    };

    try { return await read(primary); } catch (error) {
      this.shutdown?.throwIfAborted();
      if (!fallback) throw error;
      return read(fallback);
    }
  }

  private async save(value: Repository): Promise<void> {
    await this.storage.write([{ namespace: 'pluginRepo', id: value.dto.id, value }]);
    this.repos.set(value.dto.id, value);
  }

  private deadline(ms: number): AbortSignal {
    const timeout = AbortSignal.timeout(ms);
    return this.shutdown ? AbortSignal.any([timeout, this.shutdown]) : timeout;
  }
}

function officialContentsUrl(url: string): string | undefined {
  if (!url.startsWith(OFFICIAL_RAW_BASE)) return undefined;
  const match = /^([\w.-]+)\/((?:[\w.-]+\/)*[\w.-]+)$/.exec(url.slice(OFFICIAL_RAW_BASE.length));
  if (match) return `${OFFICIAL_CONTENTS_BASE}${match[2]}?ref=${encodeURIComponent(match[1])}`;
}

function normalizeRepoUrl(value: string): string {
  const input = httpsUrl(value);
  if (input.hostname === 'github.com' && !input.search) {
    const blobMatch = input.pathname.match(/^\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/(?:blob|raw)\/([^/]+)\/(.+)$/);
    if (blobMatch) {
      return `https://raw.githubusercontent.com/${blobMatch[1]}/${blobMatch[2].replace(/\.git$/i, '')}/${blobMatch[3]}/${blobMatch[4]}`;
    }
    const repoParts = input.pathname.match(/^\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/?$/);
    if (repoParts) {
      return `https://raw.githubusercontent.com/${repoParts[1]}/${repoParts[2].replace(/\.git$/i, '')}/main/registry.json`;
    }
  }
  return input.href;
}

function hasCachedIndex(repo: Repository): boolean {
  return !!repo.indexUrl || Number.isFinite(Date.parse(repo.dto.lastSync)) || repo.entries.length > 0;
}

function indexFailure(error: unknown): string {
  if (error instanceof HostError) return error.message;
  if (error instanceof Error) {
    if (error.name === 'TimeoutError' || error.name === 'AbortError') return '连接商店源超时。';
    const { code } = error as NodeJS.ErrnoException;
    if (code === 'ECONNRESET') return '商店源连接被重置。';
    if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return '无法解析商店源的域名。';
  }
  return '无法连接到商店源。';
}

function readIndex(body: Buffer, repoId: string): RegistryEntry[] {
  try {
    return parseIndex(JSON.parse(body.toString('utf8')), repoId);
  } catch {
    throw new HostError('UNKNOWN', '商店索引的格式或条目无效。');
  }
}

export function parseIndex(value: unknown, repoId: string): RegistryEntry[] {
  const input = record(value);
  if (input.schemaVersion !== 1 || !Array.isArray(input.entries) || input.entries.length > 1000) {
    throw new HostError('UNKNOWN', '商店索引格式不支持。');
  }
  const seen = new Set<string>();
  return input.entries.map((raw) => {
    const entry = record(raw);
    const { keyId, version, minAppVersion, sha256: digestValue, apiVersion, sizeBytes } = entry;
    const id = packageId(entry.id);
    const publisherId = typeof entry.publisherId === 'string' && entry.publisherId.trim()
      ? packageId(entry.publisherId)
      : 'community';
    const unique = `${id}:${version}`;
    const resolvedMinApp = typeof minAppVersion === 'string' && isVersion(minAppVersion) ? minAppVersion : '0.1.0';
    const resolvedApiVersion = typeof apiVersion === 'number' && Number.isSafeInteger(apiVersion) && apiVersion >= 1
      ? apiVersion : 1;
    if (!isVersion(version) || seen.has(unique)) {
      throw new HostError('UNKNOWN', '商店索引条目无效。');
    }
    seen.add(unique);
    const rawIcon = typeof entry.icon === 'string' ? entry.icon.trim() : '';
    const icon = rawIcon && isSafePluginIconUrl(rawIcon) ? rawIcon : undefined;
    return {
      id,
      publisherId,
      ...(typeof keyId === 'string' && isDigest(keyId) ? { keyId } : {}),
      version,
      minAppVersion: resolvedMinApp,
      ...(typeof digestValue === 'string' && isDigest(digestValue) ? { sha256: digestValue } : {}),
      apiVersion: resolvedApiVersion,
      ...(typeof sizeBytes === 'number' && Number.isSafeInteger(sizeBytes) && sizeBytes > 0 && sizeBytes <= MAX_ARTIFACT ? { sizeBytes } : {}),
      repoId,
      url: httpsUrl(text(entry.url, 4096)).href,
      name: typeof entry.name === 'string' ? entry.name.trim().slice(0, 120) || id : id,
      ...(icon ? { icon } : {}),
      description: typeof entry.description === 'string' ? entry.description.slice(0, 1000) : '',
      kind: entry.kind === 'source' || entry.kind === 'lyrics' || entry.kind === 'tool' || entry.kind === 'sync' ? entry.kind : 'catalog',
    };
  });
}

function packageId(value: unknown): string {
  const id = text(value);
  if (!/^[a-z0-9]+(?:[._-][a-z0-9]+)*$/.test(id)) throw new Error('Invalid package ID');
  return id;
}
