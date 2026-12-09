import type { AudioEffectsSettings } from '../../shared/audioSettings';
import type { AudioOutputDevice } from '../../shared';

export const AUDIO_COMMAND = 'nora:audio-command';
export const AUDIO_EVENT = 'nora:audio-event';

export type AudioCommand =
  | { type: 'load'; generation: number; playId: string; mediaUrl: string; positionMs: number; title: string; artist: string; album?: string; artwork?: string }
  | { type: 'artwork'; artwork?: string }
  | { type: 'play' | 'pause'; generation: number }
  | { type: 'unload'; generation: number; fade?: boolean }
  | { type: 'effects'; settings: AudioEffectsSettings; crossfade: boolean; hasNext: boolean }
  | { type: 'spectrum'; active: boolean }
  | { type: 'setOutput' | 'testOutput'; requestId: string; deviceId: string }
  | { type: 'seek'; generation: number; positionMs: number }
  | { type: 'volume'; generation: number; volume: number; muted: boolean };

export type MediaAction = 'play' | 'pause' | 'next' | 'previous' | 'seek';
export type AudioDeviceEvent =
  | { type: 'outputs'; devices: AudioOutputDevice[]; canSelect: boolean; error?: string }
  | { type: 'outputResult'; requestId: string; ok: boolean; error?: string }
  | { type: 'spectrum'; bins: number[] };

export type AudioEvent = AudioDeviceEvent
  | { type: 'ready' }
  | { type: 'action'; action: MediaAction; positionMs?: number }
  | {
    type: 'loaded' | 'playing' | 'paused' | 'waiting' | 'position' | 'ended' | 'error';
    generation: number;
    playId: string;
    durationMs: number | null;
    positionMs: number;
    seekable: boolean;
  };

export interface AudioBridge {
  send(event: AudioEvent): void;
  listen(listener: (command: AudioCommand) => void): void;
}

export function isAudioEvent(data: unknown): data is AudioEvent {
  if (!data || typeof data !== 'object') return false;
  const event = data as Record<string, unknown>;
  if (event.type === 'ready') return true;
  if (event.type === 'outputs') return typeof event.canSelect === 'boolean' && optionalError(event.error)
    && Array.isArray(event.devices) && event.devices.length <= 64 && event.devices.every((device) => device &&
      typeof device.id === 'string' && device.id.length <= 256 && typeof device.label === 'string' && device.label.length <= 256);
  if (event.type === 'outputResult') return typeof event.requestId === 'string' && event.requestId.length <= 64 && typeof event.ok === 'boolean' && optionalError(event.error);
  if (event.type === 'spectrum') return Array.isArray(event.bins) && event.bins.length === 32 && event.bins.every((value) => Number.isInteger(value) && value >= 0 && value <= 255);
  if (event.type === 'action') return ['play', 'pause', 'next', 'previous', 'seek'].includes(String(event.action));
  return ['loaded', 'playing', 'paused', 'waiting', 'position', 'ended', 'error'].includes(String(event.type))
    && Number.isSafeInteger(event.generation) && typeof event.playId === 'string'
    && Number.isSafeInteger(event.positionMs) && (event.durationMs === null || Number.isSafeInteger(event.durationMs))
    && typeof event.seekable === 'boolean';
}

function optionalError(value: unknown): boolean { return value === undefined || typeof value === 'string' && value.length <= 240; }
