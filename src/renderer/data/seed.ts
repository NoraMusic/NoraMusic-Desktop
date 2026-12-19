import { DEFAULT_CLOUD_SETTINGS } from '../../shared/cloud';
import { DEFAULT_AI_SETTINGS, DEFAULT_NETWORK_SETTINGS } from '../../shared/remoteSettings';
import { DEFAULT_STORAGE_SETTINGS } from '../../shared/storageSettings';
import { DEFAULT_AUDIO_SETTINGS } from '../../shared/audioSettings';
import { DEFAULT_BACKGROUND, DEFAULT_LYRIC_BEHAVIOR } from '../../shared/settings';
import mockRaw from './mockTracks.json';
import {
  trackKeyToId,
  type AppCapabilities,
  type DesktopSettings,
  type EditorialCardDTO,
  type LibraryRootDTO,
  type LyricLine,
  type MusicSourceDTO,
  type PlaylistSummary,
  type PluginDTO,
  type PluginRepoDTO,
  type Quality,
  type ShortcutBinding,
  type TrackKey,
  type TrackSummary,
} from '../../shared';

interface RawTrack {
  id: string;
  title: string;
  artist: string;
  album: string;
  dur: string;
  durSec: number;
  size?: string;
  srLabel?: string;
  q: string;
  catalogId: string;
  img: string;
  fav: boolean;
  downloaded: boolean;
  cached: boolean;
  playedAt?: string;
  lyrics?: Array<{ time: number; cn: string; en?: string }>;
}

interface RawPlaylist {
  id: string;
  name: string;
  sub: string;
  img: string;
  tracks: string[];
  custom?: boolean;
}

interface RawRank {
  id: string;
  name: string;
  plId: string;
  img: string;
  tracks: string[];
}

interface RawMockData {
  tracks: RawTrack[];
  playlists: RawPlaylist[];
  ranks: RawRank[];
}

const raw = mockRaw as RawMockData;

const EN_LYRIC_MAP: Record<string, string> = {
  '窗外的麻雀在电线杆上多嘴': 'Sparrows outside the window chatter on the power lines',
  '你说这一句很有夏天的感觉': 'You said that line felt just like summer',
  '手中的铅笔在纸上来来回回': 'The pencil in my hand moves back and forth on the paper',
  '我用几行字形容你是我的谁': 'I write a few lines to describe who you are to me',
  '秋刀鱼的滋味猫跟你都想了解': 'The taste of saury, both the cat and you want to know',
  '初恋的香味就这样被我们寻回': 'The scent of first love is found again by us just like this',
  '那温暖的阳光像刚摘的鲜艳草莓': 'That warm sunlight is like freshly picked bright strawberries',
  '你说你舍不得吃掉这一种感觉': 'You said you could not bear to finish this feeling',
  '雨下整夜我的爱溢出就像雨水': 'Rain falls all night, my love overflows like rainwater',
  '院子落叶跟我的思念厚厚一叠': 'Fallen leaves in the yard pile thick as my longing for you',
  '几句是非也无法将我的热情冷却': 'A few words of gossip can never cool my passion down',
  '你出现在我诗的每一页': 'You appear on every single page of my poem',
  '窗台蝴蝶像诗里纷飞的美丽章节': 'Butterflies by the sill flutter like verses in a poem',
  '我接着写': 'I keep on writing',
  '把永远爱你写进诗的结尾': 'Writing "love you forever" into the ending of the poem',
  '你是我唯一想要的了解': 'You are the only one I ever want to understand',
  '那饱满的稻穗幸福了这个季节': 'Full ears of rice bless this entire season',
  '而你的脸颊像田里熟透的番茄': 'And your cheeks glow like ripe tomatoes in the field',
  '你突然对我说七里香的名字很美': 'You suddenly told me how lovely the name Orange Jasmine is',
  '我此刻却只想亲吻你倔强的嘴': 'Yet all I want right now is to kiss your stubborn lips',
  '整夜我的爱溢出就像雨水': 'All night long my love overflows like rainwater',
  '风到这里就是黏': 'The wind turns tender and lingers here',
  '黏住过客的思念': "Holding fast to a traveler's longing",
  '对这个世界如果你有太多的抱怨': 'If you have too many complaints about this world',
  '跌倒了就不敢继续往前走': 'And dare not keep walking after you fall',
};

export interface AccentPreset {
  name: string;
  light: string;
  dark: string;
  hoverLight: string;
  hoverDark: string;
  fgLight: string;
  fgDark: string;
  vivid: string;
  textLight: string;
  textDark: string;
  soft: string;
}

