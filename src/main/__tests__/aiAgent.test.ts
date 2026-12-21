import { createServer as httpServer, type Server } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { once } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AiService } from '../ai/aiService';
import { AiMusicTools, type AiMusicToolDeps } from '../ai/aiTools';
import { NetworkBroker } from '../plugin/network';
import { CredentialStore } from '../security/credentialStore';
import { SettingsService } from '../settings/settingsService';
import { remoteTestCipher, remoteTestStorage } from './testStorage';
import type { AiStreamEvent } from '../../shared/remoteSettings';
import type { PlayerSnapshot, TrackSummary } from '../../shared';

const servers: Server[] = [];
const sockets: Socket[] = [];

async function listen(server: Server): Promise<number> {
  servers.push(server);
  server.on('connection', (socket) => sockets.push(socket));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return (server.address() as AddressInfo).port;
}

afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.destroy();
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((done) => server.close(() => done()))));
});

const SAMPLE_TRACK: TrackSummary = {
  key: { kind: 'remote', platform: 'wy', trackId: '186016' },
  id: 'remote:wy:186016',
  title: '晴天',
  artists: ['周杰伦'],
  artistText: '周杰伦',
  album: '叶惠美',
  durationMs: 269000,
  artwork: { kind: 'asset', url: '/cover/1.jpg' },
  providerName: '网易云',
};

function makeDeps(settings: SettingsService, onSettingsChanged = vi.fn()): {
  deps: AiMusicToolDeps;
  playTrack: ReturnType<typeof vi.fn>;
  favorite: ReturnType<typeof vi.fn>;
  setVolume: ReturnType<typeof vi.fn>;
  setMode: ReturnType<typeof vi.fn>;
  requestPause: ReturnType<typeof vi.fn>;
  createPlaylist: ReturnType<typeof vi.fn>;
  onSettingsChanged: ReturnType<typeof vi.fn>;
} {
  let player: PlayerSnapshot = {
    revision: 1,
    playId: 'play-1',
    track: SAMPLE_TRACK,
    status: 'playing',
    mode: 'sequential',
    positionMs: 42_000,
    durationMs: 269_000,
    seekable: true,
    volume: 70,
    muted: false,
    quality: 'flac',
    queueRevision: 1,
    error: null,
  };

  const playTrack = vi.fn(async () => {
    player = { ...player, track: SAMPLE_TRACK, status: 'playing' };
    return player;
  });
  const favorite = vi.fn(async () => ({
    favoriteTrackIds: [SAMPLE_TRACK.id],
    playlists: [],
    recentHistory: [],
    local: { roots: [], tracks: [], scanJob: null },
  }));
  const setVolume = vi.fn((volume: number) => {
    player = { ...player, volume };
    return player;
  });
  const setMode = vi.fn((mode: PlayerSnapshot['mode']) => {
    player = { ...player, mode };
    return player;
  });
  const requestPause = vi.fn(async () => {
    player = { ...player, status: 'paused' };
    return player;
  });
  const createPlaylist = vi.fn(async (name: string, keys: readonly unknown[] = []) => ({
    id: 'pl-new-1',
    name,
    subtitle: '',
    description: '',
    curator: '我',
    artwork: { kind: 'asset' as const, url: '' },
    trackIds: [],
    trackCount: keys.length,
    custom: true,
  }));

  const deps: AiMusicToolDeps = {
    playback: {
      snapshot: () => player,
      queue: () => ({ revision: 1, current: null, upcoming: [], historyCount: 0 }),
      playTrack,
      playList: vi.fn(async () => player),
      playPlaylist: vi.fn(async () => player),
      next: vi.fn(async () => player),
      previous: vi.fn(async () => player),
      requestPause,
      resume: vi.fn(async () => player),
      toggle: vi.fn(async () => player),
      requestSeek: vi.fn(async () => player),
      setVolume,
      toggleMute: vi.fn(() => {
        player = { ...player, muted: !player.muted };
        return player;
      }),
      setMode,
      enqueue: vi.fn(() => ({ revision: 2, current: null, upcoming: [{ queueItemId: 'q1', track: SAMPLE_TRACK }], historyCount: 0 })),
      enqueueBatch: vi.fn(() => ({ revision: 2, current: null, upcoming: [], historyCount: 0 })),
    },
    library: {
      snapshot: () => ({
        favoriteTrackIds: [SAMPLE_TRACK.id],
        playlists: [],
        recentHistory: [{ playId: 'h1', track: SAMPLE_TRACK, playedAtMs: Date.now(), playedAtLabel: '刚刚' }],
        local: { roots: [], tracks: [], scanJob: null },
      }),
      track: () => SAMPLE_TRACK,
      trackById: (id) => (id === SAMPLE_TRACK.id ? SAMPLE_TRACK : undefined),
      playlist: () => undefined,
      favorite,
      createPlaylist,
      addTracksToPlaylist: vi.fn(async () => ({
        playlist: {
          id: 'pl-1', name: '收藏', subtitle: '', description: '', curator: '我',
          artwork: { kind: 'asset' as const, url: '' }, trackIds: [], trackCount: 1,
        },
        changed: 1,
        skipped: 0,
      })),
      lyrics: () => ({
        playId: 'play-1',
        trackId: SAMPLE_TRACK.id,
        source: 'provider',
        offsetMs: 0,
        lines: [{ startMs: 1000, text: '故事的小黄花' }, { startMs: 5000, text: '从出生那年就飘着' }],
      }),
    },
    catalog: {
      searchTransient: vi.fn(async () => [SAMPLE_TRACK]),
      discover: vi.fn(async () => ({
        section: 'playlists' as const,
        scope: { kind: 'all' as const },
        hasActiveCatalogs: true,
        sectionSupported: true,
        editorials: [],
        ranks: [],
        playlists: [],
        tracks: [],
        partialErrors: [],
      })),
      playlist: vi.fn(async () => ({
        playlist: {
          id: 'remote-pl', name: '热歌榜', subtitle: '', description: '', curator: '网易云',
          artwork: { kind: 'asset' as const, url: '' }, trackIds: [SAMPLE_TRACK.id], trackCount: 1,
        },
        tracks: [SAMPLE_TRACK],
      })),
      getLyrics: vi.fn(async () => [{ startMs: 1000, text: '故事的小黄花' }]),
    },
    plugins: {
      list: () => ({ plugins: [], repos: [] }),
    },
    settings,
    onSettingsChanged,
  };

  return { deps, playTrack, favorite, setVolume, setMode, requestPause, createPlaylist, onSettingsChanged };
}

