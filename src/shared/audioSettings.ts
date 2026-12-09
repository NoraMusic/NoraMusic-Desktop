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

export interface AudioEffectsSettings {
  proEqOn: boolean;
  proEqPreset: string;
  proEqVals: number[];
  customEqPresets: Record<string, number[]>;
  fpEqPreset: string;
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
}

export const DEFAULT_FX: Pick<AudioEffectsSettings, 'fxBassOn' | 'fxBassGain' | 'fxBassLevel' | 'fxSurroundOn' | 'fxSurroundRoom' | 'fxBalanceOn' | 'fxBalanceVal' | 'fxLoudnessOn' | 'fxLoudnessLevel'> = {
  fxBassOn: false, fxBassGain: 35, fxBassLevel: '轻度', fxSurroundOn: false, fxSurroundRoom: '关闭',
  fxBalanceOn: true, fxBalanceVal: 0, fxLoudnessOn: false, fxLoudnessLevel: '标准',
};

export const DEFAULT_AUDIO_SETTINGS = {
  ...DEFAULT_FX,
  proEqOn: false,
  proEqPreset: 'Flat (原声)',
  proEqVals: Array<number>(10).fill(0),
  customEqPresets: {} as Record<string, number[]>,
  fpEqPreset: '默认',
  visBounceLyric: true,
  visBgMotion: true,
  visAudioSpectrum: true,
  outputDevice: '',
  abDeviceA: '',
  abDeviceB: '',
  abActive: 'A' as 'A' | 'B',
};

export function validEqValues(input: unknown): input is number[] {
  return Array.isArray(input) && input.length === 10 && input.every((n) => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) <= 12);
}

export const EQ_FREQUENCIES = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000] as const;
export const SWITCH_FADE_SECONDS = 0.24;