export const ACCENTS: AccentPreset[] = [
  {
    name: '苹果红',
    light: '#fa2d48',
    dark: '#fa2d48',
    hoverLight: '#e01e3c',
    hoverDark: '#e01e3c',
    fgLight: '#ffffff',
    fgDark: '#ffffff',
    vivid: '#fa2d48',
    textLight: '#d01536',
    textDark: '#ff5c72',
    soft: 'rgba(250,45,72,0.12)',
  },
  {
    name: '深海蓝',
    light: '#0060c0',
    dark: '#0a74e6',
    hoverLight: '#004f9e',
    hoverDark: '#0762c4',
    fgLight: '#ffffff',
    fgDark: '#ffffff',
    vivid: '#007aff',
    textLight: '#005bb5',
    textDark: '#5ac8fa',
    soft: 'rgba(0,122,255,0.12)',
  },
  {
    name: '靛青紫',
    light: '#514fd1',
    dark: '#5b59d6',
    hoverLight: '#4341ba',
    hoverDark: '#4d4bc4',
    fgLight: '#ffffff',
    fgDark: '#ffffff',
    vivid: '#5e5ce6',
    textLight: '#4947b8',
    textDark: '#9d9bff',
    soft: 'rgba(88,86,214,0.12)',
  },
  {
    name: '石墨灰',
    light: '#3a3a3c',
    dark: '#e5e5ea',
    hoverLight: '#2c2c2e',
    hoverDark: '#ffffff',
    fgLight: '#ffffff',
    fgDark: '#161618',
    vivid: '#636366',
    textLight: '#1d1d1f',
    textDark: '#f5f5f7',
    soft: 'rgba(142,142,147,0.14)',
  },
];

export const DEFAULT_GLOBAL_SHORTCUTS: ShortcutBinding[] = [
  { id: 'play_pause', name: '播放 / 暂停', desc: '全局切换播放状态', keys: 'Ctrl+Alt+P' },
  { id: 'prev', name: '上一首', desc: '全局切换到上一首', keys: 'Ctrl+Alt+Left' },
  { id: 'next', name: '下一首', desc: '全局切换到下一首', keys: 'Ctrl+Alt+Right' },
  { id: 'seek_back', name: '快退', desc: '全局快退 5 秒', keys: 'Ctrl+Alt+J' },
  { id: 'seek_fwd', name: '快进', desc: '全局快进 5 秒', keys: 'Ctrl+Alt+L' },
  { id: 'dlyric', name: '桌面歌词', desc: '全局切换桌面歌词显示 / 隐藏', keys: 'Ctrl+Alt+D' },
  { id: 'vol_down', name: '音量 -', desc: '全局音量降低 5%', keys: 'Ctrl+Alt+Down' },
  { id: 'vol_up', name: '音量 +', desc: '全局音量提升 5%', keys: 'Ctrl+Alt+Up' },
  { id: 'mode_seq', name: '顺序播放', desc: '切换为顺序播放', keys: 'Ctrl+Alt+4' },
  { id: 'mode_shuf', name: '随机播放', desc: '切换为随机播放', keys: 'Ctrl+Alt+5' },
  { id: 'mode_loop', name: '单曲循环切换', desc: '切换单曲循环 / 顺序播放', keys: 'Ctrl+Alt+6' },
  { id: 'fav', name: '喜欢 / 取消喜欢', desc: '切换当前播放歌曲的喜欢状态', keys: 'Ctrl+Alt+K' },
];

export const LOCAL_SHORTCUTS = [
  { name: '播放 / 暂停', desc: '切换播放状态', key: 'Space' },
  { name: '搜索曲库', desc: '聚焦左侧搜索框并恢复主窗', key: 'Ctrl/Cmd + K' },
  { name: '音量 +', desc: '音量提升 5%', key: '↑' },
  { name: '音量 -', desc: '音量降低 5%', key: '↓' },
  { name: '快退', desc: '快退 5 秒', key: '←' },
  { name: '快进', desc: '快进 5 秒', key: '→' },
  { name: '全屏播放', desc: '切换沉浸播放面板', key: 'F' },
  { name: '解锁桌面歌词', desc: '锁定态下可从主窗、托盘或快捷键恢复', key: 'Ctrl+Alt+U' },
];

export const LRC_FONT_OPTIONS = [
  { id: 'system-ui', label: '系统默认', family: 'system-ui, -apple-system, "Segoe UI", sans-serif' },
  { id: 'PingFangSC-Semibold', label: '苹方中粗', family: '"PingFang SC", "Hiragino Sans GB"' },
  { id: 'SFProDisplay', label: 'SF Pro Display', family: '"SF Pro Display", -apple-system' },
  { id: 'SegoeUI', label: 'Segoe UI Variable', family: '"Segoe UI Variable", "Microsoft YaHei UI"' },
  { id: 'Songti', label: '思源宋体', family: '"Songti SC", "Noto Serif SC", serif' },
];

