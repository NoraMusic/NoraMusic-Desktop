import { describe, expect, it } from 'vitest';
import { canReadTopic, validateIpcRequest } from '../contracts/ipc';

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
      validateIpcRequest('window:setMiniAlwaysOnTop', { alwaysOnTop: false }, {
        ...trusted,
        role: 'mini',
      }).ok
    ).toBe(true);
    expect(
      validateIpcRequest('window:resizeMini', { phase: 'move', edge: 's' }, {
        ...trusted,
        role: 'mini',
      }).ok
    ).toBe(true);
    expect(
      validateIpcRequest('window:resizeMini', { phase: 'move', edge: 's' }, {
        ...trusted,
        role: 'lyric',
      }).ok
    ).toBe(false);
    expect(
      validateIpcRequest('window:setMiniAlwaysOnTop', { alwaysOnTop: false }, {
        ...trusted,
        role: 'lyric',
      }).ok
    ).toBe(false);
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

it('only accepts proxy configuration and AI calls from the main window main frame', () => {
  for (const channel of ['network:read', 'network:save', 'network:testProxy', 'ai:read', 'ai:save', 'ai:test', 'ai:models', 'ai:chat', 'ai:cancel', 'ai:clearSession']) {
    expect(validateIpcRequest(channel, {}, trusted).ok).toBe(true);
    expect(validateIpcRequest(channel, {}, { ...trusted, isMainFrame: false }).ok).toBe(false);
    for (const role of ['mini', 'lyric'] as const) {
      expect(validateIpcRequest(channel, {}, { ...trusted, role }).ok).toBe(false);
    }
  }
  expect(canReadTopic('main', 'ai.stream')).toBe(true);
  for (const role of ['mini', 'lyric'] as const) {
    expect(canReadTopic(role, 'ai.stream')).toBe(false);
  }
});

it('restricts update commands and progress to the main window and accepts only an issued installer ID', () => {
  expect(validateIpcRequest('updates:check', undefined, trusted).ok).toBe(true);
  expect(validateIpcRequest('updates:install', { id: 'release-1' }, trusted).ok).toBe(true);
  expect(validateIpcRequest('updates:install', { id: 'release-1', url: 'https://example.com/installer' }, trusted).ok).toBe(false);
  expect(validateIpcRequest('updates:install', undefined, trusted).ok).toBe(false);
  for (const channel of ['updates:cancel', 'updates:quit']) {
    expect(validateIpcRequest(channel, { id: 'release-1' }, trusted).ok).toBe(true);
    expect(validateIpcRequest(channel, undefined, trusted).ok).toBe(false);
    expect(validateIpcRequest(channel, { id: 'release-1' }, { ...trusted, role: 'mini' }).ok).toBe(false);
  }
  expect(canReadTopic('main', 'updates.changed')).toBe(true);
  for (const role of ['mini', 'lyric'] as const) {
    expect(validateIpcRequest('updates:check', undefined, { ...trusted, role }).ok).toBe(false);
    expect(validateIpcRequest('updates:install', { id: 'release-1' }, { ...trusted, role }).ok).toBe(false);
    expect(canReadTopic(role, 'updates.changed')).toBe(false);
  }
});

it('only publishes cloud account state and accepts cloud commands for the trusted main window', () => {
  expect(canReadTopic('main', 'cloud.changed')).toBe(true);
  for (const role of ['mini', 'lyric'] as const) {
    expect(canReadTopic(role, 'cloud.changed')).toBe(false);
  }
  for (const channel of ['cloud:read', 'cloud:testServer', 'cloud:saveServer', 'cloud:signIn', 'cloud:register', 'cloud:signOut', 'cloud:account', 'cloud:sync']) {
    expect(validateIpcRequest(channel, {}, trusted).ok).toBe(true);
    expect(validateIpcRequest(channel, {}, { ...trusted, isMainFrame: false }).ok).toBe(false);
    for (const role of ['mini', 'lyric'] as const) {
      expect(validateIpcRequest(channel, {}, { ...trusted, role }).ok).toBe(false);
    }
  }
});

it('restricts legacy preference migration and native playlist import to the main window', () => {
  for (const channel of ['settings:migrateLegacy', 'library:importPlaylist']) {
    expect(validateIpcRequest(channel, {}, trusted).ok).toBe(true);
    expect(validateIpcRequest(channel, {}, { ...trusted, isMainFrame: false }).ok).toBe(false);
    for (const role of ['mini', 'lyric'] as const) {
      expect(validateIpcRequest(channel, {}, { ...trusted, role }).ok).toBe(false);
    }
  }
});

it('limits source priority changes to valid lists from the main window', () => {
  const input = { sourceIds: ['com.example.backup', 'primary-source'] };
  expect(validateIpcRequest('sources:reorderActive', input, trusted).ok).toBe(true);
  expect(validateIpcRequest('sources:reorderActive', input, { ...trusted, role: 'mini' }).ok).toBe(false);
  expect(validateIpcRequest('sources:reorderActive', { sourceIds: ['one', 'one'] }, trusted).ok).toBe(false);
  expect(validateIpcRequest('sources:deactivate', { sourceId: 'com.example.backup' }, trusted).ok).toBe(true);
  expect(validateIpcRequest('sources:deactivate', undefined, trusted).ok).toBe(true);
  expect(validateIpcRequest('sources:deactivate', { id: 'com.example.backup' }, trusted).ok).toBe(false);
});

