import { randomUUID } from 'node:crypto';
import type { PluginRepoDTO } from '../../shared';
import type { HostPluginKind } from '../contracts/plugin';
import type { DesktopStorage } from '../library/storage';
import { HostError, record, text } from '../runtime/hostError';
import { isDigest, MAX_ARTIFACT, sha256, type PublisherKey } from './artifact';
import { compareVersions, isStableVersion, isVersion } from './manifest';
import { boundedBody, httpsUrl, type NetworkBroker } from './network';

export interface RegistryEntry {
  id: string;
  publisherId: string;
  keyId: string;
  version: string;
  minAppVersion: string;
  url: string;
  sha256: string;
  sizeBytes: number;
  apiVersion: number;
  name: string;
  description: string;
  kind: HostPluginKind;
  repoId: string;
}

interface Repository {
  dto: PluginRepoDTO;
  entries: RegistryEntry[];
  etag?: string;
}

export const OFFICIAL_REPO_ID = 'noramusic-official';
export const OFFICIAL_REPO_URL = 'https://raw.githubusercontent.com/NoraMusic/NoraMusic-Plugins/main/registry.json';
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
      if (repo.dto.id !== OFFICIAL_REPO_ID) {
        this.repos.set(repo.dto.id, { ...repo, dto: { ...repo.dto, official: false } });
        continue;
      }
      if (!this.officialKeys.size) continue;
      const dto = { ...repo.dto, official: true };
      if (dto.url === OFFICIAL_REPO_URL) {
        this.repos.set(dto.id, { ...repo, dto });
      } else if (dto.url === PREVIOUS_OFFICIAL_REPO_URL) {
        // Retain verified entries and fetch the new URL without the old ETag.
        await this.save({ dto: { ...dto, url: OFFICIAL_REPO_URL, lastSync: '尚未同步' }, entries: repo.entries });
      }
    }
    if (!this.repos.has(OFFICIAL_REPO_ID)) {
      const enabled = this.officialKeys.size > 0;
      const dto: PluginRepoDTO = {
        id: OFFICIAL_REPO_ID, name: 'NoraMusic 官方插件', url: OFFICIAL_REPO_URL, official: true,
        enabled, lastSync: '尚未同步', pluginCount: 0,
        lastError: enabled ? null : '当前版本未配置官方插件验证，暂时无法从此仓库安装。',
      };
      const repo = { dto, entries: [] };
      if (enabled) await this.save(repo);
      else this.repos.set(dto.id, repo);
    }
  }

  list(): PluginRepoDTO[] { return [...this.repos.values()].map(({ dto }) => ({ ...dto })); }

  entries(): RegistryEntry[] {
    return [...this.repos.values()].filter(({ dto }) => dto.enabled)
      .flatMap(({ entries }) => entries)
      .filter((item) => item.apiVersion === 1 && compareVersions(item.minAppVersion, this.appVersion) <= 0
        && (item.repoId !== OFFICIAL_REPO_ID || this.isOfficial(item.repoId, item.keyId, item.publisherId)));
  }

  isOfficial(repoId: string, keyId: string | undefined, publisherId: string): boolean {
    return repoId === OFFICIAL_REPO_ID && !!keyId && this.officialKeys.get(keyId)?.publisherId === publisherId;
  }

  shouldRefreshOfficial(): boolean {
    const repo = this.repos.get(OFFICIAL_REPO_ID);
    if (!repo?.dto.enabled) return false;
    const last = Date.parse(repo.dto.lastSync);
    return Number.isNaN(last) || Date.now() - last >= 6 * 60 * 60_000;
  }

  find(id: string, current?: { keyId: string; repoId: string }): RegistryEntry | undefined {
    let matches = this.entries().filter((item) => item.id === id && isStableVersion(item.version));
    if (current) matches = matches.filter((item) => item.keyId === current.keyId && item.repoId === current.repoId);
    else {
      const official = matches.filter((item) => item.repoId === OFFICIAL_REPO_ID);
      if (official.length) matches = official;
      if (new Set(matches.map(({ keyId, publisherId }) => `${keyId}:${publisherId}`)).size > 1) {
        throw new HostError('PLUGIN_SIGNATURE_INVALID', '多个商店使用同一个插件 ID，但发布者不一致。');
      }
    }
    matches.sort((a, b) => compareVersions(b.version, a.version));
    const first = matches[0];
    if (first && matches.some((item) => compareVersions(item.version, first.version) === 0 && item.sha256 !== first.sha256)) {
      throw new HostError('PLUGIN_UPDATE_FAILED', '商店中同一插件版本存在不同的文件摘要。');
    }
    return first;
  }

  async add(name: string, value: string): Promise<void> {
    const input = httpsUrl(value);
    const repoParts = input.pathname.match(/^\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/?$/);
    const url = input.hostname === 'github.com' && repoParts && !input.search
      ? `https://raw.githubusercontent.com/${repoParts[1]}/${repoParts[2].replace(/\.git$/i, '')}/main/registry.json`
      : input.href;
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
    if (!repo || repo.dto.official) throw new HostError('UNKNOWN', '无法删除此商店源。');
    await this.storage.write([{ namespace: 'pluginRepo', id }]);
    this.repos.delete(id);
  }

  async sync(id?: string): Promise<void> {
    const selected = id ? [this.repos.get(id)] : [...this.repos.values()];
    for (const repo of selected) {
      this.shutdown?.throwIfAborted();
      if (!repo) throw new HostError('UNKNOWN', '商店源不存在。');
      if (repo.dto.official && !this.officialKeys.size) continue;
      try {
        const response = await this.network.request({
          url: repo.dto.url, signal: this.deadline(8_000),
          authorize: (origin) => {
            if (repo.dto.official && origin !== new URL(OFFICIAL_REPO_URL).origin) {
              throw new HostError('PLUGIN_SIGNATURE_INVALID', '官方索引不能重定向到其他域。');
            }
          },
          headers: repo.etag ? { 'if-none-match': repo.etag } : {},
        });
        if (response.status === 304) {
          if (!repo.etag) throw new Error('Missing cached index');
          await this.save({ ...repo, dto: { ...repo.dto, lastSync: new Date().toISOString(), lastError: null } });
          continue;
        }
        if (!response.ok) { await response.body?.cancel(); throw new Error('Bad index response'); }
        const body = await boundedBody(response, 512 * 1024);
        const entries = parseIndex(JSON.parse(body.toString('utf8')), repo.dto.id)
          .filter((item) => !repo.dto.official || this.isOfficial(item.repoId, item.keyId, item.publisherId));
        await this.save({
          dto: { ...repo.dto, lastSync: new Date().toISOString(), lastError: null, pluginCount: new Set(entries.map(({ id }) => id)).size },
          entries, etag: response.headers.get('etag')?.slice(0, 256) ?? undefined,
        });
      } catch {
        this.shutdown?.throwIfAborted();
        await this.save({ ...repo, dto: { ...repo.dto, lastError: '索引刷新失败，已保留上次有效结果。' } });
      }
    }
  }

  async download(entry: RegistryEntry): Promise<Buffer> {
    const publisher = (entry.repoId === OFFICIAL_REPO_ID ? this.officialKeys : this.keys).get(entry.keyId);
    if (publisher?.publisherId !== entry.publisherId) throw new HostError('PLUGIN_SIGNATURE_INVALID', '请先核对并配置发布者公钥。');
    const response = await this.network.request({ url: entry.url, signal: this.deadline(20_000), authorize: () => {} });
    if (!response.ok) {
      await response.body?.cancel();
      throw new HostError('PLUGIN_UPDATE_FAILED', '无法下载插件包。', true);
    }
    const bytes = await boundedBody(response, MAX_ARTIFACT);
    if (bytes.length !== entry.sizeBytes || sha256(bytes) !== entry.sha256) {
      throw new HostError('PLUGIN_SIGNATURE_INVALID', '下载包的大小或 SHA-256 与商店记录不符。');
    }
    return bytes;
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

export function parseIndex(value: unknown, repoId: string): RegistryEntry[] {
  const input = record(value);
  if (input.schemaVersion !== 1 || !Array.isArray(input.entries) || input.entries.length > 1000) {
    throw new HostError('UNKNOWN', '商店索引格式不支持。');
  }
  const seen = new Set<string>();
  return input.entries.map((raw) => {
    const entry = record(raw);
    const { keyId, version, minAppVersion, sha256, apiVersion, sizeBytes } = entry;
    const id = packageId(entry.id);
    const publisherId = packageId(entry.publisherId);
    const unique = `${id}:${version}`;
    if (!isDigest(keyId) || !isDigest(sha256) || !isVersion(version) || !isVersion(minAppVersion)
      || typeof apiVersion !== 'number' || !Number.isSafeInteger(apiVersion) || apiVersion < 1
      || typeof sizeBytes !== 'number' || !Number.isSafeInteger(sizeBytes) || sizeBytes < 1 || sizeBytes > MAX_ARTIFACT
      || seen.has(unique)) throw new HostError('UNKNOWN', '商店索引条目无效。');
    seen.add(unique);
    return {
      id, publisherId, keyId, version, minAppVersion, sha256, apiVersion, sizeBytes, repoId,
      url: httpsUrl(text(entry.url, 4096)).href,
      name: typeof entry.name === 'string' ? entry.name.trim().slice(0, 120) || id : id,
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
