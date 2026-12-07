export const AUDIO_COMMAND = 'nora:audio-command';
export const AUDIO_EVENT = 'nora:audio-event';

export type AudioCommand =
  | { type: 'load'; generation: number; playId: string; mediaUrl: string; positionMs: number; title: string; artist: string }
  | { type: 'play' | 'pause' | 'unload'; generation: number }
  | { type: 'seek'; generation: number; positionMs: number }
  | { type: 'volume'; generation: number; volume: number; muted: boolean };

export type MediaAction = 'play' | 'pause' | 'next' | 'previous' | 'seek';
export type AudioEvent =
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
  if (event.type === 'action') return ['play', 'pause', 'next', 'previous', 'seek'].includes(String(event.action));
  return ['loaded', 'playing', 'paused', 'waiting', 'position', 'ended', 'error'].includes(String(event.type))
    && Number.isSafeInteger(event.generation) && typeof event.playId === 'string'
    && Number.isSafeInteger(event.positionMs) && (event.durationMs === null || Number.isSafeInteger(event.durationMs))
    && typeof event.seekable === 'boolean';
}
