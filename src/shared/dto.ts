import type { CloudSettings } from './cloud';
import type { AiSettings, NetworkSettings } from './remoteSettings';
import type { LyricExportFormat } from './storageSettings';
import type { AudioEffectsSettings } from './audioSettings';
export type { CreateRoomInput, JoinRoomInput, RoomAction, RoomSnapshot, TogetherState } from './together';

export type TrackKey =
  | { kind: 'local'; fileId: string }
  | { kind: 'remote'; platform: string; trackId: string };

export function trackKeyToId(key: TrackKey): string {
  return key.kind === 'local'
    ? `local:${key.fileId}`
    : `remote:${key.platform}:${key.trackId}`;
}

export function trackKeyEquals(a: TrackKey | null | undefined, b: TrackKey | null | undefined): boolean {
  if (!a || !b) return false;
  return trackKeyToId(a) === trackKeyToId(b);
}

export type Quality = '128k' | '320k' | 'flac' | 'flac24bit';
export type PlayMode = 'sequential' | 'shuffle' | 'repeatOne';
export type CatalogScope = { kind: 'all' } | { kind: 'plugin'; pluginId: string };
export type DiscoverSection = 'recommend' | 'ranks' | 'playlists';
export type WindowRole = 'main' | 'mini' | 'lyric';

export type PlayStatus =
  | 'idle'
  | 'resolving'
  | 'loading'
  | 'buffering'
  | 'playing'
  | 'paused'
  | 'ended'
  | 'error';

export type DesktopErrorCode =
  | 'SOURCE_REQUIRED'
  | 'SOURCE_UNSUPPORTED_PLATFORM'
  | 'SOURCE_MISSING_BINDING'
  | 'SOURCE_INIT_TIMEOUT'
  | 'SOURCE_RESOLVE_FAILED'
  | 'CATALOG_PARTIAL_ERROR'
  | 'MEDIA_UNSEEKABLE'
  | 'MEDIA_EXPIRED'
  | 'LOCAL_FILE_MISSING'
  | 'PLUGIN_PERMISSION_REQUIRED'
  | 'PLUGIN_UPDATE_FAILED'
  | 'PLUGIN_SIGNATURE_INVALID'
  | 'APP_UPDATE_FAILED'
  | 'STALE_REVISION'
  | 'CANCELLED'
  | 'UNKNOWN';

export type DesktopErrorAction =
  | 'chooseSource'
  | 'openPlugins'
  | 'pickLocalFile'
  | 'grantPermission';

export interface DesktopError {
  code: DesktopErrorCode;
  message: string;
  retryable: boolean;
  traceId?: string;
  action?: DesktopErrorAction;
  targetId?: string;
}

export type Result<T> = { ok: true; data: T } | { ok: false; error: DesktopError };

export interface ArtworkRef {
  kind: 'asset' | 'remote' | 'local';
  url: string;
}

export interface TrackSummary {
  key: TrackKey;
  id: string;
  title: string;
  artists: string[];
  artistText: string;
  album?: string;
  genres?: string[];
  durationMs: number | null;
  artwork: ArtworkRef;
  qualities?: Quality[];
  qualityBadge?: string;
  providerId?: string;
  providerName?: string;
  providerIds?: string[];
  localFileMissing?: boolean;
  localDisplayPath?: string;
  localRootId?: string;
  sizeLabel?: string;
  srLabel?: string;
  audioSpecs?: AudioSpecs;
  downloaded?: boolean;
  cached?: boolean;
  playedAtLabel?: string;
  seekableHint?: boolean;
  unseekableReason?: string;
}

export interface AudioSpecs {
  sizeBytes: number;
  format: string;
  container?: string;
  codec?: string;
  sampleRate?: number;
  bitsPerSample?: number;
  bitrate?: number;
  channels?: number;
}

export interface PlayerSnapshot {
  revision: number;
  playId: string | null;
  track: TrackSummary | null;
  status: PlayStatus;
  mode: PlayMode;
  positionMs: number;
  durationMs: number | null;
  seekable: boolean;
  unseekableReason?: string;
  volume: number;
  muted: boolean;
  quality: Quality | null;
  queueRevision: number;
  error: DesktopError | null;
}

export interface PlaybackPositionEvent {
  playId: string | null;
  positionSeq: number;
  positionMs: number;
  durationMs: number | null;
  seekable: boolean;
}

export interface QueueItem {
  queueItemId: string;
  track: TrackSummary;
}

export interface QueueSnapshot {
  revision: number;
  current: QueueItem | null;
  upcoming: QueueItem[];
  historyCount: number;
}

export interface LyricWord {
  startMs: number;
  endMs: number;
  text: string;
}

export interface LyricLine {
  startMs: number;
  endMs?: number;
  text: string;
  translation?: string;
  words?: LyricWord[];
}

