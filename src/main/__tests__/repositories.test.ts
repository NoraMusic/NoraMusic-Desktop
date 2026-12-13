import { generateKeyPairSync, sign } from 'node:crypto';
import { readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { crc32 } from 'node:zlib';
import { expect, it, onTestFinished, vi } from 'vitest';
import { CatalogService } from '../catalog/catalogService';
import { SHIPHUB_APP_PATH, ShipHubClient } from '../distribution/shipHub';
import { LibraryService } from '../library/libraryService';
import { canonicalArtifact, readPublisher, sha256 } from '../plugin/artifact';
import type { NmpManifest } from '../plugin/manifest';
import { NetworkBroker } from '../plugin/network';
import { PluginService } from '../plugin/pluginService';
import { OFFICIAL_REPO_ID } from '../plugin/repositories';
import { remoteTestStorage } from './testStorage';
import { mockShipHub, sendJson } from './shipHubFixture';

const pluginId = 'com.noramusic.catalog.example';
const assetId = 'asset/id example';
const sourceId = 'com.noramusic.source.example';
const publisherId = 'com.noramusic';
const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle r="4"/></svg>';
const originPermission = {
  name: 'net.https', reason: '读取曲库', key: 'http', required: true, origins: ['https://catalog.example'],
};

async function fixture() {
  let version = '1.0.0';
  let bytes = nmp(version);
  let digest: string | undefined = sha256(bytes);
  let failedList = false;
  const requests: URL[] = [];
  const listURL = `${SHIPHUB_APP_PATH}/assets`;
  const detailURL = `${listURL}/plugin/${encodeURIComponent(assetId)}`;
  const { root, origin } = await mockShipHub((url, response) => {
    requests.push(url);
    if (url.pathname === listURL) {
      if (failedList) { response.writeHead(503).end(); return; }
      const page = Number(url.searchParams.get('page') || 1);
      const items = page === 1 ? [{
        id: assetId, name: '官方测试曲库', version, description: '来自 ShipHub 的曲库', category: 'plugin', tags: ['精品', '搜索'],
        min_app_version: '0.1.0', preview: { icon_url: '/unused.svg' },
        payload: { plugin_id: pluginId, kind: 'catalog', icon_svg: svg, publisher_id: publisherId },
      }] : page === 2 ? [{
        id: sourceId, name: '测试音源', version: '0.3.0', min_app_version: '0.1.1',
        payload: { kind: 'source', icon_svg: '<svg><script>ignored</script></svg>' }, preview: { icon_url: '/preview.svg' },
      }] : [{ id: 'future', name: '需要升级', version: '1.0.0', min_app_version: '10.0.0' }];
      sendJson(response, { items, total: 3, page, page_size: 1 });
    } else if (url.pathname === detailURL) {
      sendJson(response, { version, size_bytes: bytes.length, download_url: '/signed?signature=temporary', sha256: digest });
    } else if (url.pathname === '/signed') {
      response.writeHead(302, { location: '/oss/package.nmp' }).end();
    } else if (url.pathname === '/oss/package.nmp') {
      response.writeHead(200, { 'content-length': bytes.length }).end(bytes);
    } else if (url.pathname === '/preview.svg') {
      response.writeHead(200, { 'content-type': 'image/svg+xml' }).end(svg);
    } else {
      response.writeHead(404).end();
    }
  });
  const { storage, rows } = remoteTestStorage();
  const network = new NetworkBroker();
  const pluginsRoot = join(root, 'plugins');
  const keys = new Map();
  const catalog = new CatalogService(new LibraryService(storage, root, () => {}));
  const runnerStart = vi.fn();
  const makeService = () => new PluginService({
    root: pluginsRoot, storage, version: '0.1.5', network, catalog, keys,
    platform: 'darwin', shipHub: new ShipHubClient(network, origin, root), changed: () => {}, sourceInvalidated: () => {},
    transport: () => {
      let receive: (message: unknown) => void;
      return {
        onMessage: (listener) => { receive = listener; },
        onExit: () => {},
        kill: () => {},
        post: (message) => {
          const { wire, session, id } = message as { wire: number; session: string; id: number };
          runnerStart();
          queueMicrotask(() => receive({
            type: 'result', wire, session, id, encoded: JSON.stringify([{ key: 'main', methods: ['search'] }]),
          }));
        },
      };
    },
  });
  const service = makeService();
  await service.restore();
  onTestFinished(() => service.close());
  return {
    root, origin, requests, listURL, detailURL, service, rows, runnerStart, keys, makeService,
    setListFailure: () => { failedList = true; },
    servePackage: (newVersion: string, content: Buffer, expectedSha: string | null = sha256(content)) => {
      version = newVersion; bytes = content; digest = expectedSha ?? undefined;
    },
  };
}

it('loads compatible official plugins across pages and caches metadata without using download URLs', async () => {
  const { service, origin, requests, listURL, makeService, setListFailure } = await fixture();
  expect(service.list().repos[0]).toMatchObject({ id: OFFICIAL_REPO_ID, official: true, url: origin + listURL });
  const snapshot = await service.syncRepo({ repoId: OFFICIAL_REPO_ID });
  expect(requests.map(({ pathname }) => pathname)).toEqual([listURL, listURL, listURL]);
  expect(Object.fromEntries(requests[0].searchParams)).toEqual({
    category: 'plugin', platform: 'macos', app_version: '0.1.5', include_shared: 'false',
  });
  expect(snapshot.store).toEqual([
    expect.objectContaining({
      id: pluginId, name: '官方测试曲库', description: '来自 ShipHub 的曲库', version: '1.0.0', kind: 'catalog',
      official: true, tags: ['精品', '搜索'], installed: false, minAppVersion: '0.1.0', icon: expect.stringMatching(/^data:image\/svg\+xml;base64,/),
    }),
    expect.objectContaining({ id: sourceId, kind: 'source', icon: expect.stringMatching(/^\/plugin-icon\//), minAppVersion: '0.1.1' }),
  ]);
  const previewId = snapshot.store?.[1].icon?.split('/').at(-1) ?? '';
  await expect(service.readStoreIcon(previewId)).resolves.toMatchObject({ mime: 'image/svg+xml', bytes: Buffer.from(svg) });
  expect(requests.at(-1)?.pathname).toBe('/preview.svg');
  await expect(service.removeRepo({ repoId: OFFICIAL_REPO_ID })).rejects.toThrow('无法移除');

  setListFailure();
  await service.syncRepo({ repoId: OFFICIAL_REPO_ID });
  const reopened = makeService();
  onTestFinished(() => reopened.close());
  await reopened.restore();
  expect(reopened.list().store?.map(({ id }) => id)).toEqual([pluginId, sourceId]);
  expect(reopened.list().repos[0].lastError).toContain('已保留上次有效结果');
});

it('installs an unsigned package through the detail URL and hot upgrades only after permission approval', async () => {
  const { service, requests, detailURL, servePackage, runnerStart, root } = await fixture();
  await service.syncRepo({ repoId: OFFICIAL_REPO_ID });
  const installed = await service.installFromStore({ pluginId });
  expect(installed.store?.[0]).toMatchObject({
    version: '1.0.0', installed: true, hasUpdate: false, official: true, state: 'installedDisabled',
  });
  expect(requests.slice(-3).map(({ pathname }) => pathname)).toEqual([detailURL, '/signed', '/oss/package.nmp']);
  expect(runnerStart).not.toHaveBeenCalled();
  await service.setEnabled({ pluginId, enabled: true });
  expect(runnerStart).toHaveBeenCalledTimes(1);

  servePackage('1.1.0', nmp('1.1.0', [originPermission]));
  const available = await service.syncRepo({ repoId: OFFICIAL_REPO_ID });
  expect(available.store?.[0]).toMatchObject({ version: '1.0.0', storeVersion: '1.1.0', candidateVersion: '1.1.0', hasUpdate: true });
  await expect(service.updatePlugin({ pluginId })).rejects.toMatchObject({ code: 'PLUGIN_PERMISSION_REQUIRED' });
  expect(service.list().plugins[0]).toMatchObject({
    version: '1.0.0', state: 'ready', permissions: [{ key: 'http', granted: false, isNewInCandidate: true }],
  });
  expect(runnerStart).toHaveBeenCalledTimes(1);
  const updated = await service.updatePlugin({ pluginId, approveNewPermissions: true });
  expect(updated.store?.[0]).toMatchObject({ version: '1.1.0', hasUpdate: false, state: 'ready' });
  expect(updated.plugins[0]).toMatchObject({ previousVersion: '1.0.0', permissions: [{ key: 'http', granted: true }] });
  expect(runnerStart).toHaveBeenCalledTimes(2);
  expect(requests.filter(({ pathname }) => pathname === detailURL)).toHaveLength(2);
  expect(await readdir(root)).toEqual(['plugins']);
});

it.each(['absent', 'mismatched'])('rejects a plugin with %s SHA256 and leaves no temporary or installed package', async (issue) => {
  const { service, rows, root, requests, detailURL, servePackage } = await fixture();
  servePackage('1.0.0', nmp('1.0.0'), issue === 'absent' ? null : '0'.repeat(64));
  await service.syncRepo({ repoId: OFFICIAL_REPO_ID });
  await expect(service.installFromStore({ pluginId })).rejects.toMatchObject({
    code: 'PLUGIN_SIGNATURE_INVALID', message: expect.stringContaining('SHA256'),
  });
  expect(requests.slice(3).map(({ pathname }) => pathname)).toEqual(
    issue === 'absent' ? [detailURL] : [detailURL, '/signed', '/oss/package.nmp'],
  );
  expect(await readdir(root)).toEqual([]);
  expect(rows.has(`plugin:${pluginId}`)).toBe(false);
  expect(service.list().store?.[0].installed).toBe(false);
});

it('verifies Ed25519 signatures when present even if the download passes SHA256', async () => {
  const { service, keys, servePackage, rows } = await fixture();
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const publisher = readPublisher({
    publisherId, name: 'NoraMusic', spki: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
  });
  keys.set(publisher.keyId, publisher);
  const files = nmpFiles('1.0.0');
  files.set('signature.json', Buffer.from(JSON.stringify({
    alg: 'Ed25519', keyId: publisher.keyId, signature: sign(null, canonicalArtifact(files), privateKey).toString('base64'),
  })));
  const valid = zip(files);
  files.set('index.js', Buffer.from('modified after signing'));
  servePackage('1.0.0', zip(files));
  await service.syncRepo({ repoId: OFFICIAL_REPO_ID });
  await expect(service.installFromStore({ pluginId })).rejects.toMatchObject({ code: 'PLUGIN_SIGNATURE_INVALID' });
  expect(rows.has(`plugin:${pluginId}`)).toBe(false);
  servePackage('1.0.0', valid);
  const snapshot = await service.installFromStore({ pluginId });
  expect(snapshot.plugins[0]).toMatchObject({ installed: true, publisherName: 'NoraMusic' });
});

it('keeps local import available and compares local versions against the official listing', async () => {
  const { service, root, servePackage } = await fixture();
  const filePath = join(root, 'local.nmp');
  await writeFile(filePath, nmp('0.9.0'));
  const preflight = await service.preflightImport({ filePath, fileName: 'local.nmp', senderId: 7 });
  expect(preflight.plugin).toMatchObject({ installSource: 'localUnsigned' });
  await service.confirmLocalInstall({ operationId: preflight.operationId, senderId: 7 });
  servePackage('1.0.0', nmp('1.0.0'));
  const available = await service.syncRepo({ repoId: OFFICIAL_REPO_ID });
  expect(available.store?.[0]).toMatchObject({ installed: true, version: '0.9.0', storeVersion: '1.0.0', hasUpdate: true });
  const updated = await service.updatePlugin({ pluginId });
  expect(updated.plugins[0]).toMatchObject({ version: '1.0.0', official: true, repoId: OFFICIAL_REPO_ID, installSource: 'store' });
});

function nmp(version: string, permissions?: NmpManifest['permissions']): Buffer {
  return zip(nmpFiles(version, permissions));
}

function nmpFiles(version: string, permissions?: NmpManifest['permissions']): Map<string, Buffer> {
  const manifest: NmpManifest = {
    id: pluginId, publisherId, version, name: '包内测试曲库', minAppVersion: '0.1.0',
    formatVersion: 1, apiVersion: 1, storageSchemaVersion: 1, kind: 'catalog', entry: 'index.js',
    providers: [{ key: 'main', methods: ['search'], platforms: ['kw'] }], permissions,
  };
  return new Map([['manifest.json', Buffer.from(JSON.stringify(manifest))], ['index.js', Buffer.from('/* mock guest */')]]);
}

// The fixture needs only stored files, with no archive dependencies beyond the app's ZIP reader.
function zip(files: Map<string, Buffer>): Buffer {
  const local: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const [path, contents] of files) {
    const name = Buffer.from(path);
    const checksum = crc32(contents);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt32LE(checksum, 14);
    header.writeUInt32LE(contents.length, 18);
    header.writeUInt32LE(contents.length, 22);
    header.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(contents.length, 20);
    central.writeUInt32LE(contents.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    local.push(header, name, contents);
    directory.push(central, name);
    offset += header.length + name.length + contents.length;
  }
  const entries = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.size, 8);
  end.writeUInt16LE(files.size, 10);
  end.writeUInt32LE(entries.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, entries, end]);
}
