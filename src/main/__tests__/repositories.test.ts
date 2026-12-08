import { generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { DesktopStorage, StorageEntry } from '../library/storage';
import { readPublisher, sha256 } from '../plugin/artifact';
import { NetworkBroker } from '../plugin/network';
import { OFFICIAL_REPO_ID, OFFICIAL_REPO_URL, Repositories } from '../plugin/repositories';

const officialId = 'com.noramusic.official';
const pluginId = 'com.noramusic.official.sample';
const communityUrl = 'https://community.example/registry.json';
const contentsBase = 'https://api.github.com/repos/NoraMusic/NoraMusic-Plugins/contents/';
const contentsIndex = `${contentsBase}registry.json?ref=main`;

describe('the official plugin repository', () => {
  it('uses only build-pinned keys and retains the last verified index when refresh fails', async () => {
    const official = publisher(officialId);
    const local = publisher(officialId);
    const keys = new Map([[official.keyId, official], [local.keyId, local]]);
    const data = new MemoryStorage();
    const network = new RegistryNetwork();
    const officialEntry = entry(official.keyId, '1.0.0');
    const localEntry = entry(local.keyId, '2.0.0');
    network.indexes.set(communityUrl, [localEntry]);
    const make = () => new Repositories(data, network, keys, '0.1.0', new Map([[official.keyId, official]]));
    const repositories = make();
    await repositories.restore();
    expect(repositories.list()).toEqual([expect.objectContaining({ id: OFFICIAL_REPO_ID, official: true })]);
    expect(repositories.shouldRefreshOfficial()).toBe(true);
    await repositories.sync(OFFICIAL_REPO_ID);
    expect(repositories.list()[0]).toMatchObject({
      lastSync: '尚未同步', pluginCount: 0, lastError: '无法读取商店索引（HTTP 503）。暂无可用缓存。',
    });

    network.indexes.set(OFFICIAL_REPO_URL, [officialEntry, localEntry]);
    await repositories.sync(OFFICIAL_REPO_ID);
    await repositories.add('社区源', communityUrl);
    expect(repositories.find(pluginId)).toMatchObject({ repoId: OFFICIAL_REPO_ID, keyId: official.keyId, version: '1.0.0' });
    expect(repositories.list()[0].pluginCount).toBe(1);
    await expect(repositories.remove(OFFICIAL_REPO_ID)).rejects.toThrow();

    network.indexes.delete(OFFICIAL_REPO_URL);
    await repositories.sync(OFFICIAL_REPO_ID);
    const restored = make();
    await restored.restore();
    expect(restored.find(pluginId)?.version).toBe('1.0.0');
    expect(restored.list()[0].lastError).toContain('已保留上次有效结果');
  });

  it('keeps the official cache through the repository rename and a failed refresh', async () => {
    const official = publisher(officialId);
    const keys = new Map([[official.keyId, official]]);
    const data = new MemoryStorage();
    const network = new RegistryNetwork();
    const previousEntry = { ...entry(official.keyId, '1.0.0'), repoId: OFFICIAL_REPO_ID };
    await data.write([{
      namespace: 'pluginRepo', id: OFFICIAL_REPO_ID,
      value: {
        dto: {
          id: OFFICIAL_REPO_ID, name: 'NoraMusic 官方插件', official: true, enabled: true,
          url: 'https://raw.githubusercontent.com/mynora-dot/NoraMusic-Plugins/main/registry.json',
          lastSync: new Date().toISOString(), lastError: null, pluginCount: 1,
        },
        entries: [previousEntry], etag: '"previous-index"',
      },
    }]);
    const make = () => new Repositories(data, network, keys, '0.1.0', keys);
    const repositories = make();
    await repositories.restore();
    expect(repositories.find(pluginId)).toEqual(previousEntry);
    expect(repositories.list()[0]).toMatchObject({ id: OFFICIAL_REPO_ID, url: OFFICIAL_REPO_URL, pluginCount: 1 });
    expect(repositories.shouldRefreshOfficial()).toBe(true);
    await repositories.sync(OFFICIAL_REPO_ID);
    expect(network.requests[0]).toEqual({ url: OFFICIAL_REPO_URL, headers: {} });
    expect(network.requests[1]?.url).toBe(contentsIndex);

    const withoutPins = new Repositories(data, network, keys, '0.1.0');
    await withoutPins.restore();
    expect(withoutPins.list()[0]).toMatchObject({ id: OFFICIAL_REPO_ID, url: OFFICIAL_REPO_URL, enabled: false, pluginCount: 0 });
    expect(withoutPins.shouldRefreshOfficial()).toBe(false);
    expect(withoutPins.find(pluginId)).toBeUndefined();
    await withoutPins.sync(OFFICIAL_REPO_ID);
    expect(network.requests).toHaveLength(2);

    const reopened = make();
    await reopened.restore();
    expect(reopened.find(pluginId)).toEqual(previousEntry);
    expect(reopened.list()[0]).toMatchObject({
      url: OFFICIAL_REPO_URL, lastError: '无法读取商店索引（HTTP 503）。已保留上次有效结果。',
    });
    network.indexes.set(OFFICIAL_REPO_URL, [entry(official.keyId, '2.0.0')]);
    await reopened.sync(OFFICIAL_REPO_ID);
    expect(reopened.find(pluginId)?.version).toBe('2.0.0');
  });

  it('uses GitHub Contents when the Raw connection resets and still verifies the downloaded package', async () => {
    const official = publisher(officialId);
    const keys = new Map([[official.keyId, official]]);
    const network = new RegistryNetwork();
    const ref = 'b350d48049e9b91e4e99b626afb50c2779c8b4fc';
    const rawBase = new URL('../', OFFICIAL_REPO_URL).href;
    const packageContents = `${contentsBase}packages/sample.nmp?ref=${ref}`;
    const bytes = Uint8Array.of(0, 1, 2, 3);
    const officialEntry = {
      ...entry(official.keyId, '1.0.0'),
      url: `${rawBase}${ref}/packages/sample.nmp`,
      sha256: sha256(bytes),
      sizeBytes: bytes.length,
    };
    network.responses.set(OFFICIAL_REPO_URL, () => {
      throw Object.assign(new Error('connection reset'), { code: 'ECONNRESET' });
    });
    network.indexes.set(contentsIndex, [officialEntry]);
    network.responses.set(packageContents, () => new Response(bytes));

    const repositories = new Repositories(new MemoryStorage(), network, keys, '0.1.0', keys);
    await repositories.restore();
    await repositories.sync(OFFICIAL_REPO_ID);
    expect(repositories.list()[0]).toMatchObject({ lastError: null, pluginCount: 1 });
    const candidate = repositories.find(pluginId)!;
    expect(candidate.url).toBe(officialEntry.url);
    await expect(repositories.download(candidate)).resolves.toEqual(Buffer.from(bytes));
    expect(network.requests.map(({ url }) => url)).toEqual([OFFICIAL_REPO_URL, contentsIndex, packageContents]);
    expect(network.requests[1].headers?.accept).toBe('application/vnd.github.raw+json');

    network.responses.set(packageContents, () => new Response(Uint8Array.of(0, 1, 2, 4)));
    await expect(repositories.download(candidate)).rejects.toMatchObject({ code: 'PLUGIN_SIGNATURE_INVALID' });
  });

  it('reuses a cached ETag only on the endpoint that supplied it', async () => {
    const official = publisher(officialId);
    const keys = new Map([[official.keyId, official]]);
    const data = new MemoryStorage();
    const network = new RegistryNetwork();
    const entries = [entry(official.keyId, '1.0.0')];
    network.responses.set(contentsIndex, () => Response.json({ schemaVersion: 1, entries }, { headers: { etag: '"contents-cache"' } }));
    const make = () => new Repositories(data, network, keys, '0.1.0', keys);
    const initial = make();
    await initial.restore();
    await initial.sync(OFFICIAL_REPO_ID);

    const reopened = make();
    await reopened.restore();
    network.responses.set(contentsIndex, () => new Response(null, { status: 304 }));
    await reopened.sync(OFFICIAL_REPO_ID);
    expect(network.requests.at(-1)).toMatchObject({ url: contentsIndex, headers: { 'if-none-match': '"contents-cache"' } });
    expect(reopened.find(pluginId)?.version).toBe('1.0.0');

    network.responses.delete(contentsIndex);
    network.indexes.set(OFFICIAL_REPO_URL, [entry(official.keyId, '2.0.0')]);
    await reopened.sync(OFFICIAL_REPO_ID);
    expect(network.requests.at(-1)).toEqual({ url: OFFICIAL_REPO_URL, headers: {} });
    expect(reopened.find(pluginId)?.version).toBe('2.0.0');
  });
});

class MemoryStorage implements DesktopStorage {
  readonly rows = new Map<string, unknown>();
  async read<T>(): Promise<T[]> { return structuredClone([...this.rows.values()]) as T[]; }
  async write(entries: StorageEntry[]): Promise<void> {
    for (const { id, value } of entries) {
      if (value === undefined) this.rows.delete(id);
      else this.rows.set(id, structuredClone(value));
    }
  }
}

class RegistryNetwork extends NetworkBroker {
  readonly indexes = new Map<string, ReturnType<typeof entry>[]>();
  readonly responses = new Map<string, () => Response>();
  readonly requests: Array<Pick<Parameters<NetworkBroker['request']>[0], 'url' | 'headers'>> = [];
  override async request({ url, authorize, headers }: Parameters<NetworkBroker['request']>[0]): Promise<Response> {
    this.requests.push({ url, headers });
    authorize(new URL(url).origin);
    const respond = this.responses.get(url);
    if (respond) return respond();
    const entries = this.indexes.get(url);
    return entries ? Response.json({ schemaVersion: 1, entries }) : new Response(null, { status: 503 });
  }
}

function publisher(publisherId: string) {
  const { publicKey } = generateKeyPairSync('ed25519');
  return readPublisher({
    publisherId, name: '测试发行方', spki: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
  });
}

function entry(keyId: string, version: string) {
  return {
    id: pluginId, publisherId: officialId, keyId, version, minAppVersion: '0.1.0', apiVersion: 1,
    name: '测试曲库', kind: 'catalog', url: `https://packages.example/sample-${version}.nmp`, sizeBytes: 1, sha256: sha256('fixture'),
  };
}