export interface LyricTimeline {
  playId: string | null;
  trackId: string | null;
  source: 'manual' | 'lrc' | 'embedded' | 'provider' | 'none';
  offsetMs: number;
  lines: LyricLine[];
}

export interface PlaylistSummary {
  id: string;
  name: string;
  subtitle: string;
  description: string;
  curator: string;
  artwork: ArtworkRef;
  artworkTrackId?: string;
  customArtwork?: boolean;
  trackIds: string[];
  trackCount: number;
  systemFavorites?: boolean;
  custom?: boolean;
  createdAtMs?: number;
  categoryTags?: string[];
  providerId?: string;
}

export interface PlaylistPatch {
  name?: string;
  description?: string;
  /** A host-issued preview token, or null to restore automatic artwork. */
  coverToken?: string | null;
}

export interface PlaylistCoverDraft {
  token: string;
  artwork: ArtworkRef;
}

export interface PlaylistBatchResult {
  playlist: PlaylistSummary;
  changed: number;
  skipped: number;
}

export interface PlaylistDetail {
  playlist: PlaylistSummary;
  tracks: TrackSummary[];
  nextCursor?: string | null;
}

export interface RankPreviewTrack {
  id: string;
  title: string;
  artistText: string;
}

export interface RankSummary {
  id: string;
  name: string;
  playlistId: string;
  artwork: ArtworkRef;
  previewTracks: RankPreviewTrack[];
  group?: string;
}

export interface DiscoverPlaylistCategory {
  id: string;
  name: string;
  group?: string;
  hot?: boolean;
}

export interface EditorialCardDTO {
  id: string;
  kicker: string;
  title: string;
  caption: string;
  artwork: ArtworkRef;
  playlistId: string;
  shuffle?: boolean;
  openDetail?: boolean;
}

export type HomeActionDTO =
  | { type: 'openPlaylist'; playlistId: string }
  | { type: 'playPlaylist'; playlistId: string; shuffle?: boolean }
  | { type: 'playTrack'; key: TrackKey }
  | { type: 'openPage'; pageId: string; selection?: string };

export interface HomeFilterDTO {
  label: string;
  options: Array<{ id: string; label: string; show: string[] }>;
}

export type HomeNodeDTO =
  | { type: 'group'; id: string; layout: 'stack' | 'row' | 'grid'; columns?: number; children: HomeNodeDTO[]; filter?: HomeFilterDTO; presentation?: 'artwork-card' | 'artwork-header' }
  | { type: 'section'; id: string; title?: string; subtitle?: string; link?: { label: string; action: HomeActionDTO }; children: HomeNodeDTO[] }
  | { type: 'text'; id: string; text: string; tone: 'default' | 'muted' | 'accent'; size: 'small' | 'medium' | 'large' }
  | { type: 'spacer'; id: string; size: 'small' | 'medium' | 'large' }
  | { type: 'image'; id: string; artwork: ArtworkRef; alt: string; ratio: 'square' | 'wide' | 'portrait'; action?: HomeActionDTO; shape?: 'circle' }
  | { type: 'track'; id: string; track: TrackSummary; style: 'row' | 'card' }
  | { type: 'playlist'; id: string; playlist: PlaylistSummary; style: 'cover' | 'feature' | 'preview'; previewTracks: RankPreviewTrack[] }
  | { type: 'feed'; id: string; pageId: string; selection?: string; label?: string }
  | { type: 'choices'; id: string; label: string; selected: string; shortcuts: number; options: HomeChoiceDTO[] }
  | { type: 'button'; id: string; label: string; action: HomeActionDTO };

export interface HomeChoiceDTO {
  id: string;
  label: string;
  group?: string;
  action: Extract<HomeActionDTO, { type: 'openPage' }>;
}

export interface HomeRoute {
  pluginId: string;
  providerKey: string;
  pageId: string;
  selection?: string;
}

export interface HomePageDTO {
  title?: string;
  nodes: HomeNodeDTO[];
  nextCursor: string | null;
}

export interface DiscoverSnapshot {
  section: DiscoverSection;
  scope: CatalogScope;
  hasActiveCatalogs: boolean;
  sectionSupported: boolean;
  editorials: EditorialCardDTO[];
  playlists: PlaylistSummary[];
  playlistCategories?: DiscoverPlaylistCategory[];
  ranks: RankSummary[];
  tracks: TrackSummary[];
  partialErrors: Array<{ pluginId: string; pluginName: string; error: DesktopError }>;
}

export interface ProviderSearchStatus {
  pluginId: string;
  pluginName: string;
  status: 'loading' | 'ready' | 'empty' | 'error';
  resultCount: number;
  error?: DesktopError;
}

