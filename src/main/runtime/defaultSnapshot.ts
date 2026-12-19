import { DEFAULT_CLOUD_SETTINGS } from '../../shared/cloud';
import { DEFAULT_AI_SETTINGS, DEFAULT_NETWORK_SETTINGS } from '../../shared/remoteSettings';
import { DEFAULT_STORAGE_SETTINGS } from '../../shared/storageSettings';
import type {
  AppCapabilities,
  DesktopSettings,
  ShortcutBinding,
  WindowRole,
} from '../../shared';
import { DEFAULT_AUDIO_SETTINGS } from '../../shared/audioSettings';
import { DEFAULT_BACKGROUND, DEFAULT_LYRIC_BEHAVIOR } from '../../shared/settings';
import type { HostBootstrapSnapshot } from '../contracts/plugin';

export const DEFAULT_CAPABILITIES: AppCapabilities = {
  downloads: true,
  cloudSync: true,
  together: true,
  recognize: false,
  aiAssistant: true,
  proEq: true,
  dlna: true,
  customBg: true,
  networkProxy: true,
  ceruSourceProtocol: true,
};

export const DEFAULT_SHORTCUTS: ShortcutBinding[] = [
  { id: 'play_pause', name: '播放 / 暂停', desc: '切换播放状态', keys: 'Ctrl+Alt+P' },
  { id: 'prev', name: '上一首', desc: '切换到上一首', keys: 'Ctrl+Alt+Left' },
  { id: 'next', name: '下一首', desc: '切换到下一首', keys: 'Ctrl+Alt+Right' },
  { id: 'seek_back', name: '快退', desc: '快退 5 秒', keys: 'Ctrl+Alt+J' },
  { id: 'seek_fwd', name: '快进', desc: '快进 5 秒', keys: 'Ctrl+Alt+L' },
  { id: 'dlyric', name: '桌面歌词', desc: '切换桌面歌词', keys: 'Ctrl+Alt+D' },
  { id: 'vol_down', name: '音量 -', desc: '音量降低 5%', keys: 'Ctrl+Alt+Down' },
  { id: 'vol_up', name: '音量 +', desc: '音量提升 5%', keys: 'Ctrl+Alt+Up' },
  { id: 'mode_seq', name: '顺序播放', desc: '切换为顺序播放', keys: 'Ctrl+Alt+4' },
  { id: 'mode_shuf', name: '随机播放', desc: '切换为随机播放', keys: 'Ctrl+Alt+5' },
  { id: 'mode_loop', name: '单曲循环', desc: '切换单曲循环', keys: 'Ctrl+Alt+6' },
  { id: 'fav', name: '喜欢 / 取消喜欢', desc: '切换当前歌曲喜爱状态', keys: 'Ctrl+Alt+K' },
];

export const DEFAULT_SETTINGS: DesktopSettings = {
  themeMode: 'auto',
  accentIdx: 0,
  osStyle: process.platform === 'darwin' ? 'macos' : 'windows',
  glassLevel: 'standard',
  ...DEFAULT_BACKGROUND,
  ...DEFAULT_AUDIO_SETTINGS,
  ...DEFAULT_NETWORK_SETTINGS,
  ...DEFAULT_AI_SETTINGS,
  ...DEFAULT_CLOUD_SETTINGS,
  ...DEFAULT_STORAGE_SETTINGS,
  ...DEFAULT_LYRIC_BEHAVIOR,
  prefQuality: 'flac',
  crossfade: false,
  lyricOffsetMs: 0,
  lrcFonts: ['system-ui'],
  lrcSize: 24,
  lrcWeight: '600',
  lrcColor: '#ffffff',
  lrcShadow: '#000000',
  lrcAlign: 'center',
  lrcMaskOn: false,
  lrcMaskColor: 'rgba(0, 0, 0, 0.4)',
  lrcShowTrans: true,
  lrcDoubleLine: false,
  lrcAlwaysSongInfo: false,
  dlStyle: 'glass',
  dlSubMode: 'next',
  dlFontSize: 24,
  dlBgAlpha: 74,
  dlAlign: 'center',
  dlUseCustomStyle: false,
  globalKeysEnabled: true,
  globalShortcuts: DEFAULT_SHORTCUTS,
  minimizeToTray: false,
  pagePreload: true,
  hdMediaCover: true,
};

export function createEmptyBootstrapSnapshot(role: WindowRole = 'main'): HostBootstrapSnapshot {
  return {
    role,
    capabilities: { ...DEFAULT_CAPABILITIES },
    windowState: {
      role,
      miniMode: false,
      desktopLyricVisible: false,
      desktopLyricLocked: false,
      isElectron: true,
      platform: process.platform === 'darwin' ? 'macos' : process.platform === 'win32' ? 'windows' : 'other',
    },
    player: {
      revision: 0,
      playId: null,
      track: null,
      status: 'idle',
      mode: 'sequential',
      positionMs: 0,
      durationMs: null,
      seekable: false,
      volume: 76,
      muted: false,
      quality: null,
      queueRevision: 0,
      error: null,
    },
    queue: {
      revision: 0,
      current: null,
      upcoming: [],
      historyCount: 0,
    },
    library: {
      favoriteTrackIds: [],
      playlists: [],
      recentHistory: [],
      local: {
        roots: [],
        tracks: [],
        scanJob: null,
      },
    },
    plugins: {
      plugins: [],
      repos: [],
    },
    sources: {
      sources: [],
      activeSourceIds: [],
      activeSourceId: null,
      sourceEpoch: 0,
      protocolMatrix: {
        lxV2: 'supported',
        ceruV3: 'resolveOnly',
      },
    },
    settings: {
      ...DEFAULT_SETTINGS,
      lrcFonts: [...DEFAULT_SETTINGS.lrcFonts],
      globalShortcuts: DEFAULT_SHORTCUTS.map((entry) => ({ ...entry })),
    },
    lyrics: {
      playId: null,
      trackId: null,
      source: 'none',
      offsetMs: 0,
      lines: [],
    },
  };
}
