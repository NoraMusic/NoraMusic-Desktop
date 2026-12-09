export const BACKGROUND_PRESETS = [
  { src: '/assets/desktop/cover-3.jpg', name: '静谧雪山' },
  { src: '/assets/desktop/cover-1.jpg', name: '晚霞山谷' },
  { src: '/assets/desktop/cover-2.jpg', name: '海岸公路' },
  { src: '/assets/desktop/cover-4.jpg', name: '现场舞台' },
] as const;

export const DEFAULT_BACKGROUND = {
  bgEnabled: false,
  bgSrc: BACKGROUND_PRESETS[0].src as string,
  bgFileName: BACKGROUND_PRESETS[0].name as string,
  bgIsVideo: false,
  bgOpacity: 38,
  bgBlur: 12,
  bgBrightness: 85,
  bgSbBlur: 14,
  bgSbOpacity: 45,
  bgSbColor: '',
};

export const DEFAULT_LYRIC_BEHAVIOR = { lrcAnim: true, lrcWordByWord: true, lrcStatusBar: false };