export interface CatalogSearchState {
  requestId: string;
  query: string;
  scope: CatalogScope;
  providers: ProviderSearchStatus[];
  items: TrackSummary[];
  hasMore: boolean;
  nextCursor: string | null;
  finished: boolean;
  partialError?: DesktopError | null;
}

export interface PlayHistoryEntry {
  playId: string;
  track: TrackSummary;
  playedAtMs: number;
  playedAtLabel: string;
}

export interface LibraryRootDTO {
  rootId: string;
  displayName: string;
  trackCount: number;
  addedAt: string;
}

export interface LocalScanProgress {
  active: boolean;
  rootName?: string;
  scanned: number;
  total: number;
}

export interface LocalLibrarySnapshot {
  roots: LibraryRootDTO[];
  tracks: TrackSummary[];
  scanJob: LocalScanProgress | null;
}

export interface LibrarySnapshot {
  favoriteTrackIds: string[];
  playlists: PlaylistSummary[];
  recentHistory: PlayHistoryEntry[];
  local: LocalLibrarySnapshot;
}

export type PluginKind = 'catalog' | 'lyrics' | 'tool' | 'sync' | 'source';
export type PluginRunState =
  | 'notInstalled'
  | 'installedDisabled'
  | 'starting'
  | 'ready'
  | 'stopping'
  | 'faulted'
  | 'invalid';

export interface PluginPermissionGrant {
  key: string;
  name: string;
  required: boolean;
  origins: string[];
  reason: string;
  granted: boolean;
  isNewInCandidate?: boolean;
}

export type PluginCustomUi =
  | { kind: 'html'; html: string }
  | { kind: 'url'; url: string };

export interface PluginDTO {
  id: string;
  name: string;
  short: string;
  icon?: string;
  customUi?: PluginCustomUi;
  publisherId: string;
  publisherName: string;
  repoId: string;
  official: boolean;
  kind: PluginKind;
  version: string;
  previousVersion?: string;
  candidateVersion?: string;
  storeVersion?: string;
  hasUpdate: boolean;
  installed: boolean;
  desiredEnabled: boolean;
  state: PluginRunState;
  installSource: 'store' | 'localSigned' | 'localUnsigned';
  artifactSha256: string;
  apiVersion: number;
  minAppVersion: string;
  discoverSections?: DiscoverSection[];
  homeProviders?: string[];
  platforms?: string[];
  tags: string[];
  description: string;
  permissions: PluginPermissionGrant[];
  lastError?: DesktopError | null;
  traceId?: string;
  rollbackAvailable?: boolean;
  supportedInV1: boolean;
}

export interface PluginRepoDTO {
  id: string;
  name: string;
  url: string;
  official: boolean;
  lastSync: string;
  enabled: boolean;
  pluginCount: number;
  lastError?: string | null;
}

export interface PluginImportPreflight {
  operationId: string;
  fileKind: 'nmp' | 'lx_js' | 'ceru_unsupported' | 'unknown';
  fileName: string;
  plugin?: PluginDTO;
  sourceDraft?: {
    name: string;
    version: string;
    author: string;
    description: string;
    scriptDigest: string;
    pendingOrigins: string[];
    platforms: string[];
    qualities: Quality[];
  };
  warning?: string;
  error?: DesktopError;
}

export interface PluginsSnapshot {
  plugins: PluginDTO[];
  repos: PluginRepoDTO[];
  store?: PluginDTO[];
}

export interface MusicSourceTestResult {
  status: 'handshake_ok' | 'sample_ok' | 'failed';
  latencyMs: number;
  message: string;
  testedAt: string;
}

export interface MusicSourceUpdateAlert {
  log: string;
  updateUrl?: string;
  receivedAt: string;
}

export interface MusicSourceDTO {
  id: string;
  name: string;
  short: string;
  protocol: 'lx' | 'ceru';
  supportedInV1: boolean;
  version: string;
  author: string;
  description: string;
  originType: 'file' | 'url' | 'builtin' | 'plugin';
  sourceUrl?: string;
  scriptDigest: string;
  pluginId?: string;
  pluginState?: PluginRunState;
  /** Whether the user has enabled this source. */
  active: boolean;
  handshakeStatus: 'untested' | 'ready' | 'needsPermission' | 'failed';
  pendingOrigins: string[];
  approvedOrigins: string[];
  platforms: string[];
  qualities: Quality[];
  lastTest?: MusicSourceTestResult;
  updateAlert?: MusicSourceUpdateAlert;
}

export interface SourcesSnapshot {
  sources: MusicSourceDTO[];
  /** Enabled sources in descending playback priority. */
  activeSourceIds: string[];
  /** The first enabled source, retained for older readers. */
  activeSourceId: string | null;
  sourceEpoch: number;
  lxImporter?: { pluginId: string; state: PluginRunState; importOnly: boolean };
  protocolMatrix: {
    lxV2: 'supported';
    ceruV3: 'planned' | 'resolveOnly';
  };
}

