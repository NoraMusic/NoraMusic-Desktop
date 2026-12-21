import { readFile, readdir } from 'node:fs/promises';
import type { ServerResponse } from 'node:http';
import { basename } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import type { AppUpdateState } from '../../shared/updates';
import { AppUpdateService } from '../distribution/appUpdates';
import { SHIPHUB_APP_PATH, ShipHubClient } from '../distribution/shipHub';
import { sha256 } from '../plugin/artifact';
import { NetworkBroker } from '../plugin/network';
import { mockShipHub, sendJson } from './shipHubFixture';

const installer = Buffer.from('fake test installer bytes');

afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

async function fixture({
  sha = sha256(installer).toUpperCase(), filename = 'NoraMusic-Setup.exe', force = true,
  hasUpdate = true, latestVersion = '1.2.0', serve, expire = false, refreshedSha = sha, arch = 'x86',
}: {
  sha?: string; filename?: string; force?: boolean; hasUpdate?: boolean; latestVersion?: string;
  serve?: (response: ServerResponse) => void; expire?: boolean; refreshedSha?: string; arch?: string;
} = {}) {
  const requests: URL[] = [];
  let checks = 0;
  const { root, origin } = await mockShipHub((url, response) => {
    requests.push(url);
    if (url.pathname === `${SHIPHUB_APP_PATH}/updates/latest`) {
      checks++;
      sendJson(response, hasUpdate ? {
        has_update: true, force_update: force, min_supported_version: '1.1.0', latest_version: latestVersion,
        changelog: '新版本说明\n修复播放问题',
        asset: {
          platform: 'windows', arch, file_name: filename, size_bytes: installer.length, sha256: checks === 1 ? sha : refreshedSha,
          download_url: expire && checks === 1 ? '/expired' : '/download?signature=mock',
        },
      } : { has_update: false });
    } else if (url.pathname === '/expired') {
      response.writeHead(410).end();
    } else if (url.pathname === '/download') {
      response.writeHead(302, { location: '/oss/installer' }).end();
    } else if (url.pathname === '/oss/installer') {
      if (serve) return serve(response);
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
  const network = new NetworkBroker();
  const service = new AppUpdateService({
    shipHub: new ShipHubClient(network, undefined, root),
    platform: 'win32', arch: 'ia32', currentVersion: '1.0.0', changed: (state) => states.push(state), openInstaller, quit,
  });
  return { service, requests, states, root, openInstaller, quit, network };
}

it('checks the requested platform and channel, then streams a redirected installer and reports progress', async () => {
  const { service, requests, states, openInstaller, quit } = await fixture();
  const [check, sameCheck] = await Promise.all([service.check(), service.check()]);
  expect(sameCheck).toEqual(check);
  expect(requests).toHaveLength(1);
  expect(Object.fromEntries(requests[0].searchParams)).toEqual({
    platform: 'windows', arch: 'x86', current_version: '1.0.0', channel: 'stable', formats: 'exe,msi',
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

it('keeps an active transfer alive beyond the ordinary request deadline', async () => {
  const { service, openInstaller } = await fixture({ serve(response) {
    response.write(installer.subarray(0, 4));
    setTimeout(() => response.end(installer.subarray(4)), 150);
  } });
  const { release } = await service.check();
  // Compress long wall-clock deadlines without changing socket inactivity timers.
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms => timeout(ms >= 60_000 ? 50 : ms));
  await expect(service.install(release!.id)).resolves.toMatchObject({ phase: 'opened' });
  expect(openInstaller).toHaveBeenCalledOnce();
});

it.each(['resume', 'full', 'bad offset', 'bad total', 'corrupt'] as const)(
  'reopens the gateway after a disconnect and checks the resumed installer (%s)', async mode => {
    const ranges: Array<string | undefined> = [];
    const { service, requests, root, openInstaller, quit } = await fixture({ serve(response) {
      ranges.push(response.req.headers.range);
      if (ranges.length === 1) {
        response.writeHead(200, { 'content-length': installer.length }).write(installer.subarray(0, 4));
        setTimeout(() => response.destroy(), 40);
        return;
      }
      if (mode === 'full') {
        response.writeHead(200).end(installer);
        return;
      }
      const start = mode === 'bad offset' ? 3 : 4;
      const total = mode === 'bad total' ? installer.length + 1 : installer.length;
      response.writeHead(206, { 'content-range': `bytes ${start}-${installer.length - 1}/${total}` })
        .end(mode === 'corrupt' ? Buffer.alloc(installer.length - 4) : installer.subarray(4));
    } });
    const { release } = await service.check();
    const install = service.install(release!.id);
    if (mode === 'resume' || mode === 'full') {
      await expect(install).resolves.toMatchObject({ phase: 'opened', downloadedBytes: installer.length });
      expect(openInstaller).toHaveBeenCalledOnce();
    } else {
      await expect(install).rejects.toThrow(mode === 'corrupt' ? /SHA256/ : /续传范围/);
      expect(openInstaller).not.toHaveBeenCalled();
      expect(quit).not.toHaveBeenCalled();
      expect(await readdir(root)).toEqual([]);
    }
    expect(ranges).toEqual([undefined, 'bytes=4-']);
    expect(requests.filter(request => request.pathname === '/download')).toHaveLength(2);
  },
);

it('refreshes a short-lived URL but refuses to switch releases on refresh', async () => {
  const first = await fixture({ expire: true });
  const check = await first.service.check();
  await expect(first.service.install(check.release!.id)).resolves.toMatchObject({ phase: 'opened' });
  expect(first.openInstaller).toHaveBeenCalledOnce();

  const changed = await fixture({ expire: true, refreshedSha: 'a'.repeat(64) });
  const second = await changed.service.check();
  await expect(changed.service.install(second.release!.id)).rejects.toThrow('更新包已变化');
  expect(changed.openInstaller).not.toHaveBeenCalled();
  expect(changed.requests.some(({ pathname }) => pathname === '/download')).toBe(false);
});

it('bounds retries for a stalled response, reports a timeout, and deletes the partial installer', async () => {
  const { service, root, network, openInstaller, requests } = await fixture({ serve(response) {
    if (!response.req.headers.range) response.writeHead(200).write(installer.subarray(0, 4));
    else response.writeHead(206, { 'content-range': `bytes 4-${installer.length - 1}/${installer.length}` }).flushHeaders();
  } });
  const { release } = await service.check();
  const request = network.request.bind(network);
  vi.spyOn(network, 'request').mockImplementation(options => request({ ...options, idleTimeoutMs: 100 }));
  await expect(service.install(release!.id)).rejects.toThrow('超时');
  expect(requests.filter(({ pathname }) => pathname === '/download')).toHaveLength(4);
  expect(openInstaller).not.toHaveBeenCalled();
  expect(await readdir(root)).toEqual([]);
}, 10_000);

it('cancels a stalled transfer on shutdown without retrying or keeping an incomplete file', async () => {
  const { service, root, openInstaller, requests } = await fixture({ serve(response) {
    response.writeHead(200).write(installer.subarray(0, 4));
  } });
  const { release } = await service.check();
  const result = expect(service.install(release!.id)).rejects.toMatchObject({ code: 'APP_UPDATE_FAILED' });
  await vi.waitFor(() => expect(service.read().downloadedBytes).toBe(4));
  await service.close();
  await result;
  expect(requests.filter(({ pathname }) => pathname === '/download')).toHaveLength(1);
  expect(openInstaller).not.toHaveBeenCalled();
  expect(await readdir(root)).toEqual([]);
});

it.each([{ hasUpdate: false }, { latestVersion: '0.9.9' }])('does not stage an installer when no newer release is offered (%j)', async (options) => {
  const { service, requests } = await fixture(options);
  expect((await service.check()).release).toBeUndefined();
  await expect(service.install('unissued-token')).rejects.toMatchObject({ code: 'APP_UPDATE_FAILED' });
  expect(requests).toHaveLength(1);
});

it.each([{ sha: '' }, { filename: '../NoraMusic-Setup.exe' }, { filename: 'app-win.zip' }, { arch: 'arm64' }])('rejects unsafe installer metadata before requesting bytes (%j)', async (options) => {
  const { service, requests, root, openInstaller } = await fixture(options);
  await expect(service.check()).rejects.toMatchObject({ code: 'APP_UPDATE_FAILED' });
  expect(requests).toHaveLength(1);
  expect(await readdir(root)).toEqual([]);
  expect(openInstaller).not.toHaveBeenCalled();
});

it('honors Retry-After during a cache refill without losing the resume position', async () => {
  const attempts: Array<{ range?: string; time: number }> = [];
  const { service, openInstaller } = await fixture({ serve(response) {
    attempts.push({ range: response.req.headers.range, time: Date.now() });
    if (attempts.length === 1) {
      response.writeHead(200).write(installer.subarray(0, 4));
      setTimeout(() => response.destroy(), 40);
    } else if (attempts.length === 2) {
      response.writeHead(503, { 'retry-after': '2' }).end();
    } else {
      response.writeHead(206, { 'content-range': `bytes 4-${installer.length - 1}/${installer.length}` }).end(installer.subarray(4));
    }
  } });
  const { release } = await service.check();
  await expect(service.install(release!.id)).resolves.toMatchObject({ phase: 'opened' });
  expect(attempts.map(({ range }) => range)).toEqual([undefined, 'bytes=4-', 'bytes=4-']);
  expect(attempts[2].time - attempts[1].time).toBeGreaterThanOrEqual(1950);
  expect(openInstaller).toHaveBeenCalledOnce();
});

it('can cancel an extended rate limit wait and start again on the same release', async () => {
  let calls = 0;
  const { service, openInstaller, root } = await fixture({ serve(response) {
    if (++calls === 1) response.writeHead(429, { 'retry-after': '60' }).end();
    else response.end(installer);
  } });
  const { release } = await service.check();
  const task = service.install(release!.id);
  await vi.waitFor(() => expect(service.read().retrying).toContain('60 秒'));
  await service.cancel('another-release');
  expect(service.read().phase).toBe('downloading');
  await service.cancel(release!.id);
  await expect(task).resolves.toMatchObject({ phase: 'idle', downloadedBytes: 0 });
  expect(await readdir(root)).toEqual([]);
  expect(openInstaller).not.toHaveBeenCalled();
  await expect(service.install(release!.id)).resolves.toMatchObject({ phase: 'opened' });
  expect(openInstaller).toHaveBeenCalledOnce();
});
