import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { CatalogService } from '../catalog/catalogService';
import { LibraryService } from '../library/libraryService';
import * as artifacts from '../plugin/artifact';
import type { NmpManifest } from '../plugin/manifest';
import { NetworkBroker } from '../plugin/network';
import { PluginService } from '../plugin/pluginService';
import { remoteTestStorage } from './testStorage';

afterEach(() => vi.restoreAllMocks());

async function restoredCatalogs() {
  const { storage } = remoteTestStorage();
  const packages = new Map<string, artifacts.NmpArtifact>();
  const manifests = Array.from({ length: 6 }, (_, index): NmpManifest => ({
    formatVersion: 1, apiVersion: 1, id: `test.catalog.p${index}`, publisherId: 'test.catalog',
    name: `曲库 ${index}`, version: '1.0.0', minAppVersion: '0.1.0', kind: 'catalog', entry: 'index.js',
    storageSchemaVersion: 1, providers: [{ key: 'main', platforms: ['kw'], methods: ['search'] }],
  }));
  await storage.write(manifests.map((manifest, index) => {
    const digest = String(index).padStart(64, '0');
    const principal = `local:${digest}`;
    packages.set(digest, { manifest, digest, principal, source: manifest.id });
    return {
      namespace: 'plugin', id: manifest.id,
      value: { active: { manifest, digest, principal, origin: 'localUnsigned', publisherName: '测试发布者' }, enabled: true, repoId: '', grants: [] },
    };
  }));
  vi.spyOn(artifacts, 'readBoundedFile').mockImplementation(async (path) => {
    const digest = path.slice(-68, -4);
    if (!packages.has(digest)) throw new Error('No such fixture');
    return Buffer.from(digest);
  });
  vi.spyOn(artifacts, 'inspectArtifact').mockImplementation(async (bytes) => packages.get(bytes.toString())!);

  let releaseSetup!: () => void;
  const setupGate = new Promise<void>((resolve) => { releaseSetup = resolve; });
  const setups: string[] = [];
  let running = 0;
  let peak = 0;
  const root = await mkdtemp(join(tmpdir(), 'nora-plugin-startup-'));
  const library = new LibraryService(storage, root, () => {});
  const service = new PluginService({
    root, storage, version: '0.1.5', catalog: new CatalogService(library),
    network: new NetworkBroker(), changed: () => {}, sourceInvalidated: () => {},
    transport: () => {
      peak = Math.max(peak, ++running);
      let receive: (message: unknown) => void;
      return {
        onMessage: (listener) => { receive = listener; },
        onExit: () => {},
        kill: () => { running--; },
        post: (message) => {
          const { wire, session, id, source } = message as { wire: number; session: string; id: number; source: string };
          setups.push(source);
          void setupGate.then(() => receive({
            type: 'result', wire, session, id, encoded: JSON.stringify([{ key: 'main', methods: ['search'] }]),
          }));
        },
      };
    },
  });
  const close = async () => {
    releaseSetup();
    try { await service.close(); }
    finally { await rm(root, { recursive: true, force: true }); }
  };
  return { service, setups, releaseSetup, peak: () => peak, close };
}

it('restores six enabled catalogs while four guest processes are occupied', async () => {
  const { service, setups, releaseSetup, peak, close } = await restoredCatalogs();
  const plugins = () => service.list().plugins;
  try {
    await service.restore();
    expect(setups).toHaveLength(4);
    expect(plugins().map(({ state }) => state)).toEqual(Array(6).fill('starting'));

    releaseSetup();
    await vi.waitFor(() => {
      expect(plugins().map(({ state }) => state)).toEqual(Array(6).fill('ready'));
    });
    expect(setups).toHaveLength(6);
    expect(peak()).toBe(4);
  } finally {
    await close();
  }
});

it('cancels queued startup when the user disables that catalog', async () => {
  const { service, setups, releaseSetup, close } = await restoredCatalogs();
  const pluginId = 'test.catalog.p4';
  const plugin = (id: string) => service.list().plugins.find((entry) => entry.id === id);
  try {
    await service.restore();
    expect(plugin(pluginId)?.state).toBe('starting');
    await service.setEnabled({ pluginId, enabled: false });

    releaseSetup();
    await vi.waitFor(() => expect(plugin('test.catalog.p5')?.state).toBe('ready'));
    expect(plugin(pluginId)).toMatchObject({ desiredEnabled: false, state: 'installedDisabled' });
    expect(setups).not.toContain(pluginId);
  } finally {
    await close();
  }
});