describe('AI music agent (tool calling + SSE streaming)', () => {
  it('streams SSE tool calls, executes real playback + EQ tools, and returns interactive cards', async () => {
    let callCount = 0;
    const seenBodies: Array<Record<string, unknown>> = [];
    const port = await listen(httpServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      seenBodies.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      callCount++;

      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
      if (callCount === 1) {
        // Round 1: stream two tool calls (play_song + set_audio_effects)
        res.write(`data: ${JSON.stringify({
          choices: [{
            delta: {
              tool_calls: [{
                index: 0, id: 'call_play_1', type: 'function',
                function: { name: 'play_song', arguments: '{"query":"晴天"' },
              }],
            },
          }],
        })}\n\n`);
        res.write(`data: ${JSON.stringify({
          choices: [{
            delta: {
              tool_calls: [
                { index: 0, function: { arguments: ',"artist":"周杰伦"}' } },
                {
                  index: 1, id: 'call_eq_1', type: 'function',
                  function: { name: 'set_audio_effects', arguments: '{"eq_preset":"人声增强","pro_eq_on":true}' },
                },
              ],
            },
          }],
        })}\n\n`);
        res.write('data: [DONE]\n\n');
        res.end();
      } else {
        // Round 2: stream final natural language summary
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '已为你播放 **晴天**，' } }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '并开启了人声增强 EQ。' } }] })}\n\n`);
        res.write('data: [DONE]\n\n');
        res.end();
      }
    }));

    const { storage } = remoteTestStorage();
    const settings = new SettingsService(storage);
    const { deps, playTrack, onSettingsChanged } = makeDeps(settings);
    const tools = new AiMusicTools(deps);
    const events: AiStreamEvent[] = [];
    const service = new AiService(
      new NetworkBroker(),
      settings,
      new CredentialStore(storage, remoteTestCipher()),
      () => SAMPLE_TRACK,
      tools,
      (evt) => events.push(evt),
    );

    await service.save({
      aiProvider: 'custom',
      aiBaseUrl: `http://127.0.0.1:${port}/v1`,
      aiModel: 'agent-model',
      apiKey: 'secret-agent-key',
    });

    const reply = await service.chat({
      turnId: 'turn-1',
      messages: [{ role: 'user', content: '播放周杰伦的晴天，并帮我打开人声增强 EQ' }],
    });

    expect(callCount).toBe(2);
    expect(Array.isArray(seenBodies[0].tools)).toBe(true);
    expect(playTrack).toHaveBeenCalledWith(SAMPLE_TRACK.key, true);
    expect(onSettingsChanged).toHaveBeenCalledTimes(1);
    expect(settings.snapshot().proEqOn).toBe(true);
    expect(settings.snapshot().proEqPreset).toBe('人声增强');

    expect(reply.content).toBe('已为你播放 **晴天**，并开启了人声增强 EQ。');
    expect(reply.tools).toHaveLength(2);
    expect(reply.tools?.[0]).toMatchObject({
      name: 'play_song',
      status: 'done',
      tracks: [expect.objectContaining({ title: '晴天', artistText: '周杰伦' })],
    });
    expect(reply.tools?.[1]).toMatchObject({
      name: 'set_audio_effects',
      status: 'done',
    });

    expect(events.some((e) => e.type === 'tool_start' && e.tool.name === 'play_song')).toBe(true);
    expect(events.some((e) => e.type === 'tool_end' && e.tool.name === 'set_audio_effects')).toBe(true);
    expect(events.filter((e) => e.type === 'delta').map((e) => e.text).join('')).toBe('已为你播放 **晴天**，并开启了人声增强 EQ。');
    expect(events.at(-1)?.type).toBe('done');
  });

  it('falls back cleanly without tools when a custom model rejects tool definitions', async () => {
    let attempts = 0;
    const port = await listen(httpServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
      attempts++;
      if (body.tools) {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'This model does not support tools.' } }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: '普通对话已生效。' } }] }));
    }));

    const { storage } = remoteTestStorage();
    const settings = new SettingsService(storage);
    const { deps } = makeDeps(settings);
    const service = new AiService(
      new NetworkBroker(),
      settings,
      new CredentialStore(storage, remoteTestCipher()),
      () => null,
      new AiMusicTools(deps),
    );
    await service.save({
      aiProvider: 'custom',
      aiBaseUrl: `http://127.0.0.1:${port}/v1`,
      aiModel: 'basic-model',
      apiKey: 'secret-key',
    });

    const reply = await service.chat({ messages: [{ role: 'user', content: '你好' }] });
    expect(attempts).toBe(2);
    expect(reply).toEqual({ role: 'assistant', content: '普通对话已生效。' });
  });

  it('supports lyrics reading, volume, mode, and favorite tools directly', async () => {
    const { storage } = remoteTestStorage();
    const settings = new SettingsService(storage);
    const { deps, favorite, setVolume, setMode } = makeDeps(settings);
    const tools = new AiMusicTools(deps);

    const lyricsRes = await tools.execute('get_current_lyrics', {});
    expect(lyricsRes.lyricsText).toContain('故事的小黄花');

    const favRes = await tools.execute('favorite_song', {});
    expect(favorite).toHaveBeenCalledWith(SAMPLE_TRACK.key, true);
    expect(favRes.summary).toContain('晴天');

    const volRes = await tools.execute('set_volume', { volume: 45 });
    expect(setVolume).toHaveBeenCalledWith(45);
    expect(volRes.summary).toContain('45%');

    const modeRes = await tools.execute('set_playback_mode', { mode: 'shuffle' });
    expect(setMode).toHaveBeenCalledWith('shuffle');
    expect(modeRes.summary).toContain('随机播放');

    tools.dispose();
  });

  it('executes queue, similar tracks, lyric search, frequent/offline library, import, edit, download, lyric window, theme, audio/DLNA, diagnostics, together, and read_aloud tools', async () => {
    const { storage } = remoteTestStorage();
    const settings = new SettingsService(storage);
    const { deps, onSettingsChanged } = makeDeps(settings);

    const SECOND_TRACK: TrackSummary = {
      key: { kind: 'remote', platform: 'wy', trackId: '287035' },
      id: 'remote:wy:287035',
      title: '七里香',
      artists: ['周杰伦'],
      artistText: '周杰伦',
      album: '七里香',
      durationMs: 299000,
      artwork: { kind: 'asset', url: '/cover/2.jpg' },
      providerName: '网易云',
      qualityBadge: 'FLAC',
      audioSpecs: { sizeBytes: 30_000_000, format: 'FLAC', sampleRate: 44100, bitsPerSample: 16 },
    };

    const changeQueue = vi.fn(() => ({ revision: 2, current: null, upcoming: [], historyCount: 0 }));
    const clearQueue = vi.fn(() => ({ revision: 3, current: null, upcoming: [], historyCount: 0 }));
    const refillQueue = vi.fn(() => ({ revision: 4, current: null, upcoming: [{ queueItemId: 'q2', track: SECOND_TRACK }], historyCount: 0 }));
    const updatePlaylist = vi.fn(async (_id: string, patch: { name?: string }) => ({
      id: 'pl-1', name: patch.name || '歌单', subtitle: '', description: '', curator: '我',
      artwork: { kind: 'asset' as const, url: '' }, trackIds: [SAMPLE_TRACK.id], trackCount: 1, custom: true,
    }));
    const removeTracksFromPlaylist = vi.fn(async () => ({
      playlist: {
        id: 'pl-1', name: '新歌单名', subtitle: '', description: '', curator: '我',
        artwork: { kind: 'asset' as const, url: '' }, trackIds: [], trackCount: 0, custom: true,
      },
      changed: 1,
      skipped: 0,
    }));
    const resolveExternalPlaylist = vi.fn(async () => ({
      playlist: {
        id: 'ext-1', name: '外部热门歌单', subtitle: '', description: '', curator: '网易云',
        artwork: { kind: 'asset' as const, url: '' }, trackIds: [SAMPLE_TRACK.id, SECOND_TRACK.id], trackCount: 2,
      },
      tracks: [SAMPLE_TRACK, SECOND_TRACK],
    }));
    const startDownload = vi.fn(async () => ({ added: 1, skipped: 0 }));
    const toggleDesktopLyric = vi.fn(() => ({
      role: 'main' as const, isElectron: true, miniMode: false,
      miniAlwaysOnTop: true, desktopLyricVisible: true, desktopLyricLocked: false,
    }));
    const setDesktopLyricLocked = vi.fn(() => ({
      role: 'main' as const, isElectron: true, miniMode: false,
      miniAlwaysOnTop: true, desktopLyricVisible: true, desktopLyricLocked: true,
    }));
    const toggleMiniMode = vi.fn(() => ({
      role: 'main' as const, isElectron: true, miniMode: true,
      miniAlwaysOnTop: true, desktopLyricVisible: true, desktopLyricLocked: true,
    }));
    const setOutput = vi.fn(async (deviceId: string) => ({
      activeDeviceId: deviceId, ready: true, canSelect: true, devices: [{ id: 'dev-1', label: 'MacBook 扬声器' }],
    }));
    const dlnaScan = vi.fn(async () => ({
      scanning: false, selected: null, devices: [{ id: 'dlna-1', name: '客厅 HomePod', address: 'http://192.168.1.2' }],
    }));
    const dlnaConnect = vi.fn(async (id: string | null) => ({
      scanning: false, selected: id, devices: [{ id: 'dlna-1', name: '客厅 HomePod', address: 'http://192.168.1.2' }],
    }));
    const testAllSources = vi.fn(async () => ({
      sourceEpoch: 1,
      protocolMatrix: { lxV2: 'supported' as const, ceruV3: 'resolveOnly' as const },
      sources: [{
        id: 'src-1', name: '主音源', short: '主', protocol: 'lx' as const, supportedInV1: true,
        author: 'tester', description: 'test', qualities: ['flac' as const], scriptDigest: 'sha256:test',
        originType: 'url' as const, version: '1.0', active: true,
        handshakeStatus: 'ready' as const, platforms: ['wy', 'tx'], approvedOrigins: [], pendingOrigins: [],
        lastTest: { status: 'sample_ok' as const, latencyMs: 120, message: 'ok', testedAt: new Date().toISOString() },
      }],
      activeSourceId: 'src-1',
      activeSourceIds: ['src-1'],
    }));
    const togetherDispatch = vi.fn(async () => ({
      connection: 'connected' as const, roomId: 'room-1', selfId: 'u1', snapshot: null, recent: [], latencyMs: 30, clockOffsetMs: 0, error: null, playbackError: null,
    }));
    const togetherAlign = vi.fn(async () => ({
      connection: 'connected' as const, roomId: 'room-1', selfId: 'u1', snapshot: null, recent: [], latencyMs: 30, clockOffsetMs: 0, error: null, playbackError: null,
    }));

    const fullDeps: AiMusicToolDeps = {
      ...deps,
      playback: {
        ...deps.playback,
        queue: () => ({
          revision: 1,
          current: { queueItemId: 'cur', track: SAMPLE_TRACK },
          upcoming: [{ queueItemId: 'q-1', track: SECOND_TRACK }],
          historyCount: 1,
        }),
        changeQueue,
        clear: clearQueue,
        refill: refillQueue,
      },
      library: {
        ...deps.library,
        snapshot: () => ({
          favoriteTrackIds: [SAMPLE_TRACK.id],
          playlists: [{
            id: 'pl-1', name: '我的歌单', subtitle: '', description: '', curator: '我',
            artwork: { kind: 'asset', url: '' }, trackIds: [SAMPLE_TRACK.id, SECOND_TRACK.id], trackCount: 2, custom: true,
          }],
          recentHistory: [
            { playId: 'h1', track: SAMPLE_TRACK, playedAtMs: 2000, playedAtLabel: '刚刚' },
            { playId: 'h2', track: SAMPLE_TRACK, playedAtMs: 1000, playedAtLabel: '1 分钟前' },
          ],
          local: { roots: [], tracks: [SECOND_TRACK], scanJob: null },
        }),
        trackById: (id) => (id === SAMPLE_TRACK.id ? SAMPLE_TRACK : id === SECOND_TRACK.id ? SECOND_TRACK : undefined),
        updatePlaylist,
        removeTracksFromPlaylist,
      },
      catalog: {
        ...deps.catalog,
        searchTransient: vi.fn(async () => [SAMPLE_TRACK, SECOND_TRACK]),
        resolveExternalPlaylist,
      },
      storage: {
        snapshot: () => ({
          cacheBytes: 5 * 1024 * 1024, cacheDir: '/cache', downloadDir: '/dl',
          cached: [SECOND_TRACK],
          downloads: [{ id: 'd1', track: SAMPLE_TRACK, quality: 'flac', requestedQuality: 'flac', receivedBytes: 1000, totalBytes: 1000, status: 'completed' }],
        }),
        refresh: async () => ({
          cacheBytes: 5 * 1024 * 1024, cacheDir: '/cache', downloadDir: '/dl',
          cached: [SECOND_TRACK],
          downloads: [{ id: 'd1', track: SAMPLE_TRACK, quality: 'flac', requestedQuality: 'flac', receivedBytes: 1000, totalBytes: 1000, status: 'completed' }],
        }),
        start: startDownload,
      },
      windows: {
        snapshot: () => ({
          role: 'main', isElectron: true, miniMode: false,
          miniAlwaysOnTop: true, desktopLyricVisible: false, desktopLyricLocked: false,
        }),
        toggleDesktopLyric,
        setDesktopLyricLocked,
        toggleMiniMode,
        showMain: toggleMiniMode,
        toggleFullscreen: vi.fn(),
      },
      lyrics: {
        setOffset: vi.fn(() => ({ playId: 'play-1', trackId: SAMPLE_TRACK.id, source: 'provider' as const, offsetMs: 500, lines: [] })),
      },
      audio: {
        snapshot: () => ({ activeDeviceId: '', ready: true, canSelect: true, devices: [{ id: 'dev-1', label: 'MacBook 扬声器' }] }),
        setOutput,
        toggle: vi.fn(async () => ({ active: 'B' as const, device: 'dev-1' })),
      },
      dlna: {
        snapshot: () => ({ scanning: false, selected: null, devices: [{ id: 'dlna-1', name: '客厅 HomePod', address: 'http://192.168.1.2' }] }),
        scan: dlnaScan,
        connect: dlnaConnect,
      },
      sources: {
        list: () => ({ sourceEpoch: 1, protocolMatrix: { lxV2: 'supported' as const, ceruV3: 'resolveOnly' as const }, sources: [], activeSourceId: null, activeSourceIds: [] }),
        testAllSources,
      },
      together: {
        snapshot: () => ({
          connection: 'connected',
          roomId: 'room-1',
          selfId: 'u1',
          snapshot: {
            room: { roomId: 'room-1', name: '深夜听歌房', type: 'multi', joinPolicy: 'open', playbackPermission: 'all_members', songRequestPolicy: 'direct', version: 1, ownerId: 'u1' },
            members: [{ userId: 'u1', role: 'owner', nickname: 'Alice' }],
            queue: [],
            requests: [],
            messages: [],
            playback: { currentItemId: null, positionMs: 0, isPlaying: false, serverTimeMs: 0 },
            serverTimeMs: 0,
          },
          recent: [],
          latencyMs: 28,
          clockOffsetMs: 0,
          error: null,
          playbackError: null,
        }),
        dispatch: togetherDispatch,
        align: togetherAlign,
      },
    };

    const tools = new AiMusicTools(fullDeps);

    // 1. Queue management
    const qList = await tools.execute('manage_queue', { action: 'list' });
    expect(qList.summary).toContain('1 首');
    await tools.execute('manage_queue', { action: 'move_to_top', position: 1 });
    expect(changeQueue).toHaveBeenCalledWith('q-1', 1, true);
    await tools.execute('manage_queue', { action: 'clear' });
    expect(clearQueue).toHaveBeenCalledTimes(1);
    await tools.execute('manage_queue', { action: 'refill' });
    expect(refillQueue).toHaveBeenCalledTimes(1);

    // 2. Similar tracks + lyric reverse search
    const sim = await tools.execute('find_similar_tracks', { enqueue_all: true });
    expect(sim.tracks?.[0].title).toBe('七里香');
    const byLyric = await tools.execute('find_song_by_lyrics', { lyrics_snippet: '故事的小黄花' });
    expect(byLyric.modelData.exactMatches).toBeGreaterThanOrEqual(1);

    // 3. Frequent & offline library
    const freq = await tools.execute('list_library', { section: 'frequent' });
    expect(freq.summary).toContain('最近常听');
    const off = await tools.execute('list_library', { section: 'offline' });
    expect(off.tracks?.length).toBe(2);

    // 4. External playlist import & edit playlist details
    const imp = await tools.execute('import_playlist', { input: 'https://music.163.com/playlist?id=123', auto_play: true });
    expect(resolveExternalPlaylist).toHaveBeenCalled();
    expect(imp.summary).toContain('外部热门歌单');
    const edit = await tools.execute('edit_playlist_details', { playlist_name: '我的歌单', new_name: '新歌单名', remove_current: true });
    expect(updatePlaylist).toHaveBeenCalledWith('pl-1', { name: '新歌单名' });
    expect(removeTracksFromPlaylist).toHaveBeenCalled();
    expect(edit.summary).toContain('新歌单名');

    // 5. Offline download
    const dl = await tools.execute('download_music', { action: 'download_track', quality: 'flac24bit' });
    expect(startDownload).toHaveBeenCalledWith([SAMPLE_TRACK], 'flac24bit');
    expect(dl.summary).toContain('flac24bit');
    const dlStatus = await tools.execute('download_music', { action: 'status' });
    expect(dlStatus.summary).toContain('已下载 1 首');

    // 6. Desktop lyric + window/theme/background
    const dLyric = await tools.execute('control_desktop_lyric', { open: true, locked: true, offset_delta_ms: 500 });
    expect(toggleDesktopLyric).toHaveBeenCalledWith(true);
    expect(setDesktopLyricLocked).toHaveBeenCalledWith(true);
    expect(dLyric.modelData.lyricOffsetMs).toBe(500);
    const wt = await tools.execute('control_window_and_theme', { window_mode: 'mini', theme_mode: 'dark', bg_preset: '海岸公路' });
    expect(toggleMiniMode).toHaveBeenCalledWith(true);
    expect(wt.modelData).toMatchObject({ themeMode: 'dark', bgEnabled: true, bgFileName: '海岸公路' });

    // 7. Audio output & DLNA
    const audioOut = await tools.execute('control_audio_output', {
      pref_quality: 'flac24bit', crossfade: true, output_device: 'MacBook', scan_dlna: true, dlna_device: 'HomePod',
    });
    expect(setOutput).toHaveBeenCalledWith('dev-1');
    expect(dlnaScan).toHaveBeenCalledTimes(1);
    expect(dlnaConnect).toHaveBeenCalledWith('dlna-1', expect.any(Function));
    expect(audioOut.modelData.prefQuality).toBe('flac24bit');
    expect(onSettingsChanged).toHaveBeenCalled();

    // 8. Track specs & source diagnostics
    const diag = await tools.execute('inspect_track_and_sources', { test_sources: true });
    expect(testAllSources).toHaveBeenCalledTimes(1);
    expect(diag.summary).toContain('已完成音源连通性测速');

    // 9. Together room
    const tgStatus = await tools.execute('together_room', { action: 'status' });
    expect(tgStatus.summary).toContain('深夜听歌房');
    await tools.execute('together_room', { action: 'add_song' });
    await tools.execute('together_room', { action: 'chat', message: '这首真好听' });
    await tools.execute('together_room', { action: 'align' });
    expect(togetherDispatch).toHaveBeenCalledWith({ kind: 'add', key: SAMPLE_TRACK.key });
    expect(togetherDispatch).toHaveBeenCalledWith({ kind: 'chat', text: '这首真好听' });
    expect(togetherAlign).toHaveBeenCalledTimes(1);

    // 10. Read aloud TTS
    const speak = await tools.execute('read_aloud', { source: 'lyrics' });
    expect(speak.speech).toMatchObject({ action: 'speak', text: expect.stringContaining('故事的小黄花') });
    const stopSpeak = await tools.execute('read_aloud', { stop: true });
    expect(stopSpeak.speech).toEqual({ action: 'stop' });

    tools.dispose();
  });

  it('fetches, deduplicates, and sorts models from GET /v1/models using draft credentials', async () => {
    let seenAuth = '';
    let seenUrl = '';
    const port = await listen(httpServer((req, res) => {
      seenAuth = String(req.headers.authorization || '');
      seenUrl = req.url || '';
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        data: [
          { id: 'qwen-plus' },
          { id: 'deepseek-chat' },
          { id: 'qwen-plus' },
          { id: 'gpt-4o-mini' },
        ],
      }));
    }));

    const { storage } = remoteTestStorage();
    const settings = new SettingsService(storage);
    const service = new AiService(
      new NetworkBroker(),
      settings,
      new CredentialStore(storage, remoteTestCipher()),
      () => null,
    );

    const models = await service.listModels({
      aiProvider: 'custom',
      aiBaseUrl: `http://127.0.0.1:${port}/v1`,
      aiModel: '',
      apiKey: 'draft-models-key',
    });

    expect(seenUrl).toBe('/v1/models');
    expect(seenAuth).toBe('Bearer draft-models-key');
    expect(models).toEqual(['deepseek-chat', 'gpt-4o-mini', 'qwen-plus']);
  });
});