export interface ShortcutBinding {
  id: string;
  name: string;
  desc: string;
  keys: string;
  conflict?: boolean;
}

export type ThemeMode = 'light' | 'dark' | 'auto';
export type OsStyle = 'macos' | 'windows';
export type GlassLevel = 'soft' | 'standard' | 'clear';
export type DesktopLyricStyle = 'glass' | 'float' | 'compact';
export type DesktopLyricAlign = 'left' | 'center' | 'right';
export type DesktopLyricSubMode = 'trans' | 'next' | 'none';

export interface AudioOutputDevice { id: string; label: string }
export interface AudioOutputSnapshot {
  devices: AudioOutputDevice[];
  activeDeviceId: string;
  ready: boolean;
  canSelect: boolean;
  error?: string;
}
export interface DlnaSnapshot {
  devices: Array<{ id: string; name: string; address: string }>;
  scanning: boolean;
  selected: string | null;
  error?: string;
}

export interface DownloadTask {
  id: string;
  track: TrackSummary;
  quality: Quality;
  requestedQuality: Quality;
  receivedBytes: number;
  totalBytes: number | null;
  status: 'queued' | 'downloading' | 'completed' | 'cancelled' | 'failed';
  message?: string;
}
export interface StorageSnapshot {
  cacheBytes: number;
  inactiveCacheBytes?: number;
  pendingCacheBytes?: number;
  artworkCacheBytes?: number;
  cacheError?: string;
  cacheDir: string;
  downloadDir: string;
  cached: TrackSummary[];
  downloads: DownloadTask[];
}

export interface DesktopSettings extends AudioEffectsSettings, NetworkSettings, AiSettings, CloudSettings {
  themeMode: ThemeMode;
  accentIdx: number;
  osStyle: OsStyle;
  glassLevel: GlassLevel;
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
  prefQuality: Quality;
  crossfade: boolean;
  outputDevice: string;
  abDeviceA: string;
  abDeviceB: string;
  abActive: 'A' | 'B';
  cacheDir: string;
  downloadDir: string;
  cacheMaxGb: number;
  cacheQualityCap: Quality;
  autoCache: boolean;
  fileNameTpl: string;
  tagBasic: boolean;
  tagCover: boolean;
  tagLyrics: boolean;
  downloadLyricFile: boolean;
  lyricExportFormat: LyricExportFormat;
  lyricExtMode: 'follow' | 'custom';
  lyricCustomExt: string;
  lyricOffsetMs: number;
  lrcFonts: string[];
  lrcSize: number;
  lrcWeight: string;
  lrcColor: string;
  lrcShadow: string;
  lrcAnim: boolean;
  lrcWordByWord: boolean;
  lrcStatusBar: boolean;
  lrcAlign: DesktopLyricAlign;
  lrcMaskOn: boolean;
  lrcMaskColor: string;
  lrcShowTrans: boolean;
  lrcDoubleLine: boolean;
  lrcAlwaysSongInfo: boolean;
  dlStyle: DesktopLyricStyle;
  dlSubMode: DesktopLyricSubMode;
  dlFontSize: number;
  dlBgAlpha?: number;
  dlAlign: DesktopLyricAlign;
  dlUseCustomStyle: boolean;
  globalKeysEnabled: boolean;
  globalShortcuts: ShortcutBinding[];
  minimizeToTray: boolean;
  pagePreload: boolean;
  hdMediaCover: boolean;
}

export interface AppCapabilities {
  downloads: boolean;
  cloudSync: boolean;
  together: boolean;
  recognize: boolean;
  aiAssistant: boolean;
  proEq: boolean;
  dlna: boolean;
  customBg: boolean;
  networkProxy: boolean;
  ceruSourceProtocol: boolean;
}

export type MiniPlayerMode = 'compact' | 'artwork' | 'expanded';
export type MiniResizeEdge = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

export interface WindowStateSnapshot {
  role: WindowRole;
  miniMode: boolean;
  miniAlwaysOnTop?: boolean;
  desktopLyricVisible: boolean;
  desktopLyricLocked: boolean;
  isElectron: boolean;
  platform?: 'macos' | 'windows' | 'other';
}

export interface BootstrapSnapshot {
  role: WindowRole;
  capabilities: AppCapabilities;
  windowState: WindowStateSnapshot;
  player: PlayerSnapshot;
  queue: QueueSnapshot;
  library: LibrarySnapshot;
  plugins: PluginsSnapshot;
  sources: SourcesSnapshot;
  settings: DesktopSettings;
  lyrics: LyricTimeline;
}
