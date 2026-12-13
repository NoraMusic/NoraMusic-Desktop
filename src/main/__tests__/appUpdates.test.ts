import { readFile, readdir } from 'node:fs/promises';
import { basename } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import type { AppUpdateState } from '../../shared/updates';
import { AppUpdateService } from '../distribution/appUpdates';
import { SHIPHUB_APP_PATH, ShipHubClient } from '../distribution/shipHub';
import { sha256 } from '../plugin/artifact';
import { NetworkBroker } from '../plugin/network';
import { mockShipHub, sendJson } from './shipHubFixture';

const installer = Buffer.from('fake test installer bytes');

afterEach(() => vi.unstubAllEnvs());

async function fixture({
  sha = sha256(installer).toUpperCase(), filename = 'NoraMusic-Setup.exe', force = true,
  hasUpdate = true, latestVersion = '1.2.0',
} = {}) {
  const requests: URL[] = [];
  const { root, origin } = await mockShipHub((url, response) => {
    requests.push(url);
    if (url.pathname === `${SHIPHUB_APP_PATH}/updates/latest`) {
      sendJson(response, hasUpdate ? {
        has_update: true, force_update: force, min_supported_version: '1.1.0', latest_version: latestVersion,
        changelog: '新版本说明\n修复播放问题',
        asset: { file_name: filename, size_bytes: installer.length, sha256: sha, download_url: '/download?signature=mock' },
      } : { has_update: false });
    } else if (url.pathname === '/download') {
      response.writeHead(302, { location: '/oss/installer' }).end();
    } else if (url.pathname === '/oss/installer') {
      response.writeHead(200).write(installer.subarray(0, 4));
      setTimeout(() => response.end(installer.subarray(4)), 25);
    } else {
      response.writeHead(404).end();
    }
  });
  vi.stubEnv('SHIPHUB_BASE_URL', `${origin}/`);
  const states: AppUpdateState[] = [];
  const openInstaller = vi.fn(async (path: string) => {
    expect(basename(path)).toBe(filename);
    expect(await readFile(path)).toEqual(installer);
    return '';
  });
  const quit = vi.fn();
  const service = new AppUpdateService({
    shipHub: new ShipHubClient(new NetworkBroker(), undefined, root),
    platform: 'win32', arch: 'ia32', currentVersion: '1.0.0', changed: (state) => states.push(state), openInstaller, quit,
  });
  return { service, requests, states, root, openInstaller, quit };
}

it('checks the requested platform and channel, then streams a redirected installer and reports progress', async () => {
  const { service, requests, states, openInstaller, quit } = await fixture();
  const [check, sameCheck] = await Promise.all([service.check(), service.check()]);
  expect(sameCheck).toEqual(check);
  expect(requests).toHaveLength(1);
  expect(Object.fromEntries(requests[0].searchParams)).toEqual({
    platform: 'windows', arch: 'x86', current_version: '1.0.0', channel: 'stable',
  });
  expect(check.release).toMatchObject({
    latestVersion: '1.2.0', forceUpdate: true, minSupportedVersion: '1.1.0', changelog: '新版本说明\n修复播放问题',
  });
  expect(check.release).not.toHaveProperty('url');
  expect(openInstaller).not.toHaveBeenCalled();

  await expect(service.install(check.release!.id)).resolves.toMatchObject({ phase: 'opened', downloadedBytes: installer.length });
  expect(requests.slice(1).map(({ pathname }) => pathname)).toEqual(['/download', '/oss/installer']);
  expect(states.some(({ phase, downloadedBytes }) => phase === 'downloading' && downloadedBytes > 0 && downloadedBytes < installer.length))
    .toBe(true);
  expect(states.map(({ phase }) => phase)).toEqual(expect.arrayContaining(['verifying', 'opening', 'opened']));
  expect(openInstaller).toHaveBeenCalledTimes(1);
  expect(quit).toHaveBeenCalledTimes(1);
});

it('deletes a mismatched installer and blocks both launch and quit', async () => {
  const { service, root, openInstaller, quit } = await fixture({ sha: '0'.repeat(64) });
  const { release } = await service.check();
  await expect(service.install(release!.id)).rejects.toMatchObject({ code: 'APP_UPDATE_FAILED', message: expect.stringContaining('SHA256') });
  expect(service.read().phase).toBe('error');
  expect(await readdir(root)).toEqual([]);
  expect(openInstaller).not.toHaveBeenCalled();
  expect(quit).not.toHaveBeenCalled();
});

it.each([{ hasUpdate: false }, { latestVersion: '0.9.9' }])('does not stage an installer when no newer release is offered (%j)', async (options) => {
  const { service, requests } = await fixture(options);
  expect((await service.check()).release).toBeUndefined();
  await expect(service.install('unissued-token')).rejects.toMatchObject({ code: 'APP_UPDATE_FAILED' });
  expect(requests).toHaveLength(1);
});

it.each([{ sha: '' }, { filename: '../NoraMusic-Setup.exe' }])('rejects unsafe installer metadata before requesting bytes (%j)', async (options) => {
  const { service, requests, root, openInstaller } = await fixture(options);
  await expect(service.check()).rejects.toMatchObject({ code: 'APP_UPDATE_FAILED' });
  expect(requests).toHaveLength(1);
  expect(await readdir(root)).toEqual([]);
  expect(openInstaller).not.toHaveBeenCalled();
});
