import { describe, expect, it } from 'vitest';
import { validateIpcRequest } from '../contracts/ipc';
import type { BootstrapSnapshot } from '../../shared';
import { createEmptyBootstrapSnapshot } from '../runtime/defaultSnapshot';
import { DesktopRuntime } from '../runtime/desktopRuntime';
import { TopicBus } from '../runtime/topicBus';

describe('TopicBus', () => {
  it('isolates listener failures and removes subscriptions', () => {
    const bus = new TopicBus();
    let received = 0;
    const unsubscribe = bus.subscribe('window.changed', () => {
      throw new Error('listener failure');
    });
    bus.subscribe('window.changed', () => {
      received += 1;
    });

    bus.publish('window.changed', createEmptyBootstrapSnapshot().windowState);
    expect(received).toBe(1);
    expect(bus.listenerCount('window.changed')).toBe(2);

    unsubscribe();
    expect(bus.listenerCount('window.changed')).toBe(1);
  });
});

describe('DesktopRuntime', () => {
  it('returns role-specific bootstrap state and enforces registered handlers', async () => {
    const runtime = new DesktopRuntime({
      initialSnapshot: createEmptyBootstrapSnapshot(),
    });
    runtime.registerHandler('player:setVolume', async (payload) => {
      const volume = (payload as { volume: number }).volume;
      const player = {
        ...runtime.snapshot().player,
        volume,
        revision: runtime.snapshot().player.revision + 1,
      };
      runtime.updatePlayer(player);
      return { ok: true, data: player };
    });

    const lyricBootstrap = await runtime.invoke(
      'app:bootstrap',
      undefined,
      { role: 'lyric', isMainFrame: true, origin: 'app://noramusic' }
    );
    expect(lyricBootstrap.ok).toBe(true);
    if (lyricBootstrap.ok) {
      expect((lyricBootstrap.data as BootstrapSnapshot).role).toBe('lyric');
    }

    const accepted = await runtime.invoke(
      'player:setVolume',
      { volume: 60 },
      { role: 'main', isMainFrame: true, origin: 'app://noramusic' }
    );
    expect(accepted.ok).toBe(true);
    expect(runtime.snapshot().player.volume).toBe(60);

    const unknown = await runtime.invoke(
      'player:pause',
      undefined,
      { role: 'main', isMainFrame: true, origin: 'app://noramusic' }
    );
    expect(unknown.ok).toBe(false);
  });

  it('publishes complete player snapshots and rejects an untrusted frame', async () => {
    const runtime = new DesktopRuntime({
      initialSnapshot: createEmptyBootstrapSnapshot(),
    });
    const received: number[] = [];
    runtime.subscribe('player.changed', (player) => received.push(player.volume));
    runtime.updatePlayer({ ...runtime.snapshot().player, volume: 22, revision: 1 });
    expect(received).toEqual([22]);

    const result = await runtime.invoke(
      'player:setVolume',
      { volume: 10 },
      { role: 'main', isMainFrame: false, origin: 'app://noramusic' }
    );
    expect(result.ok).toBe(false);
    expect(validateIpcRequest('player:setVolume', { volume: 10 }, {
      role: 'main',
      isMainFrame: false,
      origin: 'app://noramusic',
      expectedOrigin: 'app://noramusic',
    }).ok).toBe(false);
  });
});
