import type {
  AudioOutputSnapshot,
  CatalogScope,
  DesktopSettings,
  DiscoverSnapshot,
  DlnaSnapshot,
  LibrarySnapshot,
  LyricLine,
  LyricTimeline,
  PlayMode,
  PlayerSnapshot,
  PlaylistDetail,
  PlaylistPatch,
  PlaylistSummary,
  PluginsSnapshot,
  Quality,
  QueueSnapshot,
  SourcesSnapshot,
  StorageSnapshot,
  ThemeMode,
  TrackKey,
  TrackSummary,
  WindowStateSnapshot,
} from '../../shared';
import { PRO_EQ_PRESETS, validEqValues } from '../../shared/audioSettings';
import type { AiPlaylistCard, AiTrackCard } from '../../shared/remoteSettings';
import { BACKGROUND_PRESETS } from '../../shared/settings';
import { QUALITY_ORDER } from '../../shared/storageSettings';
import type { RoomAction, TogetherState } from '../../shared/together';

export interface OpenAiToolDef {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface AiToolExecutionResult {
  summary: string;
  modelData: Record<string, unknown>;
  tracks?: AiTrackCard[];
  playlists?: AiPlaylistCard[];
  lyricsText?: string;
  speech?: { action: 'speak' | 'stop'; text?: string };
}

export interface AiMusicToolDeps {
  playback: {
    snapshot(): PlayerSnapshot;
    queue(): QueueSnapshot;
    mediaReference?(): string | undefined;
    playTrack(key: TrackKey, keepQueue: boolean): Promise<PlayerSnapshot>;
    playList(keys: TrackKey[], start: number, shuffle: boolean): Promise<PlayerSnapshot>;
    playPlaylist(load: (signal: AbortSignal) => Promise<PlaylistDetail>, shuffle: boolean): Promise<PlayerSnapshot>;
    next(): Promise<PlayerSnapshot>;
    previous(): Promise<PlayerSnapshot>;
    requestPause(): Promise<PlayerSnapshot>;
    resume(): Promise<PlayerSnapshot>;
    toggle(): Promise<PlayerSnapshot>;
    requestSeek(playId: string, positionMs: number): Promise<PlayerSnapshot>;
    setVolume(volume: number): PlayerSnapshot;
    toggleMute(): PlayerSnapshot;
    setMode(mode: PlayMode): PlayerSnapshot;
    enqueue(key: TrackKey, commandId?: string): QueueSnapshot;
    enqueueBatch(keys: TrackKey[], commandId?: string): QueueSnapshot;
    changeQueue?(queueId: string, revision: number, keep: boolean): QueueSnapshot;
    clear?(): QueueSnapshot;
    refill?(tracks: TrackSummary[]): QueueSnapshot;
  };
  library: {
    snapshot(): LibrarySnapshot;
    track(key: TrackKey): TrackSummary | undefined;
    trackById(id: string): TrackSummary | undefined;
    playlist(id: string): PlaylistDetail | undefined;
    favorite(key: TrackKey, favorite: boolean): Promise<LibrarySnapshot>;
    createPlaylist(name: string, keys?: readonly TrackKey[]): Promise<PlaylistSummary>;
    addTracksToPlaylist(id: string, keys: TrackKey[]): Promise<{ playlist: PlaylistSummary; changed: number; skipped: number }>;
    removeTracksFromPlaylist?(id: string, keys: TrackKey[]): Promise<{ playlist: PlaylistSummary; changed: number; skipped: number }>;
    updatePlaylist?(id: string, patch: PlaylistPatch): Promise<PlaylistSummary>;
    lyrics(key: TrackKey | undefined, playId: string | null, offsetMs: number): LyricTimeline;
  };
  catalog: {
    searchTransient(query: string, scope: CatalogScope, maxItems?: number, signal?: AbortSignal): Promise<TrackSummary[]>;
    discover(section: 'recommend' | 'ranks' | 'playlists', scope: CatalogScope, categoryId?: string): Promise<DiscoverSnapshot>;
    playlist(scope: CatalogScope, playlistId: string, signal?: AbortSignal): Promise<PlaylistDetail>;
    resolveExternalPlaylist?(rawInput: string, pluginId?: string): Promise<PlaylistDetail>;
    getLyrics(track: TrackSummary, signal: AbortSignal): Promise<LyricLine[]>;
  };
  plugins: {
    list(): PluginsSnapshot;
  };
  settings: {
    snapshot(): DesktopSettings;
    patch(patch: Partial<DesktopSettings>): Promise<DesktopSettings>;
  };
  onSettingsChanged(): void;
  storage?: {
    snapshot(): StorageSnapshot;
    refresh(): Promise<StorageSnapshot>;
    start(tracks: TrackSummary[], quality: Quality): Promise<{ added: number; skipped: number; warning?: { message: string } }>;
  };
  windows?: {
    snapshot(role?: 'main' | 'mini' | 'lyric'): WindowStateSnapshot;
    toggleDesktopLyric(open?: boolean): WindowStateSnapshot;
    setDesktopLyricLocked(locked: boolean): WindowStateSnapshot;
    toggleMiniMode(open?: boolean): WindowStateSnapshot;
    showMain(): WindowStateSnapshot;
    toggleFullscreen(): unknown;
  };
  lyrics?: {
    setOffset(offsetMs: number): LyricTimeline;
    updateOffset?(offsetMs: number): Promise<LyricTimeline>;
  };
  audio?: {
    snapshot(): AudioOutputSnapshot;
    setOutput(deviceId: string): Promise<AudioOutputSnapshot>;
    toggle(): Promise<{ active: 'A' | 'B'; device: string }>;
  };
  dlna?: {
    snapshot(): DlnaSnapshot;
    scan(): Promise<DlnaSnapshot>;
    connect(id: string | null, playback: () => [PlayerSnapshot, string | undefined]): Promise<DlnaSnapshot>;
  };
  sources?: {
    list(): SourcesSnapshot;
    testAllSources(): Promise<SourcesSnapshot>;
  };
  together?: {
    snapshot(): TogetherState;
    dispatch(action: RoomAction): Promise<TogetherState>;
    align(): Promise<TogetherState>;
  };
}

const PLATFORM_ALIASES: Record<string, string> = {
  wy: 'wy', netease: 'wy', 网易: 'wy', 网易云: 'wy', 网易云音乐: 'wy',
  tx: 'tx', qq: 'tx', 腾讯: 'tx', qq音乐: 'tx', 'qq 音乐': 'tx',
  kg: 'kg', kugou: 'kg', 酷狗: 'kg', 酷狗音乐: 'kg',
  kw: 'kw', kuwo: 'kw', 酷我: 'kw', 酷我音乐: 'kw',
  mg: 'mg', migu: 'mg', 咪咕: 'mg', 咪咕音乐: 'mg',
  qs: 'qs', qishui: 'qs', 汽水: 'qs', 汽水音乐: 'qs',
  local: 'local', 本地: 'local', 本地音乐: 'local',
  all: 'all', 全部: 'all',
};

export const AI_TOOL_LABELS: Record<string, string> = {
  get_playback_state: '读取播放状态',
  search_tracks: '搜索歌曲',
  play_song: '播放歌曲',
  play_artist: '播放歌手歌曲',
  enqueue_track: '加入下一首播放',
  manage_queue: '管理待播队列',
  control_playback: '控制播放',
  seek_playback: '调整播放进度',
  set_volume: '调整音量',
  set_playback_mode: '切换播放模式',
  set_sleep_timer: '定时暂停',
  list_library: '查看音乐库',
  play_library: '播放音乐库',
  favorite_song: '收藏歌曲',
  manage_playlist: '管理歌单',
  edit_playlist_details: '编辑歌单信息',
  import_playlist: '导入外部歌单',
  discover_music: '探索榜单与歌单',
  play_playlist: '播放歌单',
  find_similar_tracks: '查找相似歌曲',
  find_song_by_lyrics: '歌词反查歌曲',
  get_current_lyrics: '读取当前歌词',
  set_audio_effects: '调整音效与 EQ',
  download_music: '离线下载管理',
  control_desktop_lyric: '桌面歌词控制',
  control_window_and_theme: '窗口与外观设置',
  control_audio_output: '音质、设备与投屏',
  inspect_track_and_sources: '曲目规格与音源诊断',
  together_room: '一起听房间协同',
  read_aloud: '语音朗读控制',
};

export const AI_TOOL_DEFINITIONS: OpenAiToolDef[] = [
  {
    type: 'function',
    function: {
      name: 'get_playback_state',
      description: '读取当前播放歌曲、播放状态、进度、音量、播放模式、待播队列摘要、当前音效 EQ 设置和已启用曲库插件。',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_tracks',
      description: '搜索歌曲并返回真实候选列表（含 track_ref），不会自动播放。支持从本地和已启用曲库插件搜索。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '歌名、歌手或关键词' },
          platform: { type: 'string', description: '可选平台：all（默认）、local、wy/网易云、tx/QQ、kg/酷狗、kw/酷我、mg/咪咕、qs/汽水' },
          limit: { type: 'integer', minimum: 1, maximum: 10, description: '返回条数，默认 6' },
        },
        required: ['query'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'play_song',
      description: '立即播放指定歌曲。可传 track_ref（来自前面工具返回的引用），或按 query（歌名）与可选 artist 自动匹配后播放。',
      parameters: {
        type: 'object',
        properties: {
          track_ref: { type: 'string', description: '会话内已返回的曲目引用，如 t1' },
          query: { type: 'string', description: '歌名或关键词' },
          artist: { type: 'string', description: '可选歌手名，提高匹配准确度' },
          platform: { type: 'string', description: '可选平台：all、local、wy、tx、kg、kw、mg、qs' },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'play_artist',
      description: '播放指定歌手的歌曲，优先从收藏/歌单/最近播放/本地曲库匹配，不足时再从曲库插件补充。',
      parameters: {
        type: 'object',
        properties: {
          artist: { type: 'string', description: '歌手名称' },
          platform: { type: 'string', description: '可选平台：all、local、wy、tx、kg、kw、mg、qs' },
          limit: { type: 'integer', minimum: 1, maximum: 20, description: '连播曲目数量，默认 10' },
        },
        required: ['artist'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'enqueue_track',
      description: '将指定歌曲加入播放队列（下一首播放）。可传 track_ref 或 query+artist。',
      parameters: {
        type: 'object',
        properties: {
          track_ref: { type: 'string', description: '曲目引用，如 t1' },
          query: { type: 'string', description: '歌名或关键词' },
          artist: { type: 'string', description: '可选歌手名' },
          platform: { type: 'string', description: '可选平台' },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'manage_queue',
      description: '管理待播队列：查看队列（list）、将指定位置歌曲置顶为下一首（move_to_top）、移除队列中指定歌曲（remove）、清空待播列表（clear）、或补充本地推荐歌曲（refill）。',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['list', 'move_to_top', 'remove', 'clear', 'refill'] },
          position: { type: 'integer', minimum: 1, maximum: 500, description: '待播队列中第几首（从 1 开始，用于 move_to_top/remove）' },
          queue_item_id: { type: 'string', description: '可选 queueItemId，优先于 position' },
        },
        required: ['action'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'control_playback',
      description: '控制播放器播放状态：暂停、继续、切换播放/暂停、下一首、上一首。',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['pause', 'resume', 'toggle', 'next', 'previous'] },
        },
        required: ['action'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'seek_playback',
      description: '跳转当前歌曲播放进度。relative=true 时相对当前进度快进（正数）或后退（负数）指定秒数；否则跳转到绝对秒数。',
      parameters: {
        type: 'object',
        properties: {
          seconds: { type: 'number', description: '目标秒数或相对偏移秒数' },
          relative: { type: 'boolean', description: '是否相对当前进度偏移，默认 false' },
        },
        required: ['seconds'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'set_volume',
      description: '设置播放音量（0 到 100 整数百分比）或切换静音状态。',
      parameters: {
        type: 'object',
        properties: {
          volume: { type: 'integer', minimum: 0, maximum: 100, description: '音量百分比 0-100' },
          muted: { type: 'boolean', description: '是否静音' },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'set_playback_mode',
      description: '切换播放模式：sequential（列表顺序/循环）、shuffle（随机播放）、repeatOne（单曲循环）。',
      parameters: {
        type: 'object',
        properties: {
          mode: { type: 'string', enum: ['sequential', 'shuffle', 'repeatOne'] },
        },
        required: ['mode'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'set_sleep_timer',
      description: '设置定时暂停播放（minutes 分钟后自动暂停），或传 clear=true 取消定时器。',
      parameters: {
        type: 'object',
        properties: {
          minutes: { type: 'integer', minimum: 1, maximum: 1440, description: '多少分钟后自动暂停' },
          clear: { type: 'boolean', description: '是否取消当前定时器' },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_library',
      description: '读取用户音乐库中的真实列表：favorites（喜爱的歌曲）、local（本地资料库）、recent（最近播放）、frequent（最近常听/最常播放与听歌偏好统计）、offline（已下载或已缓存离线歌曲）、playlists（本地歌单）。',
      parameters: {
        type: 'object',
        properties: {
          section: { type: 'string', enum: ['favorites', 'local', 'recent', 'frequent', 'offline', 'playlists'] },
          limit: { type: 'integer', minimum: 1, maximum: 30, description: '返回条数，默认 12' },
        },
        required: ['section'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'play_library',
      description: '直接播放用户音乐库分区：favorites（喜爱的歌曲）、local（本地资料库）、recent（最近播放）、frequent（最近常听）、offline（离线已下载/已缓存歌曲），可选随机播放。',
      parameters: {
        type: 'object',
        properties: {
          section: { type: 'string', enum: ['favorites', 'local', 'recent', 'frequent', 'offline'] },
          shuffle: { type: 'boolean', description: '是否随机播放，默认 false' },
        },
        required: ['section'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'favorite_song',
      description: '将歌曲添加到「喜爱的歌曲」或取消喜爱。不传参数时操作当前正在播放的歌曲。',
      parameters: {
        type: 'object',
        properties: {
          favorite: { type: 'boolean', description: 'true=喜爱（默认），false=取消喜爱' },
          track_ref: { type: 'string', description: '可选曲目引用，如 t1' },
          query: { type: 'string', description: '可选歌名' },
          artist: { type: 'string', description: '可选歌手名' },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'manage_playlist',
      description: '创建新歌单，或将当前播放歌曲/指定 track_ref 加入已有自建歌单。',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['create', 'add'] },
          name: { type: 'string', description: '歌单名称（创建时为新歌单名，添加时按名称匹配歌单）' },
          playlist_id: { type: 'string', description: '已有歌单 ID（可选，优先于 name）' },
          track_refs: { type: 'array', items: { type: 'string' }, description: '要加入的曲目引用列表，如 ["t1", "t2"]' },
          include_current: { type: 'boolean', description: '是否包含当前正在播放的歌曲' },
        },
        required: ['action'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'edit_playlist_details',
      description: '编辑自建歌单：重命名歌单、修改歌单简介，或从自建歌单中移除指定曲目（支持 track_refs 或 remove_current）。',
      parameters: {
        type: 'object',
        properties: {
          playlist_id: { type: 'string', description: '自建歌单 ID（可选）' },
          playlist_name: { type: 'string', description: '按当前歌单名称定位（可选）' },
          new_name: { type: 'string', description: '重命名后的新歌单名称' },
          description: { type: 'string', description: '新的歌单简介' },
          remove_track_refs: { type: 'array', items: { type: 'string' }, description: '要从歌单移除的曲目引用列表' },
          remove_current: { type: 'boolean', description: '是否将当前播放歌曲从该歌单移除' },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'import_playlist',
      description: '解析并导入外部平台公开歌单链接或歌单 ID（支持网易云/QQ/酷狗/酷我/咪咕/汽水）到本地自建歌单，可选导入后立即播放。',
      parameters: {
        type: 'object',
        properties: {
          input: { type: 'string', description: '公开歌单分享链接或歌单 ID' },
          platform: { type: 'string', description: '可选平台别名（如 wy、tx、kg、kw、mg、qs），分享链接通常可自动识别' },
          custom_name: { type: 'string', description: '可选自定义保存后的本地歌单名' },
          auto_play: { type: 'boolean', description: '导入完成后是否立即播放该歌单' },
        },
        required: ['input'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'discover_music',
      description: '探索已启用曲库插件的榜单（ranks）或推荐/分类歌单（playlists），返回真实歌单卡片与 playlist_ref。',
      parameters: {
        type: 'object',
        properties: {
          section: { type: 'string', enum: ['ranks', 'playlists'] },
          platform: { type: 'string', description: '可选平台，如 wy、tx、kg、kw、mg、qs、all' },
          query: { type: 'string', description: '可选筛选关键词（例如飙升榜、摇滚、轻音乐）' },
        },
        required: ['section'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'play_playlist',
      description: '播放指定本地歌单或曲库歌单/榜单。可传 playlist_ref、playlist_id 或按 query 匹配歌单名称。',
      parameters: {
        type: 'object',
        properties: {
          playlist_ref: { type: 'string', description: '会话中返回的歌单引用，如 p1' },
          playlist_id: { type: 'string', description: '歌单 ID' },
          query: { type: 'string', description: '歌单或榜单名称关键词' },
          platform: { type: 'string', description: '可选平台' },
          shuffle: { type: 'boolean', description: '是否随机播放，默认 false' },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'find_similar_tracks',
      description: '以当前播放歌曲或指定 track_ref 为基准，通过同歌手、同专辑、本地歌单共现与曲库搜索寻找相似歌曲，可选直接入队或播放。',
      parameters: {
        type: 'object',
        properties: {
          track_ref: { type: 'string', description: '可选基准曲目引用，缺省时使用当前正在播放歌曲' },
          limit: { type: 'integer', minimum: 1, maximum: 10, description: '返回推荐条数，默认 6' },
          enqueue_all: { type: 'boolean', description: '是否把找到的相似歌曲全部加入待播队列' },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'find_song_by_lyrics',
      description: '根据用户记得的歌词片段反查真实歌曲，并校验真实歌词行匹配度，不虚构歌词。',
      parameters: {
        type: 'object',
        properties: {
          lyrics_snippet: { type: 'string', description: '歌词片段文本' },
          platform: { type: 'string', description: '可选平台' },
        },
        required: ['lyrics_snippet'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_current_lyrics',
      description: '读取当前正在播放歌曲的真实歌词文本，供展示或赏析解读，不可虚构歌词。',
      parameters: {
        type: 'object',
        properties: {
          max_chars: { type: 'integer', minimum: 200, maximum: 6000, description: '返回歌词最大字符数，默认 3500' },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'set_audio_effects',
      description: '实时调整桌面端 10 段专业均衡器（31Hz~16kHz，每段 -12 到 +12 dB）与低音增强/3D环绕/响度补偿音效。',
      parameters: {
        type: 'object',
        properties: {
          pro_eq_on: { type: 'boolean', description: '开启或关闭 10 段 EQ' },
          eq_preset: {
            type: 'string',
            description: '预设名（如 "Flat (原声)", "人声增强", "低音澎湃", "流行现场", "古典交响", "爵士蓝调" 或自定义名称）',
          },
          eq_bands: {
            type: 'array',
            items: { type: 'number', minimum: -12, maximum: 12 },
            minItems: 10,
            maxItems: 10,
            description: '10 段 EQ 增益值（单位 dB，对应 31/62/125/250/500/1k/2k/4k/8k/16k Hz）',
          },
          bass_on: { type: 'boolean', description: '低音增强开关' },
          bass_level: { type: 'string', enum: ['轻度', '中度', '重度'] },
          surround_on: { type: 'boolean', description: '环绕声开关' },
          surround_room: { type: 'string', enum: ['关闭', '小房间', '中厅堂', '大教堂'] },
          loudness_on: { type: 'boolean', description: '响度均衡开关' },
          loudness_level: { type: 'string', enum: ['轻度', '标准', '强力'] },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'download_music',
      description: '离线下载管理：下载当前歌曲或指定歌曲（download_track）、下载整个歌单（download_playlist），或查看下载队列与本地缓存空间（status）。',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['download_track', 'download_playlist', 'status'] },
          track_ref: { type: 'string', description: '要下载的曲目引用（缺省时下载当前播放歌曲）' },
          query: { type: 'string', description: '按歌名或歌单名匹配' },
          artist: { type: 'string', description: '可选歌手名' },
          playlist_ref: { type: 'string', description: '歌单引用，如 p1' },
          playlist_id: { type: 'string', description: '歌单 ID' },
          quality: { type: 'string', enum: ['128k', '320k', 'flac', 'flac24bit'], description: '可选下载音质，默认使用偏好音质' },
        },
        required: ['action'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'control_desktop_lyric',
      description: '控制桌面悬浮歌词窗口：开启/关闭桌面歌词（open）、锁定/解锁鼠标穿透（locked）、调整歌词时间偏移（offset_ms 绝对毫秒或 offset_delta_ms 相对增减毫秒，正数提前/负数延后）。',
      parameters: {
        type: 'object',
        properties: {
          open: { type: 'boolean', description: '打开或关闭桌面歌词窗口' },
          locked: { type: 'boolean', description: '锁定或解锁桌面歌词' },
          offset_ms: { type: 'integer', minimum: -120000, maximum: 120000, description: '设置歌词偏移绝对毫秒数' },
          offset_delta_ms: { type: 'integer', minimum: -60000, maximum: 60000, description: '相对当前偏移增减毫秒数（如 +500 或 -500）' },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'control_window_and_theme',
      description: '切换窗口形态（迷你播放器 mini / 主窗口 main / 全屏 fullscreen）、切换深浅色主题（light/dark/auto）、开关全局自定义背景或切换内置背景预设。',
      parameters: {
        type: 'object',
        properties: {
          window_mode: { type: 'string', enum: ['mini', 'main', 'fullscreen'] },
          theme_mode: { type: 'string', enum: ['light', 'dark', 'auto'] },
          bg_enabled: { type: 'boolean', description: '开启或关闭自定义背景' },
          bg_preset: { type: 'string', enum: ['静谧雪山', '晚霞山谷', '海岸公路', '现场舞台'], description: '切换内置背景预设并自动开启背景' },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'control_audio_output',
      description: '管理播放音质、淡入淡出（crossfade）、音频输出声卡设备（查看/切换/A-B 切换）与 DLNA 投屏音箱（扫描/连接/断开）。',
      parameters: {
        type: 'object',
        properties: {
          pref_quality: { type: 'string', enum: ['128k', '320k', 'flac', 'flac24bit'], description: '设置偏好在线播放音质' },
          crossfade: { type: 'boolean', description: '开启或关闭切歌淡入淡出' },
          list_outputs: { type: 'boolean', description: '查看可用音频输出设备与当前 DLNA 投屏设备' },
          output_device: { type: 'string', description: '按设备名关键词或 deviceId 切换音频输出设备' },
          toggle_ab: { type: 'boolean', description: '切换音频输出 A/B 对比设备' },
          scan_dlna: { type: 'boolean', description: '扫描局域网 DLNA 投屏设备' },
          dlna_device: { type: 'string', description: '按设备名关键词或 ID 投屏到 DLNA 音箱' },
          disconnect_dlna: { type: 'boolean', description: '断开当前 DLNA 投屏' },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'inspect_track_and_sources',
      description: '查看当前播放曲目（或指定 track_ref）的详细音频规格（格式/采样率/位深/码率/离线缓存状态），并检查已启用的曲库插件与音乐源状态；test_sources=true 时可执行真实音源连通性测速诊断。',
      parameters: {
        type: 'object',
        properties: {
          track_ref: { type: 'string', description: '可选曲目引用，缺省时检查当前播放歌曲' },
          test_sources: { type: 'boolean', description: '是否对已安装音乐源执行真实网络测速与握手诊断' },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'together_room',
      description: '“一起听”房间协同：查看房间成员与待播队列（status）、将当前或指定歌曲点播到房间队列（add_song）、与房主同步对齐播放进度（align）、或在房间聊天区发送消息（chat）。',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['status', 'add_song', 'align', 'chat'] },
          track_ref: { type: 'string', description: '点歌时的曲目引用' },
          query: { type: 'string', description: '点歌时的歌名关键词' },
          artist: { type: 'string', description: '点歌时的可选歌手名' },
          message: { type: 'string', description: '发送到一起听房间聊天区的消息内容' },
        },
        required: ['action'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_aloud',
      description: '语音朗读当前歌曲的真实歌词（source="lyrics"）或指定文本（source="text"），传 stop=true 停止当前语音朗读。',
      parameters: {
        type: 'object',
        properties: {
          source: { type: 'string', enum: ['lyrics', 'text'], description: '朗读来源，默认 lyrics' },
          text: { type: 'string', description: '当 source="text" 时要朗读的文本' },
          stop: { type: 'boolean', description: '传 true 停止朗读' },
        },
        additionalProperties: false,
      },
    },
  },
];

export class AiMusicTools {
  private readonly trackRefs = new Map<string, TrackSummary>();
  private readonly playlistRefs = new Map<string, { id: string; name: string; isLocal: boolean; scope: CatalogScope }>();
  private trackSeq = 0;
  private playlistSeq = 0;
  private sleepTimer?: ReturnType<typeof setTimeout>;
  private sleepEndsAt: number | null = null;

  constructor(private readonly deps: AiMusicToolDeps) {}

  clearSession(): void {
    this.trackRefs.clear();
    this.playlistRefs.clear();
    this.trackSeq = 0;
    this.playlistSeq = 0;
  }

  dispose(): void {
    if (this.sleepTimer) {
      clearTimeout(this.sleepTimer);
      this.sleepTimer = undefined;
      this.sleepEndsAt = null;
    }
  }

  getSleepTimerRemainingMinutes(): number | null {
    if (!this.sleepEndsAt) return null;
    const diff = this.sleepEndsAt - Date.now();
    if (diff <= 0) return null;
    return Math.ceil(diff / 60_000);
  }

  buildContextJson(): Record<string, unknown> {
    const player = this.deps.playback.snapshot();
    const queue = this.deps.playback.queue();
    const settings = this.deps.settings.snapshot();
    const lib = this.deps.library.snapshot();
    const readyCatalogs = this.deps.plugins.list().plugins
      .filter((p) => p.kind === 'catalog' && p.installed && p.desiredEnabled && p.state === 'ready')
      .map((p) => ({ id: p.id, name: p.name, platforms: p.platforms ?? [] }));
    const winSnap = this.deps.windows?.snapshot('main');
    const togetherSnap = this.deps.together?.snapshot();

    return {
      nowPlaying: player.track
        ? {
            title: player.track.title.slice(0, 200),
            artists: player.track.artists.slice(0, 6).map((a) => a.slice(0, 100)),
            album: player.track.album?.slice(0, 200),
            status: player.status,
            positionSec: Math.round(player.positionMs / 1000),
            durationSec: player.durationMs ? Math.round(player.durationMs / 1000) : null,
            mode: player.mode,
            volume: player.volume,
            muted: player.muted,
          }
        : null,
      upcomingCount: queue.upcoming.length,
      sleepTimerMinutes: this.getSleepTimerRemainingMinutes(),
      libraryCounts: {
        favorites: lib.favoriteTrackIds.length,
        localTracks: lib.local.tracks.length,
        playlists: lib.playlists.filter((p) => !p.systemFavorites).length,
        recentPlays: lib.recentHistory.length,
      },
      enabledCatalogs: readyCatalogs,
      desktopLyric: winSnap ? { open: winSnap.desktopLyricVisible, locked: winSnap.desktopLyricLocked, offsetMs: settings.lyricOffsetMs } : undefined,
      togetherRoom: togetherSnap?.roomId ? { roomId: togetherSnap.roomId, connection: togetherSnap.connection, name: togetherSnap.snapshot?.room.name } : null,
      appearance: { themeMode: settings.themeMode, bgEnabled: settings.bgEnabled, bgFileName: settings.bgFileName },
      audioEffects: {
        quality: settings.prefQuality,
        crossfade: settings.crossfade,
        proEqOn: settings.proEqOn,
        proEqPreset: settings.proEqPreset,
        proEqVals: settings.proEqOn ? settings.proEqVals : null,
        bass: settings.fxBassOn ? settings.fxBassLevel : null,
        surround: settings.fxSurroundOn ? settings.fxSurroundRoom : null,
        loudness: settings.fxLoudnessOn ? settings.fxLoudnessLevel : null,
      },
    };
  }

  async execute(name: string, rawArgs: Record<string, unknown>, signal?: AbortSignal): Promise<AiToolExecutionResult> {
    signal?.throwIfAborted();
    switch (name) {
      case 'get_playback_state':
        return this.getPlaybackState();
      case 'search_tracks':
        return this.searchTracks(rawArgs, signal);
      case 'play_song':
        return this.playSong(rawArgs, signal);
      case 'play_artist':
        return this.playArtist(rawArgs, signal);
      case 'enqueue_track':
        return this.enqueueTrack(rawArgs, signal);
      case 'manage_queue':
        return this.manageQueue(rawArgs);
      case 'control_playback':
        return this.controlPlayback(rawArgs);
      case 'seek_playback':
        return this.seekPlayback(rawArgs);
      case 'set_volume':
        return this.setVolume(rawArgs);
      case 'set_playback_mode':
        return this.setPlaybackMode(rawArgs);
      case 'set_sleep_timer':
        return this.setSleepTimer(rawArgs);
      case 'list_library':
        return this.listLibrary(rawArgs);
      case 'play_library':
        return this.playLibrary(rawArgs);
      case 'favorite_song':
        return this.favoriteSong(rawArgs, signal);
      case 'manage_playlist':
        return this.managePlaylist(rawArgs);
      case 'edit_playlist_details':
        return this.editPlaylistDetails(rawArgs);
      case 'import_playlist':
        return this.importPlaylist(rawArgs);
      case 'discover_music':
        return this.discoverMusic(rawArgs);
      case 'play_playlist':
        return this.playPlaylist(rawArgs);
      case 'find_similar_tracks':
        return this.findSimilarTracks(rawArgs, signal);
      case 'find_song_by_lyrics':
        return this.findSongByLyrics(rawArgs, signal);
      case 'get_current_lyrics':
        return this.getCurrentLyrics(rawArgs, signal);
      case 'set_audio_effects':
        return this.setAudioEffects(rawArgs);
      case 'download_music':
        return this.downloadMusic(rawArgs, signal);
      case 'control_desktop_lyric':
        return this.controlDesktopLyric(rawArgs);
      case 'control_window_and_theme':
        return this.controlWindowAndTheme(rawArgs);
      case 'control_audio_output':
        return this.controlAudioOutput(rawArgs);
      case 'inspect_track_and_sources':
        return this.inspectTrackAndSources(rawArgs);
      case 'together_room':
        return this.togetherRoom(rawArgs, signal);
      case 'read_aloud':
        return this.readAloud(rawArgs, signal);
      default:
        throw new Error(`未知的工具：${name}`);
    }
  }

  private registerTrack(track: TrackSummary): AiTrackCard {
    for (const [ref, existing] of this.trackRefs.entries()) {
      if (existing.id === track.id) return toTrackCard(ref, existing);
    }
    const ref = `t${++this.trackSeq}`;
    this.trackRefs.set(ref, track);
    return toTrackCard(ref, track);
  }

  private registerPlaylist(pl: PlaylistSummary, isLocal: boolean, scope: CatalogScope, sourceLabel?: string): AiPlaylistCard {
    for (const [ref, existing] of this.playlistRefs.entries()) {
      if (existing.id === pl.id && existing.isLocal === isLocal) {
        return toPlaylistCard(ref, pl, isLocal, sourceLabel);
      }
    }
    const ref = `p${++this.playlistSeq}`;
    this.playlistRefs.set(ref, { id: pl.id, name: pl.name, isLocal, scope });
    return toPlaylistCard(ref, pl, isLocal, sourceLabel);
  }

  private resolveScope(platformInput?: unknown): { scope: CatalogScope; localOnly: boolean; label: string; pluginId?: string } {
    const raw = typeof platformInput === 'string' ? platformInput.trim().toLowerCase() : '';
    const code = PLATFORM_ALIASES[raw] ?? raw;
    if (!code || code === 'all') return { scope: { kind: 'all' }, localOnly: false, label: '全部来源' };
    if (code === 'local') return { scope: { kind: 'all' }, localOnly: true, label: '本地曲库' };

    const ready = this.deps.plugins.list().plugins.filter(
      (p) => p.kind === 'catalog' && p.installed && p.desiredEnabled && p.state === 'ready',
    );
    const match = ready.find(
      (p) =>
        p.id.toLowerCase() === code
        || p.short.toLowerCase() === code
        || (p.platforms ?? []).some((plat) => plat.toLowerCase() === code)
        || p.name.toLowerCase().includes(code),
    );
    if (match) return { scope: { kind: 'plugin', pluginId: match.id }, localOnly: false, label: match.short || match.name, pluginId: match.id };
    return { scope: { kind: 'all' }, localOnly: false, label: '全部来源' };
  }

  private collectLocalTracks(): TrackSummary[] {
    const lib = this.deps.library.snapshot();
    const seen = new Map<string, TrackSummary>();
    const add = (track: TrackSummary | undefined) => {
      if (track && !seen.has(track.id)) seen.set(track.id, track);
    };
    for (const id of lib.favoriteTrackIds) add(this.deps.library.trackById(id));
    for (const entry of lib.recentHistory) add(entry.track);
    for (const track of lib.local.tracks) add(track);
    for (const pl of lib.playlists) {
      for (const id of pl.trackIds) add(this.deps.library.trackById(id));
    }
    return [...seen.values()];
  }

  private collectFrequentTracks(): Array<{ track: TrackSummary; count: number }> {
    const lib = this.deps.library.snapshot();
    const stats = new Map<string, { track: TrackSummary; count: number; lastMs: number }>();
    for (const entry of lib.recentHistory) {
      const prior = stats.get(entry.track.id);
      if (prior) {
        prior.count += 1;
        prior.lastMs = Math.max(prior.lastMs, entry.playedAtMs);
      } else {
        stats.set(entry.track.id, { track: entry.track, count: 1, lastMs: entry.playedAtMs });
      }
    }
    return [...stats.values()]
      .sort((a, b) => b.count - a.count || b.lastMs - a.lastMs)
      .map(({ track, count }) => ({ track, count }));
  }

  private collectOfflineTracks(): TrackSummary[] {
    const seen = new Map<string, TrackSummary>();
    const snap = this.deps.storage?.snapshot();
    if (snap) {
      for (const task of snap.downloads) {
        if (task.status === 'completed' && !seen.has(task.track.id)) {
          seen.set(task.track.id, task.track);
        }
      }
      for (const cached of snap.cached) {
        if (!seen.has(cached.id)) seen.set(cached.id, cached);
      }
    }
    for (const local of this.deps.library.snapshot().local.tracks) {
      if (!local.localFileMissing && !seen.has(local.id)) seen.set(local.id, local);
    }
    return [...seen.values()];
  }

  private matchLocalTracks(query: string, artist?: string, limit = 10): TrackSummary[] {
    const candidates = this.collectLocalTracks();
    const scored = candidates
      .map((track) => ({ track, score: scoreTrack(track, query, artist) }))
      .filter((row) => row.score > 0)
      .sort((a, b) => b.score - a.score);
    return scored.slice(0, limit).map((row) => row.track);
  }

  private async findTrackCandidates(query: string, artist: string | undefined, platform: unknown, limit: number, signal?: AbortSignal): Promise<TrackSummary[]> {
    const { scope, localOnly } = this.resolveScope(platform);
    const searchQuery = [query, artist].filter(Boolean).join(' ').trim();
    const localHits = this.matchLocalTracks(query, artist, limit);
    if (localOnly) return localHits;

    const remoteHits = await this.deps.catalog.searchTransient(searchQuery, scope, Math.max(limit * 2, 12), signal);
    const merged = new Map<string, TrackSummary>();
    for (const track of [...localHits, ...remoteHits]) {
      if (!merged.has(track.id)) merged.set(track.id, track);
    }
    return [...merged.values()]
      .map((track) => ({
        track,
        score: scoreTrack(track, query, artist) + (localHits.some((l) => l.id === track.id) ? 12 : 0),
      }))
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map((row) => row.track);
  }

  private async resolveSingleTrack(args: Record<string, unknown>, signal?: AbortSignal): Promise<TrackSummary> {
    const ref = typeof args.track_ref === 'string' ? args.track_ref.trim() : '';
    if (ref) {
      const hit = this.trackRefs.get(ref);
      if (!hit) throw new Error(`找不到歌曲引用 ${ref}，请先重新搜索。`);
      return hit;
    }
    const query = typeof args.query === 'string' ? args.query.trim() : '';
    const artist = typeof args.artist === 'string' ? args.artist.trim() : undefined;
    if (!query) throw new Error('请提供要查找的歌名或歌曲引用。');
    const candidates = await this.findTrackCandidates(query, artist, args.platform, 6, signal);
    if (!candidates.length) {
      throw new Error(`未找到「${[query, artist].filter(Boolean).join(' - ')}」，请确认已启用至少一个曲库插件或本地资料库中有对应歌曲。`);
    }
    return candidates[0];
  }

  private getPlaybackState(): AiToolExecutionResult {
    const player = this.deps.playback.snapshot();
    const queue = this.deps.playback.queue();
    const ctx = this.buildContextJson();
    const upcomingCards = queue.upcoming.slice(0, 8).map((item) => this.registerTrack(item.track));
    const currentCard = player.track ? this.registerTrack(player.track) : null;
    const summary = player.track
      ? `正在${player.status === 'playing' ? '播放' : '暂停'}《${player.track.title}》· ${player.track.artistText}`
      : '当前未在播放歌曲';
    return {
      summary,
      modelData: {
        ...ctx,
        currentTrackRef: currentCard?.ref ?? null,
        upcomingPreview: upcomingCards.map((c, idx) => ({ position: idx + 1, ref: c.ref, title: c.title, artist: c.artistText })),
      },
      tracks: currentCard ? [currentCard] : undefined,
    };
  }

  private async searchTracks(args: Record<string, unknown>, signal?: AbortSignal): Promise<AiToolExecutionResult> {
    const query = typeof args.query === 'string' ? args.query.trim() : '';
    if (!query) throw new Error('请输入搜索关键词。');
    const limit = clampInt(args.limit, 1, 10, 6);
    const items = await this.findTrackCandidates(query, undefined, args.platform, limit, signal);
    const cards = items.map((t) => this.registerTrack(t));
    if (!cards.length) {
      return {
        summary: `未搜索到与「${query}」相关的歌曲`,
        modelData: { query, total: 0, tracks: [], hint: '可提醒用户在设置中启用曲库插件或换关键词' },
      };
    }
    return {
      summary: `找到 ${cards.length} 首「${query}」相关歌曲`,
      modelData: {
        query,
        total: cards.length,
        tracks: cards.map((c) => ({ ref: c.ref, title: c.title, artist: c.artistText, album: c.album, source: c.sourceLabel })),
      },
      tracks: cards,
    };
  }

  private async playSong(args: Record<string, unknown>, signal?: AbortSignal): Promise<AiToolExecutionResult> {
    const track = await this.resolveSingleTrack(args, signal);
    await this.deps.playback.playTrack(track.key, true);
    const card = this.registerTrack(track);
    return {
      summary: `已开始播放《${track.title}》- ${track.artistText}`,
      modelData: { played: { ref: card.ref, title: card.title, artist: card.artistText, album: card.album, source: card.sourceLabel } },
      tracks: [card],
    };
  }

  private async playArtist(args: Record<string, unknown>, signal?: AbortSignal): Promise<AiToolExecutionResult> {
    const artist = typeof args.artist === 'string' ? args.artist.trim() : '';
    if (!artist) throw new Error('请指定歌手名称。');
    const limit = clampInt(args.limit, 1, 20, 10);
    const normArtist = normalize(artist);
    const localHits = this.collectLocalTracks().filter((t) =>
      t.artists.some((a) => normalize(a).includes(normArtist)) || normalize(t.artistText).includes(normArtist),
    );
    let tracks = localHits.slice(0, limit);
    if (tracks.length < 3) {
      const { scope, localOnly } = this.resolveScope(args.platform);
      if (!localOnly) {
        const remote = await this.deps.catalog.searchTransient(artist, scope, Math.max(limit * 2, 16), signal);
        const filtered = remote.filter((t) =>
          t.artists.some((a) => normalize(a).includes(normArtist)) || normalize(t.artistText).includes(normArtist),
        );
        const pool = filtered.length ? filtered : remote;
        const seen = new Set(tracks.map((t) => t.id));
        for (const item of pool) {
          if (!seen.has(item.id)) {
            tracks.push(item);
            seen.add(item.id);
          }
          if (tracks.length >= limit) break;
        }
      }
    }
    if (!tracks.length) throw new Error(`未找到歌手「${artist}」的歌曲。`);
    await this.deps.playback.playList(tracks.map((t) => t.key), 0, false);
    const cards = tracks.slice(0, 6).map((t) => this.registerTrack(t));
    return {
      summary: `已播放 ${artist} 的《${tracks[0].title}》等 ${tracks.length} 首歌曲`,
      modelData: {
        artist,
        totalQueued: tracks.length,
        nowPlaying: { ref: cards[0].ref, title: cards[0].title, artist: cards[0].artistText },
        tracks: cards.map((c) => ({ ref: c.ref, title: c.title, artist: c.artistText })),
      },
      tracks: cards,
    };
  }

  private async enqueueTrack(args: Record<string, unknown>, signal?: AbortSignal): Promise<AiToolExecutionResult> {
    const track = await this.resolveSingleTrack(args, signal);
    const queue = this.deps.playback.enqueue(track.key);
    const card = this.registerTrack(track);
    return {
      summary: `已将《${track.title}》加入下一首播放`,
      modelData: { enqueued: { ref: card.ref, title: card.title, artist: card.artistText }, upcomingCount: queue.upcoming.length },
      tracks: [card],
    };
  }

  private manageQueue(args: Record<string, unknown>): AiToolExecutionResult {
    const action = typeof args.action === 'string' ? args.action : '';
    const queue = this.deps.playback.queue();

    if (action === 'list') {
      const cards = queue.upcoming.slice(0, 12).map((item) => this.registerTrack(item.track));
      return {
        summary: queue.upcoming.length ? `待播队列共有 ${queue.upcoming.length} 首歌曲` : '待播队列为空',
        modelData: {
          revision: queue.revision,
          totalUpcoming: queue.upcoming.length,
          upcoming: queue.upcoming.slice(0, 15).map((item, idx) => ({
            position: idx + 1,
            queueItemId: item.queueItemId,
            title: item.track.title,
            artist: item.track.artistText,
          })),
        },
        tracks: cards.slice(0, 8),
      };
    }

    if (action === 'clear') {
      if (!this.deps.playback.clear) throw new Error('当前环境不支持清空队列。');
      const next = this.deps.playback.clear();
      return {
        summary: '已清空待播队列',
        modelData: { upcomingCount: next.upcoming.length },
      };
    }

    if (action === 'refill') {
      if (!this.deps.playback.refill) throw new Error('当前环境不支持自动补充队列。');
      const pool = this.deps.library.snapshot().local.tracks.filter((t) => !t.localFileMissing);
      const next = this.deps.playback.refill(pool);
      return {
        summary: `已为待播队列补充推荐歌曲（当前共 ${next.upcoming.length} 首）`,
        modelData: { upcomingCount: next.upcoming.length },
      };
    }

    if (action === 'move_to_top' || action === 'remove') {
      if (!this.deps.playback.changeQueue) throw new Error('当前环境不支持调整队列项。');
      let targetItem = typeof args.queue_item_id === 'string'
        ? queue.upcoming.find((item) => item.queueItemId === args.queue_item_id)
        : undefined;
      if (!targetItem && args.position !== undefined) {
        const idx = clampInt(args.position, 1, Math.max(1, queue.upcoming.length), 1) - 1;
        targetItem = queue.upcoming[idx];
      }
      if (!targetItem) throw new Error('未在待播队列中找到指定歌曲，请先查看队列位置。');
      const next = this.deps.playback.changeQueue(targetItem.queueItemId, queue.revision, action === 'move_to_top');
      const card = this.registerTrack(targetItem.track);
      return {
        summary: action === 'move_to_top'
          ? `已将《${targetItem.track.title}》置顶为下一首播放`
          : `已从待播队列移除《${targetItem.track.title}》`,
        modelData: {
          action,
          track: { ref: card.ref, title: card.title, artist: card.artistText },
          upcomingCount: next.upcoming.length,
        },
        tracks: [card],
      };
    }

    throw new Error(`不支持的队列操作：${action}`);
  }

  private async controlPlayback(args: Record<string, unknown>): Promise<AiToolExecutionResult> {
    const action = typeof args.action === 'string' ? args.action : '';
    let snap: PlayerSnapshot;
    let label: string;
    switch (action) {
      case 'pause':
        snap = await this.deps.playback.requestPause();
        label = '已暂停播放';
        break;
      case 'resume':
        snap = await this.deps.playback.resume();
        label = '已继续播放';
        break;
      case 'toggle':
        snap = await this.deps.playback.toggle();
        label = snap.status === 'playing' ? '已开始播放' : '已暂停播放';
        break;
      case 'next':
        snap = await this.deps.playback.next();
        label = snap.track ? `已切到下一首《${snap.track.title}》` : '已执行下一首';
        break;
      case 'previous':
        snap = await this.deps.playback.previous();
        label = snap.track ? `已切到上一首《${snap.track.title}》` : '已执行上一首';
        break;
      default:
        throw new Error(`不支持的播放控制动作：${action}`);
    }
    const card = snap.track ? this.registerTrack(snap.track) : null;
    return {
      summary: label,
      modelData: {
        action,
        status: snap.status,
        track: card ? { ref: card.ref, title: card.title, artist: card.artistText } : null,
      },
      tracks: card && (action === 'next' || action === 'previous') ? [card] : undefined,
    };
  }

  private async seekPlayback(args: Record<string, unknown>): Promise<AiToolExecutionResult> {
    const snap = this.deps.playback.snapshot();
    if (!snap.playId || !snap.track) throw new Error('当前没有正在播放的歌曲。');
    const seconds = Number(args.seconds);
    if (!Number.isFinite(seconds)) throw new Error('跳转秒数无效。');
    const relative = args.relative === true;
    const rawMs = relative ? snap.positionMs + seconds * 1000 : seconds * 1000;
    const maxMs = snap.durationMs ?? Math.max(rawMs, 0);
    const targetMs = Math.max(0, Math.min(maxMs, Math.round(rawMs)));
    await this.deps.playback.requestSeek(snap.playId, targetMs);
    const targetSec = Math.round(targetMs / 1000);
    return {
      summary: `已跳转至 ${formatDuration(targetMs)}`,
      modelData: { positionSec: targetSec, formatted: formatDuration(targetMs), track: snap.track.title },
    };
  }

  private setVolume(args: Record<string, unknown>): AiToolExecutionResult {
    const snap = this.deps.playback.snapshot();
    let next = snap;
    if (typeof args.muted === 'boolean' && args.muted !== snap.muted) {
      next = this.deps.playback.toggleMute();
    }
    if (args.volume !== undefined) {
      const vol = clampInt(args.volume, 0, 100, snap.volume);
      next = this.deps.playback.setVolume(vol);
    }
    const summary = next.muted ? `已静音（音量 ${next.volume}%）` : `音量已调至 ${next.volume}%`;
    return {
      summary,
      modelData: { volume: next.volume, muted: next.muted },
    };
  }

  private setPlaybackMode(args: Record<string, unknown>): AiToolExecutionResult {
    const raw = typeof args.mode === 'string' ? args.mode : '';
    const map: Record<string, PlayMode> = {
      sequential: 'sequential', sequence: 'sequential', list_loop: 'sequential',
      shuffle: 'shuffle',
      repeatOne: 'repeatOne', single_loop: 'repeatOne', single: 'repeatOne',
    };
    const mode = map[raw];
    if (!mode) throw new Error(`不支持的播放模式：${raw}`);
    this.deps.playback.setMode(mode);
    const labels: Record<PlayMode, string> = {
      sequential: '顺序/列表循环',
      shuffle: '随机播放',
      repeatOne: '单曲循环',
    };
    return {
      summary: `已切换为${labels[mode]}`,
      modelData: { mode, label: labels[mode] },
    };
  }

  private setSleepTimer(args: Record<string, unknown>): AiToolExecutionResult {
    if (args.clear === true) {
      if (this.sleepTimer) {
        clearTimeout(this.sleepTimer);
        this.sleepTimer = undefined;
      }
      this.sleepEndsAt = null;
      return {
        summary: '已取消定时暂停',
        modelData: { active: false },
      };
    }
    const minutes = clampInt(args.minutes, 1, 1440, 0);
    if (!minutes) throw new Error('请指定 1 到 1440 之间的分钟数，或传 clear=true 取消定时器。');
    if (this.sleepTimer) clearTimeout(this.sleepTimer);
    this.sleepEndsAt = Date.now() + minutes * 60_000;
    this.sleepTimer = setTimeout(() => {
      this.sleepTimer = undefined;
      this.sleepEndsAt = null;
      void this.deps.playback.requestPause().catch(() => {});
    }, minutes * 60_000);
    return {
      summary: `已设置 ${minutes} 分钟后自动暂停`,
      modelData: { active: true, minutes },
    };
  }

  private listLibrary(args: Record<string, unknown>): AiToolExecutionResult {
    const section = typeof args.section === 'string' ? args.section : '';
    const limit = clampInt(args.limit, 1, 30, 12);
    const lib = this.deps.library.snapshot();
    if (section === 'playlists') {
      const lists = lib.playlists.filter((p) => !p.systemFavorites);
      const cards = lists.slice(0, limit).map((pl) => this.registerPlaylist(pl, true, { kind: 'all' }, '本地歌单'));
      return {
        summary: `共有 ${lists.length} 个本地歌单`,
        modelData: {
          section,
          total: lists.length,
          playlists: cards.map((c) => ({ ref: c.ref, id: c.id, name: c.name, trackCount: c.trackCount })),
        },
        playlists: cards,
      };
    }
    if (section === 'frequent') {
      const freq = this.collectFrequentTracks();
      const artistCounts = new Map<string, number>();
      for (const { track, count } of freq) {
        for (const artist of track.artists) {
          artistCounts.set(artist, (artistCounts.get(artist) ?? 0) + count);
        }
      }
      const topArtists = [...artistCounts.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 6)
        .map(([name, plays]) => ({ name, plays }));
      const cards = freq.slice(0, limit).map(({ track }) => this.registerTrack(track));
      return {
        summary: `最近常听共统计 ${freq.length} 首曲目`,
        modelData: {
          section,
          total: freq.length,
          topArtists,
          tracks: freq.slice(0, limit).map(({ track, count }, idx) => ({
            ref: cards[idx].ref,
            title: track.title,
            artist: track.artistText,
            playCount: count,
          })),
        },
        tracks: cards.slice(0, 8),
      };
    }

    let tracks: TrackSummary[] = [];
    let label = '';
    if (section === 'favorites') {
      label = '喜爱的歌曲';
      tracks = lib.favoriteTrackIds.flatMap((id) => {
        const t = this.deps.library.trackById(id);
        return t ? [t] : [];
      });
    } else if (section === 'local') {
      label = '本地资料库';
      tracks = lib.local.tracks;
    } else if (section === 'recent') {
      label = '最近播放';
      const seen = new Set<string>();
      tracks = lib.recentHistory.flatMap((entry) => {
        if (seen.has(entry.track.id)) return [];
        seen.add(entry.track.id);
        return [entry.track];
      });
    } else if (section === 'offline') {
      label = '离线可用歌曲';
      tracks = this.collectOfflineTracks();
    } else {
      throw new Error(`未知音乐库分区：${section}`);
    }
    const cards = tracks.slice(0, limit).map((t) => this.registerTrack(t));
    return {
      summary: `${label}共有 ${tracks.length} 首歌曲`,
      modelData: {
        section,
        total: tracks.length,
        tracks: cards.map((c) => ({ ref: c.ref, title: c.title, artist: c.artistText, album: c.album })),
      },
      tracks: cards.slice(0, 8),
    };
  }

  private async playLibrary(args: Record<string, unknown>): Promise<AiToolExecutionResult> {
    const section = typeof args.section === 'string' ? args.section : '';
    const shuffle = args.shuffle === true;
    const lib = this.deps.library.snapshot();
    let tracks: TrackSummary[] = [];
    let label = '';
    if (section === 'favorites') {
      label = '喜爱的歌曲';
      tracks = lib.favoriteTrackIds.flatMap((id) => {
        const t = this.deps.library.trackById(id);
        return t ? [t] : [];
      });
    } else if (section === 'local') {
      label = '本地资料库';
      tracks = lib.local.tracks;
    } else if (section === 'recent') {
      label = '最近播放';
      const seen = new Set<string>();
      tracks = lib.recentHistory.flatMap((entry) => {
        if (seen.has(entry.track.id)) return [];
        seen.add(entry.track.id);
        return [entry.track];
      });
    } else if (section === 'frequent') {
      label = '最近常听';
      tracks = this.collectFrequentTracks().map((item) => item.track);
    } else if (section === 'offline') {
      label = '离线歌曲';
      tracks = this.collectOfflineTracks();
    } else {
      throw new Error(`未知音乐库分区：${section}`);
    }
    if (!tracks.length) throw new Error(`「${label}」中暂无可播放的歌曲。`);
    const snap = await this.deps.playback.playList(tracks.map((t) => t.key), 0, shuffle);
    const currentCard = snap.track ? this.registerTrack(snap.track) : this.registerTrack(tracks[0]);
    return {
      summary: `已开始${shuffle ? '随机' : ''}播放「${label}」（共 ${tracks.length} 首）`,
      modelData: {
        section,
        shuffle,
        total: tracks.length,
        nowPlaying: { ref: currentCard.ref, title: currentCard.title, artist: currentCard.artistText },
      },
      tracks: [currentCard],
    };
  }

  private async favoriteSong(args: Record<string, unknown>, signal?: AbortSignal): Promise<AiToolExecutionResult> {
    const favorite = args.favorite !== false;
    let track: TrackSummary | null = null;
    if (args.track_ref || args.query) {
      track = await this.resolveSingleTrack(args, signal);
    } else {
      track = this.deps.playback.snapshot().track;
    }
    if (!track) throw new Error('当前没有正在播放的歌曲，也未指定要收藏的歌曲。');
    await this.deps.library.favorite(track.key, favorite);
    const card = this.registerTrack(track);
    return {
      summary: favorite ? `已将《${track.title}》加入「喜爱的歌曲」` : `已取消喜爱《${track.title}》`,
      modelData: { favorite, track: { ref: card.ref, title: card.title, artist: card.artistText } },
      tracks: [card],
    };
  }

  private findLocalCustomPlaylist(idArg?: unknown, nameArg?: unknown): PlaylistSummary | undefined {
    const lib = this.deps.library.snapshot();
    const targetId = typeof idArg === 'string' ? idArg.trim() : '';
    const targetName = typeof nameArg === 'string' ? nameArg.trim() : '';
    if (targetId) {
      const hit = lib.playlists.find((p) => p.id === targetId && !p.systemFavorites);
      if (hit) return hit;
    }
    if (targetName) {
      const norm = normalize(targetName);
      return lib.playlists.find((p) => !p.systemFavorites && normalize(p.name) === norm)
        ?? lib.playlists.find((p) => !p.systemFavorites && normalize(p.name).includes(norm));
    }
    return undefined;
  }

  private async managePlaylist(args: Record<string, unknown>): Promise<AiToolExecutionResult> {
    const action = typeof args.action === 'string' ? args.action : '';
    const refs = Array.isArray(args.track_refs)
      ? args.track_refs.filter((r): r is string => typeof r === 'string')
      : [];
    const keys: TrackKey[] = [];
    const seen = new Set<string>();
    const pushTrack = (t: TrackSummary | undefined) => {
      if (!t || seen.has(t.id)) return;
      seen.add(t.id);
      keys.push(t.key);
    };
    if (args.include_current === true) {
      pushTrack(this.deps.playback.snapshot().track ?? undefined);
    }
    for (const ref of refs) pushTrack(this.trackRefs.get(ref.trim()));

    if (action === 'create') {
      const name = typeof args.name === 'string' ? args.name.trim() : '';
      if (!name) throw new Error('请提供要创建的歌单名称。');
      const created = await this.deps.library.createPlaylist(name, keys);
      const card = this.registerPlaylist(created, true, { kind: 'all' }, '本地歌单');
      return {
        summary: `已创建歌单「${created.name}」（${created.trackCount} 首）`,
        modelData: { action: 'create', playlist: { ref: card.ref, id: card.id, name: card.name, trackCount: card.trackCount } },
        playlists: [card],
      };
    }

    if (action === 'add') {
      if (!keys.length) {
        const current = this.deps.playback.snapshot().track;
        if (!current) throw new Error('请指定要加入的歌曲引用，或先播放一首歌曲。');
        pushTrack(current);
      }
      const playlist = this.findLocalCustomPlaylist(args.playlist_id, args.name);
      if (!playlist) throw new Error(`未找到自建歌单「${String(args.name || args.playlist_id || '')}」。`);
      const res = await this.deps.library.addTracksToPlaylist(playlist.id, keys);
      const card = this.registerPlaylist(res.playlist, true, { kind: 'all' }, '本地歌单');
      return {
        summary: `已将 ${res.changed} 首歌曲加入歌单「${res.playlist.name}」${res.skipped ? `（跳过 ${res.skipped} 首已存在）` : ''}`,
        modelData: {
          action: 'add',
          changed: res.changed,
          skipped: res.skipped,
          playlist: { ref: card.ref, id: card.id, name: card.name, trackCount: card.trackCount },
        },
        playlists: [card],
      };
    }

    throw new Error(`不支持的歌单操作：${action}`);
  }

  private async editPlaylistDetails(args: Record<string, unknown>): Promise<AiToolExecutionResult> {
    const playlist = this.findLocalCustomPlaylist(args.playlist_id, args.playlist_name);
    if (!playlist) throw new Error('未找到对应的自建歌单，请先确认歌单名称。');
    let latest = playlist;
    const notes: string[] = [];

    const patch: PlaylistPatch = {};
    if (typeof args.new_name === 'string' && args.new_name.trim()) patch.name = args.new_name.trim();
    if (typeof args.description === 'string') patch.description = args.description.trim();
    if (Object.keys(patch).length > 0) {
      if (!this.deps.library.updatePlaylist) throw new Error('当前环境不支持修改歌单信息。');
      latest = await this.deps.library.updatePlaylist(playlist.id, patch);
      if (patch.name) notes.push(`重命名为「${latest.name}」`);
      if (patch.description !== undefined) notes.push('已更新简介');
    }

    const removeKeys: TrackKey[] = [];
    const seen = new Set<string>();
    const addKey = (t: TrackSummary | undefined) => {
      if (!t || seen.has(t.id)) return;
      seen.add(t.id);
      removeKeys.push(t.key);
    };
    if (args.remove_current === true) addKey(this.deps.playback.snapshot().track ?? undefined);
    if (Array.isArray(args.remove_track_refs)) {
      for (const ref of args.remove_track_refs) {
        if (typeof ref === 'string') addKey(this.trackRefs.get(ref.trim()));
      }
    }
    if (removeKeys.length > 0) {
      if (!this.deps.library.removeTracksFromPlaylist) throw new Error('当前环境不支持从歌单移除曲目。');
      const res = await this.deps.library.removeTracksFromPlaylist(playlist.id, removeKeys);
      latest = res.playlist;
      notes.push(`移除了 ${res.changed} 首歌曲`);
    }

    if (!notes.length) throw new Error('请指定要修改的新歌单名、简介或要移除的曲目。');
    const card = this.registerPlaylist(latest, true, { kind: 'all' }, '本地歌单');
    return {
      summary: `已更新歌单「${latest.name}」：${notes.join('，')}`,
      modelData: { playlist: { ref: card.ref, id: card.id, name: card.name, trackCount: card.trackCount }, notes },
      playlists: [card],
    };
  }

  private async importPlaylist(args: Record<string, unknown>): Promise<AiToolExecutionResult> {
    if (!this.deps.catalog.resolveExternalPlaylist) throw new Error('当前环境不支持外部歌单解析导入。');
    const rawInput = typeof args.input === 'string' ? args.input.trim() : '';
    if (!rawInput) throw new Error('请提供要导入的外部歌单链接或歌单 ID。');
    const { pluginId } = this.resolveScope(args.platform);
    const detail = await this.deps.catalog.resolveExternalPlaylist(rawInput, pluginId);
    if (!detail.tracks.length) throw new Error('该外部歌单中没有解析到可导入的歌曲。');

    const finalName = typeof args.custom_name === 'string' && args.custom_name.trim()
      ? args.custom_name.trim()
      : detail.playlist.name || '导入的歌单';
    const created = await this.deps.library.createPlaylist(finalName, detail.tracks.map((t) => t.key));
    const plCard = this.registerPlaylist(created, true, { kind: 'all' }, '已导入歌单');
    let playingCard: AiTrackCard | undefined;
    if (args.auto_play === true) {
      const snap = await this.deps.playback.playList(detail.tracks.map((t) => t.key), 0, false);
      playingCard = snap.track ? this.registerTrack(snap.track) : this.registerTrack(detail.tracks[0]);
    }

    return {
      summary: `已导入歌单「${created.name}」（共 ${created.trackCount} 首）${args.auto_play ? '并开始播放' : ''}`,
      modelData: {
        imported: { ref: plCard.ref, id: plCard.id, name: plCard.name, trackCount: plCard.trackCount },
        autoPlayed: Boolean(args.auto_play),
      },
      playlists: [plCard],
      tracks: playingCard ? [playingCard] : undefined,
    };
  }

  private async discoverMusic(args: Record<string, unknown>): Promise<AiToolExecutionResult> {
    const section = args.section === 'ranks' ? 'ranks' : 'playlists';
    const query = typeof args.query === 'string' ? args.query.trim() : '';
    const { scope, label } = this.resolveScope(args.platform);
    const snap = await this.deps.catalog.discover(section, scope);
    const normQuery = normalize(query);
    const cards: AiPlaylistCard[] = [];

    if (section === 'ranks') {
      let ranks = snap.ranks;
      if (normQuery) {
        const filtered = ranks.filter((r) => normalize(r.name).includes(normQuery) || normalize(r.group ?? '').includes(normQuery));
        if (filtered.length) ranks = filtered;
      }
      for (const rk of ranks.slice(0, 8)) {
        const summary: PlaylistSummary = {
          id: rk.playlistId,
          name: rk.name,
          subtitle: rk.group ?? '热门榜单',
          description: '',
          curator: rk.group ?? label,
          artwork: rk.artwork,
          trackIds: [],
          trackCount: rk.previewTracks.length,
        };
        cards.push(this.registerPlaylist(summary, false, scope, rk.group || label));
      }
    } else {
      let lists = snap.playlists;
      if (normQuery) {
        const filtered = lists.filter((p) =>
          normalize(p.name).includes(normQuery)
          || normalize(p.subtitle).includes(normQuery)
          || normalize(p.description).includes(normQuery),
        );
        if (filtered.length) lists = filtered;
      }
      for (const pl of lists.slice(0, 8)) {
        cards.push(this.registerPlaylist(pl, false, scope, pl.curator || label));
      }
    }

    return {
      summary: cards.length
        ? `从${label}获取到 ${cards.length} 个${section === 'ranks' ? '榜单' : '推荐歌单'}`
        : `当前${label}未返回${section === 'ranks' ? '榜单' : '推荐歌单'}（请确认已启用曲库插件）`,
      modelData: {
        section,
        total: cards.length,
        playlists: cards.map((c) => ({ ref: c.ref, id: c.id, name: c.name, trackCount: c.trackCount, source: c.sourceLabel })),
      },
      playlists: cards,
    };
  }

  private async playPlaylist(args: Record<string, unknown>): Promise<AiToolExecutionResult> {
    const shuffle = args.shuffle === true;
    const ref = typeof args.playlist_ref === 'string' ? args.playlist_ref.trim() : '';
    const playlistIdArg = typeof args.playlist_id === 'string' ? args.playlist_id.trim() : '';
    const query = typeof args.query === 'string' ? args.query.trim() : '';
    const { scope } = this.resolveScope(args.platform);

    let target: { id: string; name: string; isLocal: boolean; scope: CatalogScope } | undefined;
    if (ref) {
      target = this.playlistRefs.get(ref);
      if (!target) throw new Error(`找不到歌单引用 ${ref}，请先重新搜索或探索歌单。`);
    } else if (playlistIdArg) {
      const localDetail = this.deps.library.playlist(playlistIdArg);
      target = localDetail
        ? { id: localDetail.playlist.id, name: localDetail.playlist.name, isLocal: true, scope: { kind: 'all' } }
        : { id: playlistIdArg, name: query || playlistIdArg, isLocal: false, scope };
    } else if (query) {
      const localPl = this.findLocalCustomPlaylist(undefined, query);
      if (localPl) {
        target = { id: localPl.id, name: localPl.name, isLocal: true, scope: { kind: 'all' } };
      } else {
        const norm = normalize(query);
        const discovered = await this.deps.catalog.discover('playlists', scope);
        const remotePl = discovered.playlists.find((p) => normalize(p.name).includes(norm))
          ?? discovered.playlists[0];
        if (remotePl) {
          target = { id: remotePl.id, name: remotePl.name, isLocal: false, scope };
        } else {
          const ranks = await this.deps.catalog.discover('ranks', scope);
          const rk = ranks.ranks.find((r) => normalize(r.name).includes(norm)) ?? ranks.ranks[0];
          if (rk) target = { id: rk.playlistId, name: rk.name, isLocal: false, scope };
        }
      }
    }

    if (!target) throw new Error('未找到可播放的歌单，请指定歌单名称或先探索歌单。');

    let loadedDetail: PlaylistDetail | undefined;
    const snap = await this.deps.playback.playPlaylist(async (signal) => {
      if (target!.isLocal) {
        const local = this.deps.library.playlist(target!.id);
        if (!local || !local.tracks.length) throw new Error(`歌单「${target!.name}」中暂无歌曲。`);
        loadedDetail = local;
        return local;
      }
      const remote = await this.deps.catalog.playlist(target!.scope, target!.id, signal);
      if (!remote.tracks.length) throw new Error(`歌单「${target!.name}」中暂无可播放歌曲。`);
      loadedDetail = remote;
      return remote;
    }, shuffle);

    const plCard = loadedDetail
      ? this.registerPlaylist(loadedDetail.playlist, target.isLocal, target.scope, target.isLocal ? '本地歌单' : loadedDetail.playlist.curator)
      : undefined;
    const trackCard = snap.track ? this.registerTrack(snap.track) : undefined;
    return {
      summary: `已开始${shuffle ? '随机' : ''}播放歌单「${loadedDetail?.playlist.name ?? target.name}」`,
      modelData: {
        playlist: plCard ? { ref: plCard.ref, id: plCard.id, name: plCard.name, trackCount: plCard.trackCount } : { id: target.id, name: target.name },
        nowPlaying: trackCard ? { ref: trackCard.ref, title: trackCard.title, artist: trackCard.artistText } : null,
      },
      playlists: plCard ? [plCard] : undefined,
      tracks: trackCard ? [trackCard] : undefined,
    };
  }

  private async findSimilarTracks(args: Record<string, unknown>, signal?: AbortSignal): Promise<AiToolExecutionResult> {
    const ref = typeof args.track_ref === 'string' ? args.track_ref.trim() : '';
    const seed = ref ? this.trackRefs.get(ref) : this.deps.playback.snapshot().track;
    if (!seed) throw new Error('当前没有正在播放的歌曲，也没有指定基准歌曲引用。');
    const limit = clampInt(args.limit, 1, 10, 6);
    const seedArtists = new Set(seed.artists.map(normalize).filter(Boolean));
    const seedAlbum = normalize(seed.album ?? '');
    const lib = this.deps.library.snapshot();

    const scored = new Map<string, { track: TrackSummary; score: number; reason: string }>();
    const addCandidate = (track: TrackSummary, score: number, reason: string) => {
      if (track.id === seed.id || normalize(track.title) === normalize(seed.title)) return;
      const prior = scored.get(track.id);
      if (!prior || score > prior.score) scored.set(track.id, { track, score, reason });
    };

    // 1. Co-occurring tracks in user's local playlists
    for (const pl of lib.playlists) {
      if (!pl.trackIds.includes(seed.id)) continue;
      for (const tid of pl.trackIds) {
        const t = this.deps.library.trackById(tid);
        if (t) addCandidate(t, 70, `同在歌单「${pl.name}」`);
      }
    }

    // 2. Same artist / same album in local library
    for (const t of this.collectLocalTracks()) {
      if (seedAlbum && normalize(t.album ?? '') === seedAlbum) {
        addCandidate(t, 85, `同专辑《${seed.album}》`);
      } else if (t.artists.some((a) => seedArtists.has(normalize(a)))) {
        addCandidate(t, 75, `同歌手 ${seed.artistText}`);
      }
    }

    // 3. Supplement from catalog search by primary artist
    if (scored.size < limit && seed.artists[0]) {
      const remote = await this.deps.catalog.searchTransient(seed.artists[0], { kind: 'all' }, 12, signal);
      for (const t of remote) {
        addCandidate(t, 60, `同歌手 ${seed.artists[0]}`);
      }
    }

    const picked = [...scored.values()].sort((a, b) => b.score - a.score).slice(0, limit);
    if (!picked.length) {
      return {
        summary: `暂未找到与《${seed.title}》关联的相似歌曲`,
        modelData: { seed: { title: seed.title, artist: seed.artistText }, total: 0, tracks: [] },
      };
    }

    if (args.enqueue_all === true) {
      this.deps.playback.enqueueBatch(picked.map((p) => p.track.key));
    }

    const cards = picked.map((p) => this.registerTrack(p.track));
    return {
      summary: `基于《${seed.title}》找到 ${cards.length} 首相似歌曲${args.enqueue_all ? '并已全部加入待播队列' : ''}`,
      modelData: {
        seed: { title: seed.title, artist: seed.artistText },
        enqueued: args.enqueue_all === true,
        tracks: picked.map((p, idx) => ({
          ref: cards[idx].ref,
          title: p.track.title,
          artist: p.track.artistText,
          reason: p.reason,
        })),
      },
      tracks: cards,
    };
  }

  private async findSongByLyrics(args: Record<string, unknown>, signal?: AbortSignal): Promise<AiToolExecutionResult> {
    const snippet = typeof args.lyrics_snippet === 'string' ? args.lyrics_snippet.trim() : '';
    if (!snippet) throw new Error('请提供要反查的歌词片段。');
    const normSnippet = normalize(snippet);
    const candidates = await this.findTrackCandidates(snippet, undefined, args.platform, 5, signal);
    if (!candidates.length) {
      return {
        summary: `未找到包含歌词「${snippet}」的歌曲`,
        modelData: { snippet, matches: [] },
      };
    }

    const verified: Array<{ track: TrackSummary; matchedLine?: string; exact: boolean }> = [];
    for (const track of candidates) {
      signal?.throwIfAborted();
      let lines = this.deps.library.lyrics(track.key, null, 0).lines;
      if (!lines.length && track.key.kind === 'remote') {
        try {
          const limitSignal = AbortSignal.any([AbortSignal.timeout(5000), ...(signal ? [signal] : [])]);
          lines = await this.deps.catalog.getLyrics(track, limitSignal);
        } catch {
          lines = [];
        }
      }
      const hitLine = lines.find((l) => normalize(l.text).includes(normSnippet) || normalize(l.translation ?? '').includes(normSnippet));
      verified.push({ track, matchedLine: hitLine?.text, exact: Boolean(hitLine) });
    }

    verified.sort((a, b) => Number(b.exact) - Number(a.exact));
    const cards = verified.map((v) => this.registerTrack(v.track));
    const exactCount = verified.filter((v) => v.exact).length;
    return {
      summary: exactCount > 0
        ? `通过真实歌词匹配到 ${exactCount} 首候选歌曲`
        : `未在歌词原文中精确命中，返回 ${cards.length} 首最接近候选`,
      modelData: {
        snippet,
        exactMatches: exactCount,
        matches: verified.map((v, idx) => ({
          ref: cards[idx].ref,
          title: v.track.title,
          artist: v.track.artistText,
          verifiedInLyrics: v.exact,
          matchedLine: v.matchedLine ?? null,
        })),
      },
      tracks: cards,
    };
  }

  private async getCurrentLyrics(args: Record<string, unknown>, signal?: AbortSignal): Promise<AiToolExecutionResult> {
    const snap = this.deps.playback.snapshot();
    if (!snap.track) throw new Error('当前没有正在播放的歌曲。');
    const maxChars = clampInt(args.max_chars, 200, 6000, 3500);
    const localTimeline = this.deps.library.lyrics(snap.track.key, snap.playId, 0);
    let lines = localTimeline.lines;
    if (!lines.length && snap.track.key.kind === 'remote') {
      const limitSignal = AbortSignal.any([AbortSignal.timeout(8000), ...(signal ? [signal] : [])]);
      lines = await this.deps.catalog.getLyrics(snap.track, limitSignal);
    }
    if (!lines.length) {
      return {
        summary: `《${snap.track.title}》暂无可用歌词`,
        modelData: { title: snap.track.title, artist: snap.track.artistText, hasLyrics: false },
      };
    }
    const rawText = lines
      .map((l) => (l.translation ? `${l.text}\n${l.translation}` : l.text))
      .join('\n')
      .trim();
    const truncated = rawText.length > maxChars;
    const lyricsText = truncated ? `${rawText.slice(0, maxChars)}\n…` : rawText;
    return {
      summary: `已读取《${snap.track.title}》歌词（${lines.length} 行）`,
      modelData: { title: snap.track.title, artist: snap.track.artistText, hasLyrics: true, lineCount: lines.length, truncated, lyrics: lyricsText },
      lyricsText,
    };
  }

  private async setAudioEffects(args: Record<string, unknown>): Promise<AiToolExecutionResult> {
    const patch: Partial<DesktopSettings> = {};
    const changes: string[] = [];

    if (typeof args.eq_preset === 'string' && args.eq_preset.trim()) {
      const presetName = args.eq_preset.trim();
      const builtin = PRO_EQ_PRESETS[presetName];
      patch.proEqPreset = presetName;
      if (builtin && !Array.isArray(args.eq_bands)) {
        patch.proEqVals = [...builtin];
        patch.proEqOn = args.pro_eq_on !== false;
        changes.push(`10 段 EQ 预设「${presetName}」`);
      }
    }
    if (Array.isArray(args.eq_bands)) {
      const clamped = args.eq_bands.slice(0, 10).map((n) => {
        const val = Number(n);
        return Number.isFinite(val) ? Math.max(-12, Math.min(12, Math.round(val * 2) / 2)) : 0;
      });
      if (validEqValues(clamped)) {
        patch.proEqVals = clamped;
        patch.proEqOn = args.pro_eq_on !== false;
        if (!patch.proEqPreset) patch.proEqPreset = 'AI 定制';
        changes.push(`10 段 EQ [${clamped.join(', ')}] dB`);
      }
    } else if (typeof args.pro_eq_on === 'boolean' && patch.proEqOn === undefined) {
      patch.proEqOn = args.pro_eq_on;
      changes.push(args.pro_eq_on ? '开启 10 段 EQ' : '关闭 10 段 EQ');
    }

    if (typeof args.bass_on === 'boolean') {
      patch.fxBassOn = args.bass_on;
      changes.push(args.bass_on ? '开启低音增强' : '关闭低音增强');
    }
    if (args.bass_level === '轻度' || args.bass_level === '中度' || args.bass_level === '重度') {
      patch.fxBassLevel = args.bass_level;
      if (patch.fxBassOn === undefined) patch.fxBassOn = true;
      changes.push(`低音：${args.bass_level}`);
    }

    if (typeof args.surround_on === 'boolean') {
      patch.fxSurroundOn = args.surround_on;
      changes.push(args.surround_on ? '开启环绕声' : '关闭环绕声');
    }
    if (args.surround_room === '关闭' || args.surround_room === '小房间' || args.surround_room === '中厅堂' || args.surround_room === '大教堂') {
      patch.fxSurroundRoom = args.surround_room;
      if (patch.fxSurroundOn === undefined) patch.fxSurroundOn = args.surround_room !== '关闭';
      changes.push(`环绕声场：${args.surround_room}`);
    }

    if (typeof args.loudness_on === 'boolean') {
      patch.fxLoudnessOn = args.loudness_on;
      changes.push(args.loudness_on ? '开启响度均衡' : '关闭响度均衡');
    }
    if (args.loudness_level === '轻度' || args.loudness_level === '标准' || args.loudness_level === '强力') {
      patch.fxLoudnessLevel = args.loudness_level;
      if (patch.fxLoudnessOn === undefined) patch.fxLoudnessOn = true;
      changes.push(`响度：${args.loudness_level}`);
    }

    if (!Object.keys(patch).length) {
      throw new Error('未提供有效的音效调整参数。');
    }
    const updated = await this.deps.settings.patch(patch);
    this.deps.onSettingsChanged();
    return {
      summary: `已应用音效：${changes.join(' · ')}`,
      modelData: {
        proEqOn: updated.proEqOn,
        proEqPreset: updated.proEqPreset,
        proEqVals: updated.proEqVals,
        fxBassOn: updated.fxBassOn,
        fxBassLevel: updated.fxBassLevel,
        fxSurroundOn: updated.fxSurroundOn,
        fxSurroundRoom: updated.fxSurroundRoom,
        fxLoudnessOn: updated.fxLoudnessOn,
        fxLoudnessLevel: updated.fxLoudnessLevel,
      },
    };
  }

  private async downloadMusic(args: Record<string, unknown>, signal?: AbortSignal): Promise<AiToolExecutionResult> {
    if (!this.deps.storage) throw new Error('当前环境不支持离线下载服务。');
    const action = typeof args.action === 'string' ? args.action : '';
    const quality: Quality = typeof args.quality === 'string' && QUALITY_ORDER.includes(args.quality as Quality)
      ? (args.quality as Quality)
      : this.deps.settings.snapshot().prefQuality;

    if (action === 'status') {
      const snap = await this.deps.storage.refresh();
      const completed = snap.downloads.filter((d) => d.status === 'completed').length;
      const active = snap.downloads.filter((d) => d.status === 'queued' || d.status === 'downloading').length;
      return {
        summary: `已下载 ${completed} 首，进行中 ${active} 首，已缓存 ${snap.cached.length} 首（${(snap.cacheBytes / (1024 * 1024)).toFixed(1)} MB）`,
        modelData: {
          completed,
          active,
          cachedCount: snap.cached.length,
          cacheMb: Number((snap.cacheBytes / (1024 * 1024)).toFixed(1)),
          downloadDir: snap.downloadDir,
        },
      };
    }

    if (action === 'download_track') {
      const track = (args.track_ref || args.query)
        ? await this.resolveSingleTrack(args, signal)
        : this.deps.playback.snapshot().track;
      if (!track) throw new Error('当前没有正在播放的歌曲，也未指定要下载的歌曲。');
      if (track.key.kind !== 'remote') throw new Error(`《${track.title}》已是本地文件，无需下载。`);
      const res = await this.deps.storage.start([track], quality);
      const card = this.registerTrack(track);
      return {
        summary: res.added > 0
          ? `已开始下载《${track.title}》（${quality}）`
          : `《${track.title}》已在下载列表或已下载完成`,
        modelData: { added: res.added, skipped: res.skipped, quality, warning: res.warning?.message ?? null },
        tracks: [card],
      };
    }

    if (action === 'download_playlist') {
      const ref = typeof args.playlist_ref === 'string' ? args.playlist_ref.trim() : '';
      const idArg = typeof args.playlist_id === 'string' ? args.playlist_id.trim() : '';
      const query = typeof args.query === 'string' ? args.query.trim() : '';
      let detail: PlaylistDetail | undefined;
      if (ref) {
        const entry = this.playlistRefs.get(ref);
        if (!entry) throw new Error(`找不到歌单引用 ${ref}。`);
        detail = entry.isLocal
          ? this.deps.library.playlist(entry.id)
          : await this.deps.catalog.playlist(entry.scope, entry.id, signal);
      } else if (idArg) {
        detail = this.deps.library.playlist(idArg) ?? await this.deps.catalog.playlist({ kind: 'all' }, idArg, signal);
      } else if (query) {
        const local = this.findLocalCustomPlaylist(undefined, query);
        if (local) detail = this.deps.library.playlist(local.id);
      }
      if (!detail || !detail.tracks.length) throw new Error('未找到可下载的歌单或歌单为空。');
      const remoteTracks = detail.tracks.filter((t) => t.key.kind === 'remote');
      if (!remoteTracks.length) throw new Error(`歌单「${detail.playlist.name}」中的歌曲均为本地文件。`);
      const res = await this.deps.storage.start(remoteTracks, quality);
      return {
        summary: `已提交歌单「${detail.playlist.name}」下载任务：新增 ${res.added} 首，跳过 ${res.skipped} 首（${quality}）`,
        modelData: { playlist: detail.playlist.name, added: res.added, skipped: res.skipped, quality, warning: res.warning?.message ?? null },
      };
    }

    throw new Error(`不支持的下载操作：${action}`);
  }

  private async controlDesktopLyric(args: Record<string, unknown>): Promise<AiToolExecutionResult> {
    const notes: string[] = [];
    let winState: WindowStateSnapshot | undefined;

    if (typeof args.open === 'boolean') {
      if (!this.deps.windows) throw new Error('当前环境不支持控制桌面歌词窗口。');
      winState = this.deps.windows.toggleDesktopLyric(args.open);
      notes.push(args.open ? '已开启桌面歌词' : '已关闭桌面歌词');
    }
    if (typeof args.locked === 'boolean') {
      if (!this.deps.windows) throw new Error('当前环境不支持锁定桌面歌词。');
      winState = this.deps.windows.setDesktopLyricLocked(args.locked);
      notes.push(args.locked ? '已锁定桌面歌词穿透' : '已解锁桌面歌词');
    }

    let nextOffset = this.deps.settings.snapshot().lyricOffsetMs;
    if (args.offset_ms !== undefined || args.offset_delta_ms !== undefined) {
      const current = this.deps.settings.snapshot().lyricOffsetMs;
      const raw = args.offset_ms !== undefined
        ? Number(args.offset_ms)
        : current + Number(args.offset_delta_ms);
      nextOffset = clampInt(raw, -120_000, 120_000, current);
      if (this.deps.lyrics?.updateOffset) {
        await this.deps.lyrics.updateOffset(nextOffset);
      } else {
        await this.deps.settings.patch({ lyricOffsetMs: nextOffset });
        this.deps.lyrics?.setOffset(nextOffset);
        this.deps.onSettingsChanged();
      }
      notes.push(`歌词偏移已设为 ${nextOffset >= 0 ? `+${nextOffset}` : nextOffset} ms`);
    }

    if (!notes.length) throw new Error('请指定桌面歌词开关、锁定状态或时间偏移参数。');
    return {
      summary: notes.join(' · '),
      modelData: {
        desktopLyricVisible: winState?.desktopLyricVisible ?? this.deps.windows?.snapshot('main').desktopLyricVisible,
        desktopLyricLocked: winState?.desktopLyricLocked ?? this.deps.windows?.snapshot('main').desktopLyricLocked,
        lyricOffsetMs: nextOffset,
      },
    };
  }

  private async controlWindowAndTheme(args: Record<string, unknown>): Promise<AiToolExecutionResult> {
    const notes: string[] = [];
    const patch: Partial<DesktopSettings> = {};

    if (args.window_mode === 'mini') {
      if (!this.deps.windows) throw new Error('当前环境不支持窗口模式切换。');
      this.deps.windows.toggleMiniMode(true);
      notes.push('已切换到迷你播放器');
    } else if (args.window_mode === 'main') {
      if (!this.deps.windows) throw new Error('当前环境不支持窗口模式切换。');
      this.deps.windows.showMain();
      notes.push('已恢复主窗口');
    } else if (args.window_mode === 'fullscreen') {
      if (!this.deps.windows) throw new Error('当前环境不支持全屏切换。');
      this.deps.windows.toggleFullscreen();
      notes.push('已切换全屏模式');
    }

    if (args.theme_mode === 'light' || args.theme_mode === 'dark' || args.theme_mode === 'auto') {
      patch.themeMode = args.theme_mode as ThemeMode;
      const themeLabel = { light: '浅色主题', dark: '深色主题', auto: '跟随系统主题' }[args.theme_mode];
      notes.push(`已切换为${themeLabel}`);
    }

    if (typeof args.bg_preset === 'string') {
      const preset = BACKGROUND_PRESETS.find((p) => p.name === args.bg_preset);
      if (!preset) throw new Error(`未找到背景预设「${args.bg_preset}」。`);
      patch.bgSrc = preset.src;
      patch.bgFileName = preset.name;
      patch.bgIsVideo = false;
      patch.bgEnabled = true;
      notes.push(`已切换背景为「${preset.name}」`);
    } else if (typeof args.bg_enabled === 'boolean') {
      patch.bgEnabled = args.bg_enabled;
      notes.push(args.bg_enabled ? '已开启自定义背景' : '已关闭自定义背景');
    }

    if (Object.keys(patch).length > 0) {
      await this.deps.settings.patch(patch);
      this.deps.onSettingsChanged();
    }

    if (!notes.length) throw new Error('未提供有效的窗口或外观设置参数。');
    const latest = this.deps.settings.snapshot();
    return {
      summary: notes.join(' · '),
      modelData: {
        themeMode: latest.themeMode,
        bgEnabled: latest.bgEnabled,
        bgFileName: latest.bgFileName,
      },
    };
  }

  private async controlAudioOutput(args: Record<string, unknown>): Promise<AiToolExecutionResult> {
    const notes: string[] = [];
    const patch: Partial<DesktopSettings> = {};

    if (typeof args.pref_quality === 'string' && QUALITY_ORDER.includes(args.pref_quality as Quality)) {
      patch.prefQuality = args.pref_quality as Quality;
      notes.push(`偏好音质已设为 ${args.pref_quality}`);
    }
    if (typeof args.crossfade === 'boolean') {
      patch.crossfade = args.crossfade;
      notes.push(args.crossfade ? '已开启淡入淡出' : '已关闭淡入淡出');
    }
    if (Object.keys(patch).length > 0) {
      await this.deps.settings.patch(patch);
      this.deps.onSettingsChanged();
    }

    if (args.toggle_ab === true) {
      if (!this.deps.audio) throw new Error('音频输出设备服务不可用。');
      const res = await this.deps.audio.toggle();
      notes.push(`已切换音频输出至槽位 ${res.active}`);
    }

    if (typeof args.output_device === 'string' && args.output_device.trim()) {
      if (!this.deps.audio) throw new Error('音频输出设备服务不可用。');
      const snap = this.deps.audio.snapshot();
      const q = normalize(args.output_device);
      const found = snap.devices.find((d) => d.id === args.output_device || normalize(d.label).includes(q));
      if (!found) throw new Error(`未找到匹配的音频输出设备「${args.output_device}」。`);
      await this.deps.audio.setOutput(found.id);
      notes.push(`音频输出已切换至「${found.label}」`);
    }

    let dlnaSnap = this.deps.dlna?.snapshot();
    if (args.scan_dlna === true) {
      if (!this.deps.dlna) throw new Error('DLNA 投屏服务不可用。');
      dlnaSnap = await this.deps.dlna.scan();
      notes.push(`扫描到 ${dlnaSnap.devices.length} 台 DLNA 设备`);
    }
    if (args.disconnect_dlna === true) {
      if (!this.deps.dlna) throw new Error('DLNA 投屏服务不可用。');
      dlnaSnap = await this.deps.dlna.connect(null, () => [this.deps.playback.snapshot(), this.deps.playback.mediaReference?.()]);
      notes.push('已断开 DLNA 投屏');
    } else if (typeof args.dlna_device === 'string' && args.dlna_device.trim()) {
      if (!this.deps.dlna) throw new Error('DLNA 投屏服务不可用。');
      const current = dlnaSnap ?? this.deps.dlna.snapshot();
      const q = normalize(args.dlna_device);
      const dev = current.devices.find((d) => d.id === args.dlna_device || normalize(d.name).includes(q));
      if (!dev) throw new Error(`未找到 DLNA 设备「${args.dlna_device}」，请先执行扫描。`);
      dlnaSnap = await this.deps.dlna.connect(dev.id, () => [this.deps.playback.snapshot(), this.deps.playback.mediaReference?.()]);
      notes.push(`已连接 DLNA 投屏设备「${dev.name}」`);
    }

    const audioSnap = this.deps.audio?.snapshot();
    if (!notes.length && args.list_outputs !== true) {
      throw new Error('请指定音质、输出设备或 DLNA 投屏参数。');
    }
    return {
      summary: notes.length ? notes.join(' · ') : `当前共有 ${audioSnap?.devices.length ?? 0} 个音频输出设备、${dlnaSnap?.devices.length ?? 0} 台 DLNA 设备`,
      modelData: {
        prefQuality: this.deps.settings.snapshot().prefQuality,
        crossfade: this.deps.settings.snapshot().crossfade,
        audioOutputs: audioSnap ? {
          activeDeviceId: audioSnap.activeDeviceId,
          devices: audioSnap.devices.map((d) => ({ id: d.id, label: d.label })),
        } : null,
        dlna: dlnaSnap ? {
          selected: dlnaSnap.selected,
          devices: dlnaSnap.devices.map((d) => ({ id: d.id, name: d.name })),
        } : null,
      },
    };
  }

  private async inspectTrackAndSources(args: Record<string, unknown>): Promise<AiToolExecutionResult> {
    const ref = typeof args.track_ref === 'string' ? args.track_ref.trim() : '';
    const track = ref ? this.trackRefs.get(ref) : this.deps.playback.snapshot().track;
    const plugins = this.deps.plugins.list().plugins
      .filter((p) => p.installed)
      .map((p) => ({ id: p.id, name: p.name, kind: p.kind, enabled: p.desiredEnabled, state: p.state, platforms: p.platforms ?? [] }));

    let sourcesSnap = this.deps.sources?.list();
    if (args.test_sources === true && this.deps.sources) {
      sourcesSnap = await this.deps.sources.testAllSources();
    }

    const sourcesSummary = sourcesSnap?.sources.map((s) => ({
      id: s.id,
      name: s.name,
      active: s.active,
      status: s.handshakeStatus,
      platforms: s.platforms,
      latencyMs: s.lastTest?.latencyMs ?? null,
      error: s.lastTest?.status === 'failed' ? s.lastTest.message : null,
    })) ?? [];

    const activeSourceCount = sourcesSummary.filter((s) => s.active).length;
    const readyCatalogCount = plugins.filter((p) => p.kind === 'catalog' && p.enabled && p.state === 'ready').length;
    const summaryParts = [
      track ? `曲目《${track.title}》（${track.qualityBadge || track.audioSpecs?.format || (track.key.kind === 'local' ? '本地' : '在线')}）` : '当前未播放曲目',
      `已启用 ${readyCatalogCount} 个曲库 / ${activeSourceCount} 个活跃音源`,
    ];
    if (args.test_sources) summaryParts.push('已完成音源连通性测速');

    return {
      summary: summaryParts.join(' · '),
      modelData: {
        track: track ? {
          title: track.title,
          artist: track.artistText,
          album: track.album,
          kind: track.key.kind,
          qualityBadge: track.qualityBadge,
          srLabel: track.srLabel,
          sizeLabel: track.sizeLabel,
          audioSpecs: track.audioSpecs ?? null,
          cached: Boolean(track.cached),
          downloaded: Boolean(track.downloaded),
          localPath: track.localDisplayPath ?? null,
        } : null,
        plugins,
        sources: sourcesSummary,
      },
      tracks: track ? [this.registerTrack(track)] : undefined,
    };
  }

  private async togetherRoom(args: Record<string, unknown>, signal?: AbortSignal): Promise<AiToolExecutionResult> {
    if (!this.deps.together) throw new Error('一起听服务不可用。');
    const action = typeof args.action === 'string' ? args.action : '';
    const state = this.deps.together.snapshot();

    if (action === 'status') {
      if (!state.roomId || !state.snapshot) {
        return {
          summary: '当前未加入任何「一起听」房间',
          modelData: { connected: false, recentRooms: state.recent.slice(0, 5) },
        };
      }
      const room = state.snapshot;
      return {
        summary: `当前在房间「${room.room.name}」（${room.members.length} 人在线，待播 ${room.queue.length} 首）`,
        modelData: {
          connected: state.connection === 'connected',
          roomId: room.room.roomId,
          name: room.room.name,
          memberCount: room.members.length,
          members: room.members.map((m) => m.nickname || m.userId),
          queueCount: room.queue.length,
          latencyMs: state.latencyMs,
        },
      };
    }

    if (!state.roomId || state.connection !== 'connected') {
      throw new Error('当前未加入「一起听」房间，请先在「一起听」页面创建或加入房间。');
    }

    if (action === 'align') {
      await this.deps.together.align();
      return {
        summary: '已与一起听房间重新对齐播放进度',
        modelData: { aligned: true, roomId: state.roomId },
      };
    }

    if (action === 'chat') {
      const text = typeof args.message === 'string' ? args.message.trim() : '';
      if (!text) throw new Error('请提供要发送的消息内容。');
      await this.deps.together.dispatch({ kind: 'chat', text });
      return {
        summary: `已向一起听房间发送消息：「${text.slice(0, 40)}」`,
        modelData: { sent: true, text },
      };
    }

    if (action === 'add_song') {
      const track = (args.track_ref || args.query)
        ? await this.resolveSingleTrack(args, signal)
        : this.deps.playback.snapshot().track;
      if (!track) throw new Error('请指定要添加到房间的歌曲或先播放一首歌。');
      await this.deps.together.dispatch({ kind: 'add', key: track.key });
      const card = this.registerTrack(track);
      return {
        summary: `已将《${track.title}》点播至一起听房间队列`,
        modelData: { added: { ref: card.ref, title: card.title, artist: card.artistText }, roomId: state.roomId },
        tracks: [card],
      };
    }

    throw new Error(`不支持的一起听操作：${action}`);
  }

  private async readAloud(args: Record<string, unknown>, signal?: AbortSignal): Promise<AiToolExecutionResult> {
    if (args.stop === true) {
      return {
        summary: '已停止语音朗读',
        modelData: { speaking: false },
        speech: { action: 'stop' },
      };
    }

    const source = args.source === 'text' ? 'text' : 'lyrics';
    if (source === 'text') {
      const text = typeof args.text === 'string' ? args.text.trim() : '';
      if (!text) throw new Error('请提供要朗读的文本内容。');
      const clipped = text.slice(0, 1500);
      return {
        summary: '正在语音朗读指定内容',
        modelData: { speaking: true, source: 'text', length: clipped.length },
        speech: { action: 'speak', text: clipped },
      };
    }

    const lyricsRes = await this.getCurrentLyrics({ max_chars: 1800 }, signal);
    if (!lyricsRes.lyricsText) {
      throw new Error(lyricsRes.summary);
    }
    return {
      summary: '正在朗读当前歌曲歌词',
      modelData: { speaking: true, source: 'lyrics', length: lyricsRes.lyricsText.length },
      lyricsText: lyricsRes.lyricsText,
      speech: { action: 'speak', text: lyricsRes.lyricsText },
    };
  }
}

function normalize(value: string): string {
  return value.toLowerCase().replace(/[\s\-_'"()（）【】[\]·.,!?！？]/g, '');
}

function scoreTrack(track: TrackSummary, query: string, artist?: string): number {
  const nQuery = normalize(query);
  const nTitle = normalize(track.title);
  const nArtistText = normalize(track.artistText);
  const nArtists = track.artists.map(normalize);
  let score = 0;

  if (nQuery) {
    if (nTitle === nQuery) score += 100;
    else if (nTitle.startsWith(nQuery)) score += 75;
    else if (nTitle.includes(nQuery)) score += 55;
    else if (nQuery.includes(nTitle) && nTitle.length >= 2) score += 45;
    else if (nArtistText.includes(nQuery)) score += 30;
    else {
      const tokens = query.toLowerCase().split(/\s+/).filter((t) => t.length >= 2);
      const hay = `${track.title} ${track.artistText} ${track.album ?? ''}`.toLowerCase();
      let hits = 0;
      for (const tok of tokens) if (hay.includes(tok)) hits++;
      if (hits > 0) score += Math.round((hits / tokens.length) * 40);
    }
  }

  if (artist) {
    const nArt = normalize(artist);
    if (nArtists.some((a) => a === nArt) || nArtistText === nArt) score += 60;
    else if (nArtists.some((a) => a.includes(nArt)) || nArtistText.includes(nArt)) score += 40;
    else if (score > 0) score -= 15;
  }

  return Math.max(0, score);
}

function toTrackCard(ref: string, track: TrackSummary): AiTrackCard {
  return {
    ref,
    key: track.key,
    title: track.title,
    artistText: track.artistText,
    album: track.album,
    durationMs: track.durationMs ?? undefined,
    artworkUrl: track.artwork?.url,
    sourceLabel: track.key.kind === 'local' ? '本地' : (track.providerName || track.key.platform.toUpperCase()),
  };
}

function toPlaylistCard(ref: string, pl: PlaylistSummary, isLocal: boolean, sourceLabel?: string): AiPlaylistCard {
  return {
    ref,
    id: pl.id,
    name: pl.name,
    trackCount: pl.trackCount,
    artworkUrl: pl.artwork?.url,
    sourceLabel: sourceLabel || (isLocal ? '本地歌单' : pl.curator || '曲库'),
    isLocal,
  };
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.round(num)));
}

function formatDuration(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}