export const DEFAULT_CAPABILITIES: AppCapabilities = {
  downloads: false,
  cloudSync: false,
  together: false,
  recognize: false,
  aiAssistant: false,
  proEq: false,
  dlna: false,
  customBg: false,
  networkProxy: false,
  ceruSourceProtocol: false,
};

export function createDefaultSettings(): DesktopSettings {
  return {
    themeMode: 'light',
    accentIdx: 0,
    osStyle: typeof navigator !== 'undefined' && /win/i.test(navigator.userAgent) ? 'windows' : 'macos',
    glassLevel: 'standard',
    ...DEFAULT_BACKGROUND,
    ...DEFAULT_AUDIO_SETTINGS,
    ...DEFAULT_NETWORK_SETTINGS,
    ...DEFAULT_AI_SETTINGS,
    ...DEFAULT_CLOUD_SETTINGS,
    ...DEFAULT_STORAGE_SETTINGS,
    ...DEFAULT_LYRIC_BEHAVIOR,
    prefQuality: 'flac24bit',
    crossfade: true,
    lyricOffsetMs: 0,
    lrcFonts: ['PingFangSC-Semibold'],
    lrcSize: 28,
    lrcWeight: '600',
    lrcColor: '#73BCFC',
    lrcShadow: 'rgba(255, 255, 255, 0.45)',
    lrcAlign: 'center',
    lrcMaskOn: false,
    lrcMaskColor: 'rgba(0, 0, 0, 0.25)',
    lrcShowTrans: true,
    lrcDoubleLine: true,
    lrcAlwaysSongInfo: false,
    dlStyle: 'glass',
    dlSubMode: 'next',
    dlFontSize: 24,
    dlBgAlpha: 74,
    dlAlign: 'center',
    dlUseCustomStyle: false,
    globalKeysEnabled: true,
    globalShortcuts: DEFAULT_GLOBAL_SHORTCUTS.map((s) => ({ ...s })),
    minimizeToTray: false,
    pagePreload: true,
    hdMediaCover: false,
  };
}

function catalogToPlatform(catalogId: string): string {
  if (catalogId === 'p_cat_qq') return 'tx';
  if (catalogId === 'p_cat_bili') return 'bili';
  return 'wy';
}

function catalogToShortName(catalogId: string): string {
  if (catalogId === 'p_cat_qq') return 'QQ音乐';
  if (catalogId === 'p_cat_bili') return 'B站';
  if (catalogId === 'p_cat_ytm') return 'YT Music';
  return '网易云';
}

function mapQualities(q: string): Quality[] {
  if (q === 'Hi-Res') return ['flac24bit', 'flac', '320k', '128k'];
  if (q === 'FLAC') return ['flac', '320k', '128k'];
  if (q === '320k') return ['320k', '128k'];
  return ['128k'];
}

export function normalizeAssetUrl(path: string): string {
  if (!path) return '/assets/desktop/cover-1.jpg';
  if (path.startsWith('http') || path.startsWith('/') || path.startsWith('data:')) return path;
  return `/${path}`;
}

export interface SeedBundle {
  tracks: TrackSummary[];
  rawIdToTrackId: Map<string, string>;
  lyricsByTrackId: Map<string, LyricLine[]>;
  favoriteTrackIds: string[];
  playlists: PlaylistSummary[];
  ranks: Array<{ id: string; name: string; playlistId: string; artworkUrl: string; trackIds: string[] }>;
  editorials: EditorialCardDTO[];
  plugins: PluginDTO[];
  repos: PluginRepoDTO[];
  sources: MusicSourceDTO[];
  localRoots: LibraryRootDTO[];
}