it('bounds playlist, batch, and authorized-root operations to the main window and rejects path injection', () => {
  const keys = [{ kind: 'local', fileId: 'file-1' }];
  const catalogPlaylist = 'catalog-playlist:qs:7340000000000000000';
  const valid = {
    'queue:enqueueBatch': { keys, commandId: 'batch-1' },
    'library:updatePlaylist': { playlistId: catalogPlaylist, patch: { name: 'Title', description: '', coverToken: null } },
    'library:pickPlaylistCover': { playlistId: `json:${'a'.repeat(64)}` },
    'library:reorderPlaylist': { playlistId: catalogPlaylist, trackIds: ['local:file-1'] },
    'library:addTracksToPlaylist': { playlistId: 'pl_fav', keys },
    'library:removeTracksFromPlaylist': { playlistId: 'pl_fav', keys },
    'library:rescanRoot': undefined,
    'library:removeRoot': { rootId: 'root-1' },
    'storage:clearCacheTracks': { keys },
    'storage:deleteDownloads': { keys },
    'storage:download': { keys, quality: 'flac' },
  };
  for (const [channel, input] of Object.entries(valid)) {
    expect(validateIpcRequest(channel, input, trusted).ok).toBe(true);
    for (const role of ['mini', 'lyric'] as const) expect(validateIpcRequest(channel, input, { ...trusted, role }).ok).toBe(false);
  }
  expect(validateIpcRequest('library:pickPlaylistCover', { playlistId: 'custom', path: '/fake' }, trusted).ok).toBe(false);
  expect(validateIpcRequest('library:pickPlaylistCover', { playlistId: 'catalog-playlist:qs:../cover' }, trusted).ok).toBe(false);
  expect(validateIpcRequest('library:updatePlaylist', { playlistId: 'custom', patch: { coverToken: '/fake' } }, trusted).ok).toBe(false);
  expect(validateIpcRequest('library:removeRoot', { rootId: '../music' }, trusted).ok).toBe(false);
  expect(validateIpcRequest('queue:enqueueBatch', { keys: [] }, trusted).ok).toBe(false);
  expect(validateIpcRequest('library:reorderPlaylist', { playlistId: 'custom', trackIds: ['local:file-1', 'local:file-1'] }, trusted).ok).toBe(false);
});

it('keeps room data and operations in the trusted main frame', () => {
  const create = {
    name: '一起听歌', type: 'duo', joinPolicy: 'code_required', accessCode: '测试码',
    playbackPermission: 'all_members', songRequestPolicy: 'direct',
  };
  const valid = {
    'together:read': undefined,
    'together:create': create,
    'together:join': { roomId: 'room_example', accessCode: '123456' },
    'together:dispatch': { kind: 'move', roomItemId: 'item_one', afterItemId: null },
    'together:align': undefined,
    'together:copyRoomId': undefined,
    'together:leave': undefined,
  };
  expect(canReadTopic('main', 'together.changed')).toBe(true);
  for (const role of ['mini', 'lyric'] as const) expect(canReadTopic(role, 'together.changed')).toBe(false);
  for (const [channel, input] of Object.entries(valid)) {
    expect(validateIpcRequest(channel, input, trusted).ok).toBe(true);
    expect(validateIpcRequest(channel, input, { ...trusted, isMainFrame: false }).ok).toBe(false);
    for (const role of ['mini', 'lyric'] as const) expect(validateIpcRequest(channel, input, { ...trusted, role }).ok).toBe(false);
  }

  expect(validateIpcRequest('together:join', { roomId: '../rooms' }, trusted).ok).toBe(false);
  expect(validateIpcRequest('together:join', { roomId: 'room_example', token: 'non-host-token' }, trusted).ok).toBe(false);
  expect(validateIpcRequest('together:create', { ...create, accessCode: '短' }, trusted).ok).toBe(false);
  expect(validateIpcRequest('together:create', { ...create, accessCode: '密'.repeat(22) }, trusted).ok).toBe(false);
  expect(validateIpcRequest('together:align', { roomId: 'room_example' }, trusted).ok).toBe(false);
  expect(validateIpcRequest('together:copyRoomId', 'arbitrary clipboard text', trusted).ok).toBe(false);
  for (const input of [
    { kind: 'seek', roomItemId: 'item_one', positionMs: 1.5 },
    { kind: 'seek', roomItemId: 'item_one', positionMs: Infinity },
    { kind: 'move', roomItemId: 'item_one', afterItemId: 'item_one' },
    { kind: 'review', requestId: 'request_one', approve: 'true' },
    { kind: 'chat', text: '嗨'.repeat(684) },
    { kind: 'add', key: { kind: 'remote', platform: 'kw', trackId: 'one', url: 'https://example.test' } },
    { kind: 'transfer', targetUserId: 'user_one', operationId: 'supplied-by-renderer' },
  ]) expect(validateIpcRequest('together:dispatch', input, trusted).ok).toBe(false);
});
