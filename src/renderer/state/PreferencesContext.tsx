import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';

export const OUTPUT_DEVICES = [
  'Default - Digital Audio (HDMI) (High Definition Audio)',
  '扬声器 (High Definition Audio Device)',
  'Communications - 扬声器 (High Definition Audio)',
  'USB DAC · 192kHz / 24-bit (WASAPI 独占)',
];

export const PRO_EQ_FREQS = ['31', '62', '125', '250', '500', '1k', '2k', '4k', '8k', '16k'];

export const PRO_EQ_PRESETS: Record<string, number[]> = {
  'Flat (原声)': [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  人声增强: [-1.5, -1, 0, 1.5, 3.5, 4.5, 3.5, 2, 0.5, 0],
  低音澎湃: [6, 5.5, 4, 2, 0.5, 0, 0, 0.5, 1, 1.5],
  流行现场: [2, 1.5, 0.5, -0.5, 1, 2.5, 3.5, 3, 2, 1.5],
  古典交响: [3, 2, 1, 0, -0.5, 0, 1.5, 2.5, 3.5, 4],
  爵士蓝调: [2.5, 2, 1, 1.5, -1, -1, 0.5, 2, 2.5, 2],
};

export const FP_EQ_PRESETS: Record<string, number[]> = {
  默认: [0, 0, 0, 0, 0],
  流行: [2, 1, 0, 2, 3],
  人声: [-1, 1, 4, 3, 0],
  重低音: [5, 3, 0, -1, 1],
  现场: [3, 0, 2, 4, 3],
};

export const AI_PROVIDERS = [
  { id: 'deepseek', name: 'DeepSeek', defaultModel: 'deepseek-chat', baseUrl: 'https://api.deepseek.com/v1' },
  { id: 'openai', name: 'OpenAI', defaultModel: 'gpt-4o-mini', baseUrl: 'https://api.openai.com/v1' },
  { id: 'siliconflow', name: '硅基流动', defaultModel: 'Qwen/Qwen2.5-72B-Instruct', baseUrl: 'https://api.siliconflow.cn/v1' },
  { id: 'custom', name: '自定义兼容', defaultModel: 'custom-model', baseUrl: '' },
];

export const CACHE_CAPS = [
  { value: 'hires', label: 'Hi-Res 母带' },
  { value: 'flac', label: 'FLAC 无损' },
  { value: '320k', label: '320k 极高' },
  { value: '128k', label: '128k 标准' },
];

export const LYRIC_FORMATS = [
  { value: 'spl', label: '逐字 LRC / Salt Player Lyrics' },
  { value: 'lrc', label: '标准 LRC（逐行）' },
  { value: 'ttml', label: 'TTML（翻译 · 音译 · 对唱）' },
  { value: 'lyl', label: 'LYL' },
];

export interface DownloadQualityOption {
  id: 'hires' | 'flac' | '320k' | '128k';
  tier: string;
  name: string;
  spec: string;
  size: string;
  lossless: boolean;
}

export const DOWNLOAD_QUALITIES: DownloadQualityOption[] = [
  { id: 'hires', tier: 'Hi-Res', name: 'Hi-Res 母带', spec: '96kHz / 24-bit · FLAC', size: '64.2 MB', lossless: true },
  { id: 'flac', tier: 'SQ', name: 'FLAC 无损', spec: '44.1kHz / 16-bit · FLAC', size: '32.8 MB', lossless: true },
  { id: '320k', tier: 'HQ', name: '320k 极高', spec: '320 kbps · MP3', size: '10.4 MB', lossless: false },
  { id: '128k', tier: 'STD', name: '128k 标准', spec: '128 kbps · MP3', size: '4.1 MB', lossless: false },
];

export interface DownloadTaskItem {
  id: string;
  trackId: string;
  title: string;
  artist: string;
  cover?: string;
  quality: string;
  size: string;
  progress: number;
  status: 'downloading' | 'completed';
}

export interface DlnaDevice {
  id: string;
  name: string;
  meta: string;
}

export interface TogetherRoom {
  id: string;
  name: string;
  duo: boolean;
  accessCode: string;
  isOwner: boolean;
  playbackPermission: 'owner_admin' | 'all_members';
  songRequestPolicy: 'approval' | 'direct';
  members: Array<{ id: string; name: string; isOwner: boolean }>;
  latencyMs: number;
}

export interface TogetherRequest {
  id: string;
  trackTitle: string;
  trackArtist: string;
  trackImg: string;
  requester: string;
  time: string;
}

export interface TogetherMessage {
  id: string;
  sys?: boolean;
  user?: string;
  text: string;
}

export interface PreferencesState {
  // Appearance: Global custom wallpaper/background
  bgEnabled: boolean;
  bgSrc: string;
  bgFileName: string;
  bgIsVideo: boolean;
  bgOpacity: number;
  bgBlur: number;
  bgBrightness: number;
  bgSbBlur: number;
  bgSbOpacity: number;
  bgSbColor: string;

  // Audio & Playback
  outputDevice: string;
  abDeviceA: string;
  abDeviceB: string;
  abActive: 'A' | 'B';
  dlnaDevices: DlnaDevice[];
  dlnaSelected: string;
  proEqOn: boolean;
  proEqPreset: string;
  proEqVals: number[];
  customEqPresets: Record<string, number[]>;
  fpEqPreset: string;
  fpEqVals: number[];
  fxBassOn: boolean;
  fxBassGain: number;
  fxBassLevel: '轻度' | '中度' | '重度';
  fxSurroundOn: boolean;
  fxSurroundRoom: '关闭' | '小房间' | '中厅堂' | '大教堂';
  fxBalanceOn: boolean;
  fxBalanceVal: number;
  fxLoudnessOn: boolean;
  fxLoudnessLevel: '轻度' | '标准' | '强力';
  visBounceLyric: boolean;
  visBgMotion: boolean;
  visAudioSpectrum: boolean;

  // Storage & Downloads
  cacheDir: string;
  downloadDir: string;
  cacheUsedGb: number;
  cacheMaxGb: number;
  cacheQualityCap: string;
  autoCache: boolean;
  fileNameTpl: string;
  tagBasic: boolean;
  tagCover: boolean;
  tagLyrics: boolean;
  downloadLyricFile: boolean;
  lyricExportFormat: string;
  lyricExtMode: 'follow' | 'custom';
  lyricCustomExt: string;

  // Network & Proxy
  proxyMode: 'none' | 'system' | 'http' | 'socks5';
  proxyHost: string;
  proxyPort: string;
  proxyUser: string;
  proxyPass: string;
  trustSystemCert: boolean;

  // AI Assistant
  aiProvider: string;
  aiApiKey: string;
  aiModel: string;
  aiBaseUrl: string;
  aiSaved: boolean;
  aiOrbEnabled: boolean;

  // Cloud Sync & Account
  cloudServerUrl: string;
  cloudServerConnected: boolean;
  cloudServerPing: string;
  loggedIn: boolean;
  userName: string;
  cloudSyncPlaylists: boolean;
  cloudSyncPlugins: boolean;

  // Lyric extended settings (prototype parity)
  lrcShadow: string;
  lrcMaskColor: string;
  lrcAnim: boolean;
  lrcWordByWord: boolean;
  lrcStatusBar: boolean;

  // Downloads & Cache (prototype parity)
  downloadedTrackIds: string[];
  cachedTrackIds: string[];
  downloadTasks: DownloadTaskItem[];

  // Together Listening
  togetherRoom: TogetherRoom | null;
  togetherRecentRooms: Array<{
    id: string;
    name: string;
    duo: boolean;
    accessCode: string;
    lastSong: string;
    updated: string;
  }>;
  togetherRequests: TogetherRequest[];
  togetherMessages: TogetherMessage[];
}

const PREFS_STORAGE_KEY = 'noramusic.desktop.v1.preferences';

const DEFAULT_PREFS: PreferencesState = {
  bgEnabled: false,
  bgSrc: '/assets/desktop/cover-3.jpg',
  bgFileName: '静谧雪山 (cover-3.jpg)',
  bgIsVideo: false,
  bgOpacity: 38,
  bgBlur: 12,
  bgBrightness: 85,
  bgSbBlur: 14,
  bgSbOpacity: 45,
  bgSbColor: '',

  outputDevice: OUTPUT_DEVICES[0],
  abDeviceA: OUTPUT_DEVICES[0],
  abDeviceB: OUTPUT_DEVICES[1],
  abActive: 'A',
  dlnaDevices: [],
  dlnaSelected: '',
  proEqOn: false,
  proEqPreset: 'Flat (原声)',
  proEqVals: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  customEqPresets: {},
  fpEqPreset: '默认',
  fpEqVals: [0, 0, 0, 0, 0],
  fxBassOn: false,
  fxBassGain: 35,
  fxBassLevel: '轻度',
  fxSurroundOn: false,
  fxSurroundRoom: '关闭',
  fxBalanceOn: true,
  fxBalanceVal: 0,
  fxLoudnessOn: false,
  fxLoudnessLevel: '标准',
  visBounceLyric: true,
  visBgMotion: true,
  visAudioSpectrum: true,

  cacheDir: '~/Library/Caches/NoraMusic/music-cache',
  downloadDir: '~/Music/NoraMusic/songs',
  cacheUsedGb: 1.42,
  cacheMaxGb: 15,
  cacheQualityCap: 'flac',
  autoCache: true,
  fileNameTpl: '%t - %s',
  tagBasic: true,
  tagCover: true,
  tagLyrics: true,
  downloadLyricFile: false,
  lyricExportFormat: 'spl',
  lyricExtMode: 'follow',
  lyricCustomExt: '.lrc',

  proxyMode: 'none',
  proxyHost: '',
  proxyPort: '',
  proxyUser: '',
  proxyPass: '',
  trustSystemCert: false,

  aiProvider: 'deepseek',
  aiApiKey: '',
  aiModel: 'deepseek-chat',
  aiBaseUrl: '',
  aiSaved: false,
  aiOrbEnabled: true,

  cloudServerUrl: '',
  cloudServerConnected: false,
  cloudServerPing: '22ms',
  loggedIn: false,
  userName: 'mynora',
  cloudSyncPlaylists: true,
  cloudSyncPlugins: true,

  lrcShadow: 'rgba(0,0,0,0.45)',
  lrcMaskColor: 'rgba(0,0,0,0.32)',
  lrcAnim: true,
  lrcWordByWord: true,
  lrcStatusBar: false,

  downloadedTrackIds: [],
  cachedTrackIds: [],
  downloadTasks: [],

  togetherRoom: null,
  togetherRecentRooms: [
    {
      id: 'NORA-842',
      name: '周末母带试听室',
      duo: false,
      accessCode: '8842AA',
      lastSong: '七里香 · 周杰伦',
      updated: '10 分钟前',
    },
    {
      id: 'NORA-204',
      name: '两人深夜电台',
      duo: true,
      accessCode: '',
      lastSong: '晴天 · 周杰伦',
      updated: '昨天',
    },
  ],
  togetherRequests: [
    {
      id: 'req_1',
      trackTitle: '晴天',
      trackArtist: '周杰伦',
      trackImg: '/assets/desktop/cover-2.jpg',
      requester: 'K',
      time: '1 分钟前',
    },
    {
      id: 'req_2',
      trackTitle: '江南',
      trackArtist: '林俊杰',
      trackImg: '/assets/desktop/cover-3.jpg',
      requester: 'M',
      time: '刚刚',
    },
  ],
  togetherMessages: [
    { id: 'm0', sys: true, text: '已建立毫秒级房间进度同步' },
    { id: 'm1', user: 'K', text: '这版母带前奏的吉他泛音太通透了' },
    { id: 'm2', user: 'M', text: '我刚提交了一首点歌申请，房主帮我通过一下～' },
  ],
};

function loadInitialPrefs(): PreferencesState {
  if (typeof window === 'undefined' || !window.localStorage) return DEFAULT_PREFS;
  try {
    const raw = window.localStorage.getItem(PREFS_STORAGE_KEY);
    if (!raw) return DEFAULT_PREFS;
    const parsed = JSON.parse(raw) as Partial<PreferencesState>;
    // Never restore ephemeral blob URLs across restarts
    const safeBgSrc =
      parsed.bgSrc && parsed.bgSrc.startsWith('blob:') ? DEFAULT_PREFS.bgSrc : parsed.bgSrc;
    return {
      ...DEFAULT_PREFS,
      ...parsed,
      bgSrc: safeBgSrc ?? DEFAULT_PREFS.bgSrc,
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

export function proEqToFpEq(pro: number[]): number[] {
  const clamp = (v: number) => Math.max(-6, Math.min(6, Math.round(v / 2)));
  return [
    clamp(((pro[0] || 0) + (pro[1] || 0)) / 2),
    clamp(((pro[2] || 0) + (pro[3] || 0)) / 2),
    clamp(((pro[4] || 0) + (pro[5] || 0)) / 2),
    clamp(((pro[6] || 0) + (pro[7] || 0)) / 2),
    clamp(((pro[8] || 0) + (pro[9] || 0)) / 2),
  ];
}

export function fpEqToProEq(fp: number[]): number[] {
  const s = (v: number) => Math.max(-12, Math.min(12, v * 2));
  return [
    s(fp[0] || 0),
    s(fp[0] || 0),
    s(fp[1] || 0),
    s(fp[1] || 0),
    s(fp[2] || 0),
    s(fp[2] || 0),
    s(fp[3] || 0),
    s(fp[3] || 0),
    s(fp[4] || 0),
    s(fp[4] || 0),
  ];
}

interface PreferencesContextValue {
  prefs: PreferencesState;
  patchPrefs: (patch: Partial<PreferencesState>) => void;
  setProEqBand: (idx: number, val: number) => void;
  applyProEqPreset: (name: string) => void;
  setFpEqBand: (idx: number, val: number) => void;
  applyFpEqPreset: (name: string) => void;
  resetProEq: () => void;
  resetAllFx: () => void;
  toggleABDevice: () => { active: 'A' | 'B'; device: string };
  startDownloadTrack: (
    track: { id: string; title: string; artist: string; cover?: string },
    quality?: 'hires' | 'flac' | '320k' | '128k'
  ) => void;
  downloadPlaylistAll: (
    tracks: Array<{ id: string; title: string; artist: string; cover?: string }>,
    quality?: 'hires' | 'flac' | '320k' | '128k'
  ) => number;
  completeDownloadTask: (taskId: string) => void;
  cancelDownloadTask: (taskId: string) => void;
  removeDownloadedTrack: (trackId: string) => void;
  removeCachedTrack: (trackId: string) => void;
  clearAllCache: () => void;
}

const PreferencesCtx = createContext<PreferencesContextValue | null>(null);

export const PreferencesProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [prefs, setPrefs] = useState<PreferencesState>(loadInitialPrefs);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.localStorage) return;
    try {
      const toSave = { ...prefs, dlnaDevices: [] };
      window.localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(toSave));
    } catch {
      // ignore quota errors
    }
  }, [prefs]);

  const patchPrefs = useCallback((patch: Partial<PreferencesState>) => {
    setPrefs((prev) => ({ ...prev, ...patch }));
  }, []);

  const setProEqBand = useCallback((idx: number, val: number) => {
    setPrefs((prev) => {
      const next = [...prev.proEqVals];
      next[idx] = val;
      return {
        ...prev,
        proEqOn: true,
        proEqPreset: '自定义',
        proEqVals: next,
        fpEqPreset: '',
        fpEqVals: proEqToFpEq(next),
      };
    });
  }, []);

  const applyProEqPreset = useCallback((name: string) => {
    setPrefs((prev) => {
      const allPresets = { ...PRO_EQ_PRESETS, ...prev.customEqPresets };
      const vals = allPresets[name] ? [...allPresets[name]] : [0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
      return {
        ...prev,
        proEqOn: true,
        proEqPreset: name,
        proEqVals: vals,
        fpEqVals: proEqToFpEq(vals),
      };
    });
  }, []);

  const setFpEqBand = useCallback((idx: number, val: number) => {
    setPrefs((prev) => {
      const next = [...prev.fpEqVals];
      next[idx] = val;
      return {
        ...prev,
        proEqOn: true,
        fpEqPreset: '',
        fpEqVals: next,
        proEqPreset: '自定义',
        proEqVals: fpEqToProEq(next),
      };
    });
  }, []);

  const applyFpEqPreset = useCallback((name: string) => {
    setPrefs((prev) => {
      const vals = FP_EQ_PRESETS[name] ? [...FP_EQ_PRESETS[name]] : [0, 0, 0, 0, 0];
      return {
        ...prev,
        proEqOn: name !== '默认',
        fpEqPreset: name,
        fpEqVals: vals,
        proEqPreset: name === '默认' ? 'Flat (原声)' : name,
        proEqVals: fpEqToProEq(vals),
      };
    });
  }, []);

  const resetProEq = useCallback(() => {
    setPrefs((prev) => ({
      ...prev,
      proEqPreset: 'Flat (原声)',
      proEqVals: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      fpEqPreset: '默认',
      fpEqVals: [0, 0, 0, 0, 0],
    }));
  }, []);

  const resetAllFx = useCallback(() => {
    setPrefs((prev) => ({
      ...prev,
      fxBassOn: false,
      fxBassGain: 35,
      fxBassLevel: '轻度',
      fxSurroundOn: false,
      fxSurroundRoom: '关闭',
      fxBalanceOn: true,
      fxBalanceVal: 0,
      fxLoudnessOn: false,
      fxLoudnessLevel: '标准',
    }));
  }, []);

  const toggleABDevice = useCallback(() => {
    let result: { active: 'A' | 'B'; device: string } = {
      active: 'A',
      device: OUTPUT_DEVICES[0],
    };
    setPrefs((prev) => {
      const nextActive: 'A' | 'B' = prev.abActive === 'A' ? 'B' : 'A';
      const nextDev = nextActive === 'A' ? prev.abDeviceA : prev.abDeviceB;
      result = { active: nextActive, device: nextDev };
      return {
        ...prev,
        abActive: nextActive,
        outputDevice: nextDev,
      };
    });
    return result;
  }, []);

  const startDownloadTrack = useCallback(
    (
      track: { id: string; title: string; artist: string; cover?: string },
      quality: 'hires' | 'flac' | '320k' | '128k' = 'flac'
    ) => {
      const opt = DOWNLOAD_QUALITIES.find((q) => q.id === quality) ?? DOWNLOAD_QUALITIES[1];
      setPrefs((prev) => {
        if (prev.downloadTasks.some((t) => t.trackId === track.id && t.status === 'downloading')) {
          return prev;
        }
        const task: DownloadTaskItem = {
          id: `dl_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          trackId: track.id,
          title: track.title,
          artist: track.artist,
          cover: track.cover,
          quality: opt.tier === 'SQ' ? 'FLAC' : opt.tier === 'HQ' ? '320k' : opt.tier === 'STD' ? '128k' : 'Hi-Res',
          size: opt.size,
          progress: 34,
          status: 'downloading',
        };
        return {
          ...prev,
          downloadTasks: [task, ...prev.downloadTasks],
        };
      });
    },
    []
  );

  const downloadPlaylistAll = useCallback(
    (
      tracks: Array<{ id: string; title: string; artist: string; cover?: string }>,
      quality: 'hires' | 'flac' | '320k' | '128k' = 'flac'
    ) => {
      const opt = DOWNLOAD_QUALITIES.find((q) => q.id === quality) ?? DOWNLOAD_QUALITIES[1];
      let addedCount = 0;
      setPrefs((prev) => {
        const existingActive = new Set(
          prev.downloadTasks.filter((t) => t.status === 'downloading').map((t) => t.trackId)
        );
        const existingDone = new Set(prev.downloadedTrackIds);
        const newTasks: DownloadTaskItem[] = [];
        tracks.forEach((tr, idx) => {
          if (existingActive.has(tr.id) || existingDone.has(tr.id)) return;
          newTasks.push({
            id: `dl_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 5)}`,
            trackId: tr.id,
            title: tr.title,
            artist: tr.artist,
            cover: tr.cover,
            quality: opt.tier === 'SQ' ? 'FLAC' : opt.tier === 'HQ' ? '320k' : opt.tier === 'STD' ? '128k' : 'Hi-Res',
            size: opt.size,
            progress: Math.min(82, 18 + idx * 14),
            status: 'downloading',
          });
        });
        addedCount = newTasks.length;
        if (newTasks.length === 0) return prev;
        return {
          ...prev,
          downloadTasks: [...newTasks, ...prev.downloadTasks],
        };
      });
      return addedCount;
    },
    []
  );

  const completeDownloadTask = useCallback((taskId: string) => {
    setPrefs((prev) => {
      const target = prev.downloadTasks.find((t) => t.id === taskId);
      if (!target) return prev;
      const nextTasks = prev.downloadTasks.map((t) =>
        t.id === taskId ? { ...t, progress: 100, status: 'completed' as const } : t
      );
      const nextDownloaded = prev.downloadedTrackIds.includes(target.trackId)
        ? prev.downloadedTrackIds
        : [target.trackId, ...prev.downloadedTrackIds];
      return {
        ...prev,
        downloadTasks: nextTasks,
        downloadedTrackIds: nextDownloaded,
      };
    });
  }, []);

  const cancelDownloadTask = useCallback((taskId: string) => {
    setPrefs((prev) => ({
      ...prev,
      downloadTasks: prev.downloadTasks.filter((t) => t.id !== taskId),
    }));
  }, []);

  const removeDownloadedTrack = useCallback((trackId: string) => {
    setPrefs((prev) => ({
      ...prev,
      downloadedTrackIds: prev.downloadedTrackIds.filter((id) => id !== trackId),
      downloadTasks: prev.downloadTasks.filter((t) => t.trackId !== trackId),
    }));
  }, []);

  const removeCachedTrack = useCallback((trackId: string) => {
    setPrefs((prev) => ({
      ...prev,
      cachedTrackIds: prev.cachedTrackIds.filter((id) => id !== trackId),
      cacheUsedGb: Math.max(0, Number((prev.cacheUsedGb - 0.04).toFixed(2))),
    }));
  }, []);

  const clearAllCache = useCallback(() => {
    setPrefs((prev) => ({
      ...prev,
      cachedTrackIds: [],
      cacheUsedGb: 0,
    }));
  }, []);

  const value = useMemo<PreferencesContextValue>(
    () => ({
      prefs,
      patchPrefs,
      setProEqBand,
      applyProEqPreset,
      setFpEqBand,
      applyFpEqPreset,
      resetProEq,
      resetAllFx,
      toggleABDevice,
      startDownloadTrack,
      downloadPlaylistAll,
      completeDownloadTask,
      cancelDownloadTask,
      removeDownloadedTrack,
      removeCachedTrack,
      clearAllCache,
    }),
    [
      prefs,
      patchPrefs,
      setProEqBand,
      applyProEqPreset,
      setFpEqBand,
      applyFpEqPreset,
      resetProEq,
      resetAllFx,
      toggleABDevice,
      startDownloadTrack,
      downloadPlaylistAll,
      completeDownloadTask,
      cancelDownloadTask,
      removeDownloadedTrack,
      removeCachedTrack,
      clearAllCache,
    ]
  );

  return <PreferencesCtx.Provider value={value}>{children}</PreferencesCtx.Provider>;
};

export function usePreferences(): PreferencesContextValue {
  const ctx = useContext(PreferencesCtx);
  if (!ctx) throw new Error('usePreferences must be used inside PreferencesProvider');
  return ctx;
}
