import type { Quality } from './dto';

export type LyricExportFormat = 'lrc' | 'spl' | 'ttml' | 'lyl';
export const LYRIC_FORMATS: Array<{ value: LyricExportFormat; label: string }> = [
  { value: 'spl', label: '逐字歌词（SPL）' }, { value: 'lrc', label: '逐行歌词（LRC）' },
  { value: 'ttml', label: 'TTML' }, { value: 'lyl', label: 'Lyricify Lines（LYL）' },
];
export const QUALITY_CHOICES: Array<{ value: Quality; label: string; spec: string }> = [
  { value: 'flac24bit', label: 'Hi-Res 母带', spec: '24-bit 无损母带' },
  { value: 'flac', label: 'FLAC 无损', spec: '16-bit CD 级无损' },
  { value: '320k', label: '320k 极高', spec: '320 kbps · 音质体积均衡' },
  { value: '128k', label: '128k 标准', spec: '128 kbps · 节省空间' },
];
export const QUALITY_ORDER: readonly Quality[] = ['128k', '320k', 'flac', 'flac24bit'];
export const GIB = 1024 ** 3;
export const DEFAULT_STORAGE_SETTINGS = {
  cacheDir: '', downloadDir: '', cacheMaxGb: 15, cacheQualityCap: 'flac' as Quality, autoCache: true,
  fileNameTpl: '%t - %s', tagBasic: true, tagCover: true, tagLyrics: true, downloadLyricFile: false,
  lyricExportFormat: 'spl' as LyricExportFormat, lyricExtMode: 'follow' as 'follow' | 'custom', lyricCustomExt: '.lrc',
};
