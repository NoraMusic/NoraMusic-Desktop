import { mkdtemp, readdir, rmdir, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { RemoteArtwork } from '../catalog/remoteArtwork';
import { NetworkBroker } from '../plugin/network';

const lookup = 'https://lookup.example.com/cover?song=42';
const cover = 'https://covers.example.com/album/example.jpg';
const rewrites = { 'images.example.com': 'https://covers.example.com' };
const jpeg = Buffer.from('ffd8ffe000104a464946000101000000', 'hex');

class ArtworkNetwork extends NetworkBroker {
  requests: string[] = [];
  offline = false;

  override async request({ url, authorize }: Parameters<NetworkBroker['request']>[0]) {
    this.requests.push(url);
    authorize(new URL(url).origin);
    if (this.offline) throw new Error('offline');
    return url === lookup
      ? new Response('http://images.example.com:81/album/example.jpg')
      : new Response(jpeg);
  }
}

it('reuses a resolved cover across app sessions and respects both artwork origins', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'nora-cover-test-'));
  try {
    const network = new ArtworkNetwork();
    const first = new RemoteArtwork(network, directory);
    const signal = new AbortController();
    const origins = new Set([new URL(lookup).origin, new URL(cover).origin]);
    const issue = (artwork: RemoteArtwork, scope: string) =>
      artwork.issue(lookup, scope, signal.signal, (origin) => origins.has(origin), true, rewrites).url.split('/').at(-1)!;
    const key = issue(first, 'first registration');
    expect((await first.read(key))?.bytes).toEqual(jpeg);
    expect(network.requests).toEqual([lookup, cover]);

    network.offline = true;
    const reopened = new RemoteArtwork(network, directory);
    const reopenedKey = issue(reopened, 'new registration');
    expect(reopenedKey).not.toBe(key);
    expect((await reopened.read(reopenedKey))?.bytes).toEqual(jpeg);
    expect(network.requests).toEqual([lookup, cover]);

    origins.delete(new URL(cover).origin);
    expect(await reopened.read(reopenedKey)).toBeUndefined();
    signal.abort();
    const requestCount = network.requests.length;
    expect(await reopened.read(reopenedKey)).toBeUndefined();
    expect(network.requests).toHaveLength(requestCount);
  } finally {
    for (const file of await readdir(directory)) await unlink(join(directory, file));
    await rmdir(directory);
  }
});