export function buildSeedBundle(): SeedBundle {
  const rawIdToTrackId = new Map<string, string>();
  const lyricsByTrackId = new Map<string, LyricLine[]>();
  const tracks: TrackSummary[] = [];
  const favoriteTrackIds: string[] = [];

  // Map 87 prototype tracks as remote catalog tracks + create 6 real local imported tracks
  raw.tracks.forEach((rt, idx) => {
    const platform = catalogToPlatform(rt.catalogId);
    const key: TrackKey = { kind: 'remote', platform, trackId: rt.id };
    const id = trackKeyToId(key);
    rawIdToTrackId.set(rt.id, id);

    // Deliberately make one track have no lyrics and one track unseekable stream for V1 state testing
    const isNoLyricDemo = idx === 6;
    const isUnseekableDemo = idx === 7;
    const isUnknownDurDemo = idx === 8;

    const summary: TrackSummary = {
      key,
      id,
      title: rt.title,
      artists: rt.artist.split(/[/、,]/).map((s) => s.trim()).filter(Boolean),
      artistText: rt.artist,
      album: rt.album,
      durationMs: isUnknownDurDemo ? null : (rt.durSec || 240) * 1000,
      artwork: { kind: 'asset', url: normalizeAssetUrl(rt.img) },
      qualities: mapQualities(rt.q),
      qualityBadge: rt.q,
      providerId: rt.catalogId,
      providerName: catalogToShortName(rt.catalogId),
      providerIds: [rt.catalogId],
      sizeLabel: rt.size,
      srLabel: rt.srLabel,
      downloaded: rt.downloaded,
      cached: rt.cached,
      playedAtLabel: rt.playedAt || '最近',
      seekableHint: !isUnseekableDemo,
      unseekableReason: isUnseekableDemo ? '当前上游音频流不支持 HTTP Range 随机定位' : undefined,
    };

    tracks.push(summary);
    if (rt.fav) favoriteTrackIds.push(id);

    if (!isNoLyricDemo && rt.lyrics && rt.lyrics.length > 0) {
      lyricsByTrackId.set(
        id,
        rt.lyrics.map((l) => ({
          startMs: Math.round(l.time * 1000),
          text: l.cn,
          translation: l.en || EN_LYRIC_MAP[l.cn] || undefined,
        }))
      );
    } else {
      lyricsByTrackId.set(id, []);
    }
  });

  // Create local library tracks (MP3, AAC/M4A, FLAC — including one missing-file example for relocate verification)
  const localSeeds: Array<{
    fileId: string;
    title: string;
    artist: string;
    album: string;
    durationMs: number;
    quality: Quality;
    badge: string;
    path: string;
    img: string;
    missing?: boolean;
    lyrics?: LyricLine[];
  }> = [
    {
      fileId: 'loc_flac_01',
      title: '七里香 (本地母带)',
      artist: '周杰伦',
      album: '七里香 [24bit FLAC]',
      durationMs: 299000,
      quality: 'flac24bit',
      badge: 'FLAC',
      path: '音乐/华语无损/周杰伦 - 七里香.flac',
      img: '/assets/desktop/cover-1.jpg',
      lyrics: [
        { startMs: 0, text: '七里香 - 周杰伦 (本地 LRC)', translation: 'Orange Jasmine - Jay Chou' },
        { startMs: 6000, text: '窗外的麻雀在电线杆上多嘴', translation: 'Sparrows outside the window chatter on the power lines' },
        { startMs: 13000, text: '你说这一句很有夏天的感觉', translation: 'You said that line felt just like summer' },
        { startMs: 20000, text: '手中的铅笔在纸上来来回回', translation: 'The pencil in my hand moves back and forth on the paper' },
        { startMs: 27000, text: '雨下整夜我的爱溢出就像雨水', translation: 'Rain falls all night, my love overflows like rainwater' },
      ],
    },
    {
      fileId: 'loc_m4a_02',
      title: '晴天 (本地 AAC)',
      artist: '周杰伦',
      album: '叶惠美 [M4A]',
      durationMs: 269000,
      quality: '320k',
      badge: 'AAC',
      path: '音乐/华语无损/周杰伦 - 晴天.m4a',
      img: '/assets/desktop/cover-2.jpg',
      lyrics: [
        { startMs: 0, text: '晴天 - 周杰伦 (内嵌标签歌词)' },
        { startMs: 8000, text: '故事的小黄花 从出生那年就飘着' },
        { startMs: 16000, text: '童年的荡秋千 随记忆一直晃到现在' },
      ],
    },
    {
      fileId: 'loc_mp3_03',
      title: '江南 (本地 MP3)',
      artist: '林俊杰',
      album: '第二天堂 [320k MP3]',
      durationMs: 267000,
      quality: '320k',
      badge: 'MP3',
      path: '音乐/华语无损/林俊杰 - 江南.mp3',
      img: '/assets/desktop/cover-3.jpg',
      lyrics: [
        { startMs: 0, text: '风到这里就是黏', translation: 'The wind turns tender and lingers here' },
        { startMs: 7000, text: '黏住过客的思念', translation: "Holding fast to a traveler's longing" },
      ],
    },
    {
      fileId: 'loc_flac_04',
      title: '纯音乐测试 · 夜间雨声 (无歌词)',
      artist: 'Nora Sound Lab',
      album: '本地测试样本',
      durationMs: 195000,
      quality: 'flac',
      badge: 'FLAC',
      path: '音乐/华语无损/夜间雨声.flac',
      img: '/assets/desktop/cover-4.jpg',
      lyrics: [],
    },
    {
      fileId: 'loc_missing_05',
      title: '稻香 (已移动文件示例)',
      artist: '周杰伦',
      album: '魔杰座 [FLAC]',
      durationMs: 223000,
      quality: 'flac',
      badge: 'FLAC',
      path: '音乐/华语无损/周杰伦 - 稻香.flac',
      img: '/assets/desktop/cover-5.jpg',
      missing: true,
      lyrics: [
        { startMs: 0, text: '对这个世界如果你有太多的抱怨', translation: 'If you have too many complaints about this world' },
      ],
    },
  ];

  localSeeds.forEach((loc) => {
    const key: TrackKey = { kind: 'local', fileId: loc.fileId };
    const id = trackKeyToId(key);
    tracks.push({
      key,
      id,
      title: loc.title,
      artists: [loc.artist],
      artistText: loc.artist,
      album: loc.album,
      durationMs: loc.durationMs,
      artwork: { kind: 'asset', url: loc.img },
      qualities: [loc.quality],
      qualityBadge: loc.badge,
      providerName: '本地资料库',
      localFileMissing: Boolean(loc.missing),
      localDisplayPath: loc.path,
      localRootId: 'root_default',
      downloaded: true,
      cached: false,
      seekableHint: true,
    });
    lyricsByTrackId.set(id, loc.lyrics || []);
  });

  const editorialCoverOverrides: Record<string, string> = {
    pl_fav: '/assets/desktop/cover-4.jpg',
    pl_hires: '/assets/desktop/cover-5.jpg',
    pl_retro: '/assets/desktop/cover-2.jpg',
    pl_night: '/assets/desktop/cover-3.jpg',
  };

  const playlists: PlaylistSummary[] = raw.playlists.map((pl) => {
    const mappedTrackIds = (pl.tracks || [])
      .map((oldId) => rawIdToTrackId.get(oldId))
      .filter((x): x is string => Boolean(x));
    const isFav = pl.id === 'pl_fav';
    const categoryTags: string[] = [];
    if (/周杰伦|林俊杰|田馥甄|薛之谦|华语|公路/.test(pl.name)) categoryTags.push('华语');
    if (/Hi-Res|母带|24bit/.test(pl.name + pl.sub)) categoryTags.push('母带');
    if (/国风|民乐/.test(pl.name)) categoryTags.push('国风');
    if (/经典|回忆|凌晨/.test(pl.name)) categoryTags.push('经典');

    return {
      id: pl.id,
      name: isFav ? '喜爱的歌曲' : pl.name,
      subtitle: isFav ? `${favoriteTrackIds.length} 首歌曲` : pl.sub,
      description: isFav
        ? '你点亮红心收藏的本地与跨曲库曲目都会自动汇集于此，按平台标识归并。'
        : '精选收录高解析度母带与无损单曲，按情绪与编曲节奏顺滑编排，适合专注聆听。',
      curator: isFav ? 'NoraMusic 个人资料库' : 'NoraMusic 曲库精选',
      artwork: {
        kind: 'asset',
        url: editorialCoverOverrides[pl.id] || normalizeAssetUrl(pl.img),
      },
      trackIds: isFav ? [...favoriteTrackIds] : mappedTrackIds,
      trackCount: isFav ? favoriteTrackIds.length : mappedTrackIds.length,
      systemFavorites: isFav,
      custom: Boolean(pl.custom),
      categoryTags,
      providerId: isFav || pl.custom ? undefined : 'p_cat_ncm',
    };
  });

  const ranks = raw.ranks.map((rk) => {
    const matchedPl = playlists.find((p) => p.id === rk.plId);
    return {
      id: rk.id,
      name: rk.name,
      playlistId: rk.plId || 'pl_fav',
      artworkUrl: matchedPl?.artwork.url || normalizeAssetUrl(rk.img),
      trackIds: (rk.tracks || [])
        .map((oldId) => rawIdToTrackId.get(oldId))
        .filter((x): x is string => Boolean(x)),
    };
  });

  const editorials: EditorialCardDTO[] = [
    {
      id: 'ed_hires',
      kicker: '无损母带精选',
      title: '每日母带推荐',
      caption: '192kHz / 24-bit · NoraMusic 编辑部',
      artwork: { kind: 'asset', url: '/assets/desktop/cover-1.jpg' },
      playlistId: 'pl_hires',
    },
    {
      id: 'ed_night',
      kicker: '专属电台',
      title: '私人漫游',
      caption: '安静民谣与华语经典，无缝衔接一整晚',
      artwork: { kind: 'asset', url: '/assets/desktop/cover-3.jpg' },
      playlistId: 'pl_night',
      shuffle: true,
    },
    {
      id: 'ed_jay',
      kicker: '重温经典专辑',
      title: '青春华语精选集',
      caption: '周杰伦、林俊杰、田馥甄黄金年代旋律',
      artwork: { kind: 'asset', url: '/assets/desktop/cover-2.jpg' },
      playlistId: 'pl_jay',
      openDetail: true,
    },
  ];

  const repos: PluginRepoDTO[] = [
    {
      id: 'official',
      name: 'NoraMusic 官方仓库',
      url: 'https://github.com/mynora/noramusic-plugins',
      official: true,
      lastSync: '刚刚',
      enabled: true,
      pluginCount: 6,
      lastError: null,
    },
    {
      id: 'community',
      name: '社区精选扩展源',
      url: 'https://github.com/nora-community/extra-sources',
      official: false,
      lastSync: '12 分钟前',
      enabled: true,
      pluginCount: 2,
      lastError: null,
    },
    {
      id: 'hires_lab',
      name: 'Hi-Res 音频实验室源',
      url: 'https://github.com/hires-audio-lab/nora-plugins',
      official: false,
      lastSync: '1 小时前',
      enabled: true,
      pluginCount: 1,
      lastError: null,
    },
  ];

  const plugins: PluginDTO[] = [
    {
      id: 'p_cat_ncm',
      name: '网易云曲库',
      short: '网易云',
      customUi: { kind: 'html', html: '<!doctype html><html><head></head><body><h1>网易云自定义主页</h1></body></html>' },
      publisherId: 'org.noramusic.official',
      publisherName: 'Nora Team',
      repoId: 'official',
      official: true,
      kind: 'catalog',
      version: '2.0.0',
      previousVersion: '1.9.2',
      candidateVersion: '2.1.0',
      hasUpdate: true,
      installed: true,
      desiredEnabled: true,
      state: 'ready',
      installSource: 'store',
      artifactSha256: 'a19f4c82e7b10c54d2a3f881e1c09b32',
      apiVersion: 1,
      minAppVersion: '0.1.0',
      discoverSections: ['recommend', 'ranks', 'playlists'],
      platforms: ['wy'],
      tags: ['发现', '榜单', '歌单'],
      description: '提供网易云音乐推荐歌单、热歌榜单、精选专栏与曲库检索能力。',
      permissions: [
        {
          key: 'catalog-http',
          name: 'net.https',
          required: true,
          origins: ['https://music.163.com', 'https://interface.music.163.com'],
          reason: '搜索曲目、拉取发现栏目和歌单详情',
          granted: true,
        },
        {
          key: 'candidate-cdn',
          name: 'net.https',
          required: false,
          origins: ['https://p1.music.126.net'],
          reason: 'v2.1.0 新增：读取扩展榜单封面索引',
          granted: false,
          isNewInCandidate: true,
        },
      ],
      rollbackAvailable: true,
      supportedInV1: true,
    },
    {
      id: 'p_cat_qq',
      name: 'QQ音乐曲库',
      short: 'QQ音乐',
      customUi: { kind: 'html', html: '<!doctype html><html><head></head><body><h1>QQ音乐自定义主页</h1></body></html>' },
      publisherId: 'org.noramusic.official',
      publisherName: 'Nora Team',
      repoId: 'official',
      official: true,
      kind: 'catalog',
      version: '1.6.0',
      previousVersion: '1.5.4',
      hasUpdate: false,
      installed: true,
      desiredEnabled: true,
      state: 'ready',
      installSource: 'store',
      artifactSha256: 'c77b2109fa44d82e1098a3b2e7441f09',
      apiVersion: 1,
      minAppVersion: '0.1.0',
      discoverSections: ['ranks', 'playlists'],
      platforms: ['tx'],
      tags: ['榜单', '歌单', '搜索'],
      description: '聚合 QQ 音乐巅峰榜、分类歌单与高精准歌手专辑元数据检索。',
      permissions: [
        {
          key: 'catalog-http',
          name: 'net.https',
          required: true,
          origins: ['https://u.y.qq.com', 'https://c.y.qq.com'],
          reason: '搜索曲目与读取歌单详情',
          granted: true,
        },
      ],
      rollbackAvailable: true,
      supportedInV1: true,
    },
    {
      id: 'p_cat_bili',
      name: 'B站音乐曲库',
      short: 'B站',
      customUi: { kind: 'html', html: '<!doctype html><html><head></head><body><h1>B站自定义主页</h1></body></html>' },
      publisherId: 'org.noramusic.official',
      publisherName: 'Nora Team',
      repoId: 'official',
      official: true,
      kind: 'catalog',
      version: '1.4.0',
      hasUpdate: false,
      installed: true,
      desiredEnabled: true,
      state: 'ready',
      installSource: 'store',
      artifactSha256: '92ea77b10c54d2a3f881e1c09b321104',
      apiVersion: 1,
      minAppVersion: '0.1.0',
      discoverSections: ['recommend'],
      platforms: ['bili'],
      tags: ['翻唱', 'Live'],
      description: '收录 Bilibili 音乐区热门翻唱、电台混音与现场演出元数据。',
      permissions: [
        {
          key: 'catalog-http',
          name: 'net.https',
          required: true,
          origins: ['https://api.bilibili.com'],
          reason: '读取音乐区推荐与搜索结果',
          granted: true,
        },
      ],
      rollbackAvailable: false,
      supportedInV1: true,
    },
    {
      id: 'p_cat_ytm',
      name: 'YouTube Music 曲库',
      short: 'YT Music',
      publisherId: 'org.nora-community',
      publisherName: 'Community',
      repoId: 'community',
      official: false,
      kind: 'catalog',
      version: '0.9.2',
      hasUpdate: false,
      installed: false,
      desiredEnabled: false,
      state: 'notInstalled',
      installSource: 'store',
      artifactSha256: '51cc88a12d9e4422a0019b77c210e4a5',
      apiVersion: 1,
      minAppVersion: '0.1.0',
      discoverSections: ['recommend', 'playlists'],
      platforms: ['ytm'],
      tags: ['海外', '推荐'],
      description: '接入 YouTube Music 海外曲库、精选电台与全球新歌榜单。安装后需确认网络授权再启用。',
      permissions: [
        {
          key: 'catalog-http',
          name: 'net.https',
          required: true,
          origins: ['https://music.youtube.com'],
          reason: '搜索海外曲库与读取推荐歌单',
          granted: false,
        },
      ],
      rollbackAvailable: false,
      supportedInV1: true,
    },
    {
      id: 'p_lrc',
      name: 'AMLL 逐字歌词',
      short: 'AMLL',
      publisherId: 'org.amll',
      publisherName: 'AMLL Maintainers',
      repoId: 'official',
      official: true,
      kind: 'lyrics',
      version: '1.3.0',
      previousVersion: '1.2.0',
      candidateVersion: '1.4.0',
      hasUpdate: true,
      installed: true,
      desiredEnabled: false,
      state: 'installedDisabled',
      installSource: 'store',
      artifactSha256: '48f012bc91a2e33011c88d77a90012ef',
      apiVersion: 1,
      minAppVersion: '0.2.0',
      tags: ['YRC', '双语', '后续扩展'],
      description: '提供毫秒级逐字卡拉 OK 时间轴与双语翻译扩展（歌词插件扩展规划于第二轮开放）。',
      permissions: [
        {
          key: 'lyrics-http',
          name: 'net.https',
          required: true,
          origins: ['https://amll.mirror.example'],
          reason: '只读拉取时间轴歌词',
          granted: true,
        },
      ],
      rollbackAvailable: true,
      supportedInV1: false,
    },
    {
      id: 'p_pl_import',
      name: '外部歌单导入',
      short: '歌单导入',
      publisherId: 'org.noramusic.official',
      publisherName: 'Nora Team',
      repoId: 'official',
      official: true,
      kind: 'tool',
      version: '1.2.0',
      hasUpdate: false,
      installed: true,
      desiredEnabled: false,
      state: 'installedDisabled',
      installSource: 'store',
      artifactSha256: '71bd0093fe812c401299aabb3401c209',
      apiVersion: 1,
      minAppVersion: '0.2.0',
      tags: ['歌单导入', '后续扩展'],
      description: '通过分享链接解析外部歌单（工具类插件规划于第二轮开放）。',
      permissions: [
        {
          key: 'tool-http',
          name: 'net.https',
          required: true,
          origins: ['https://music.163.com', 'https://y.qq.com'],
          reason: '读取公开分享歌单链接',
          granted: false,
        },
      ],
      rollbackAvailable: false,
      supportedInV1: false,
    },
    {
      id: 'p_navi',
      name: 'Navidrome 同步',
      short: 'Navidrome',
      publisherId: 'org.subsonic-labs',
      publisherName: 'Subsonic Labs',
      repoId: 'community',
      official: false,
      kind: 'sync',
      version: '1.1.0',
      hasUpdate: false,
      installed: false,
      desiredEnabled: false,
      state: 'notInstalled',
      installSource: 'store',
      artifactSha256: '33ee90aa102b88c99123fe018872ab10',
      apiVersion: 1,
      minAppVersion: '0.3.0',
      tags: ['Subsonic', '自建', '后续扩展'],
      description: '连接自建 Navidrome / Subsonic 媒体服务器（同步类插件规划于后续版本）。',
      permissions: [
        {
          key: 'sync-http',
          name: 'net.https',
          required: true,
          origins: ['https://demo.navidrome.org'],
          reason: '读取个人 Subsonic 曲库',
          granted: false,
        },
      ],
      rollbackAvailable: false,
      supportedInV1: false,
    },
    {
      id: 'p_lrc_ttml',
      name: 'TTML 高阶歌词引擎',
      short: 'TTML 歌词',
      publisherId: 'org.hires-lab',
      publisherName: 'Hi-Res Lab',
      repoId: 'hires_lab',
      official: false,
      kind: 'lyrics',
      version: '1.0.0',
      hasUpdate: false,
      installed: false,
      desiredEnabled: false,
      state: 'notInstalled',
      installSource: 'store',
      artifactSha256: '19ab22cc8491df003219eeaa7762bc01',
      apiVersion: 1,
      minAppVersion: '0.2.0',
      tags: ['TTML', '对唱', '后续扩展'],
      description: '解析 Apple Music 同源 TTML 对唱分轨与背景和声歌词特效。',
      permissions: [
        {
          key: 'lyrics-http',
          name: 'net.https',
          required: true,
          origins: ['https://ttml.hires-lab.example'],
          reason: '只读拉取 TTML 歌词文件',
          granted: false,
        },
      ],
      rollbackAvailable: false,
      supportedInV1: false,
    },
  ];

  // Preview sources for LX musicUrl and the planned Ceru v2 protocol.
  const sources: MusicSourceDTO[] = [
    {
      id: 's_lx_main',
      name: 'LX 聚合主源 (v2.0.0)',
      short: 'LX 主源',
      protocol: 'lx',
      supportedInV1: true,
      version: '2.2.1',
      author: 'LX Community',
      description: '兼容 LX 2.0.0 musicUrl 协议的多平台解析脚本，支持网易云、QQ 与 B站曲库点播。',
      originType: 'builtin',
      sourceUrl: 'https://raw.githubusercontent.com/mynora/sources/main/lx-main.js',
      scriptDigest: 'sha256:8f42e1c09b32a7d1',
      active: true,
      handshakeStatus: 'ready',
      pendingOrigins: [],
      approvedOrigins: ['https://api.lx-source.example', 'https://cdn.lx-audio.example'],
      platforms: ['wy', 'tx', 'bili'],
      qualities: ['flac24bit', 'flac', '320k', '128k'],
      lastTest: {
        status: 'sample_ok',
        latencyMs: 38,
        message: '样本解址成功（wy / flac24bit · Range 可用）',
        testedAt: '刚刚',
      },
    },
    {
      id: 's_lx_bak',
      name: 'LX 公益备用源',
      short: 'LX 备用源',
      protocol: 'lx',
      supportedInV1: true,
      version: '1.8.0',
      author: 'OpenMirror',
      description: '社区公益维护节点，仅覆盖网易云与 320k/FLAC，可用于测试平台不覆盖或切换音源。',
      originType: 'url',
      sourceUrl: 'https://raw.githubusercontent.com/mynora/sources/main/lx-public.js',
      scriptDigest: 'sha256:2a91cd77b10c54d2',
      active: false,
      handshakeStatus: 'needsPermission',
      pendingOrigins: ['https://mirror.open-lx.example'],
      approvedOrigins: [],
      platforms: ['wy'],
      qualities: ['flac', '320k', '128k'],
      lastTest: {
        status: 'handshake_ok',
        latencyMs: 84,
        message: '握手可用，等待确认网络访问域',
        testedAt: '10 分钟前',
      },
    },
    {
      id: 's_ceru_hd',
      name: '澜音母带音源 v2 (兼容规划)',
      short: '澜音 v2',
      protocol: 'ceru',
      supportedInV1: false,
      version: '2.0.4',
      author: 'Nora Audio Team',
      description: '澜音协议直装适配器列入第二轮兼容规划；首版请使用 LX 2.0.0 协议音源。',
      originType: 'url',
      sourceUrl: 'https://raw.githubusercontent.com/mynora/sources/main/ceru-master-v2.js',
      scriptDigest: 'sha256:c300f1aa821d990e',
      active: false,
      handshakeStatus: 'untested',
      pendingOrigins: [],
      approvedOrigins: [],
      platforms: ['wy', 'tx'],
      qualities: ['flac24bit', 'flac'],
    },
  ];

  const localRoots: LibraryRootDTO[] = [
    {
      rootId: 'root_default',
      displayName: '音乐/华语无损',
      trackCount: localSeeds.length,
      addedAt: '今天 14:20',
    },
  ];

  return {
    tracks,
    rawIdToTrackId,
    lyricsByTrackId,
    favoriteTrackIds,
    playlists,
    ranks,
    editorials,
    plugins,
    repos,
    sources,
    localRoots,
  };
}
