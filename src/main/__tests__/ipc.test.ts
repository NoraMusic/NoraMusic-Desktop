import { describe, expect, it } from 'vitest';
import { validateIpcRequest } from '../contracts/ipc';

const trusted = {
  role: 'main' as const,
  isMainFrame: true,
  origin: 'app://noramusic',
  expectedOrigin: 'app://noramusic',
};

describe('IPC request policy', () => {
  it('accepts registered commands from the trusted main frame', () => {
    expect(validateIpcRequest('player:seek', { playId: 'play_1', positionMs: 12 }, trusted)).toEqual({
      ok: true,
      data: undefined,
    });
  });

  it('rejects an unregistered channel and an untrusted sender', () => {
    expect(validateIpcRequest('shell:execute', {}, trusted).ok).toBe(false);
    expect(
      validateIpcRequest('player:pause', undefined, {
        ...trusted,
        origin: 'https://example.com',
      }).ok
    ).toBe(false);
  });

  it('restricts mini and lyric windows to their narrow control surface', () => {
    expect(
      validateIpcRequest('player:togglePlay', undefined, {
        ...trusted,
        role: 'mini',
      }).ok
    ).toBe(true);
    expect(
      validateIpcRequest('plugins:setEnabled', { pluginId: 'p_cat_demo', enabled: true }, {
        ...trusted,
        role: 'mini',
      }).ok
    ).toBe(false);
    expect(
      validateIpcRequest('player:next', undefined, {
        ...trusted,
        role: 'lyric',
      }).ok
    ).toBe(true);
    expect(
      validateIpcRequest('library:createPlaylist', { name: 'new' }, {
        ...trusted,
        role: 'lyric',
      }).ok
    ).toBe(false);
  });

  it('bounds important scalar payloads before they reach a handler', () => {
    expect(
      validateIpcRequest('player:setVolume', { volume: 101 }, trusted).ok
    ).toBe(false);
    expect(
      validateIpcRequest('player:seek', { playId: 'x', positionMs: -1 }, trusted).ok
    ).toBe(false);
    expect(
      validateIpcRequest('catalog:search', { requestId: '' }, trusted).ok
    ).toBe(false);
  });
});
