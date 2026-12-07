import type { AudioBridge, AudioCommand, AudioEvent, MediaAction } from '../main/contracts/audio';

declare global {
  interface Window { noraAudio: AudioBridge }
}

const bridge = window.noraAudio;
const audio = new Audio();
audio.preload = 'auto';
let load: Extract<AudioCommand, { type: 'load' }> | undefined;
let listen: AbortController | undefined;
let metadataReady = false;
let pendingPosition: number | undefined;
let lastSent = 0;

type StateEvent = Exclude<AudioEvent, { type: 'ready' } | { type: 'action' }>['type'];
function report(type: StateEvent): void {
  if (!load || audio.currentSrc !== load.mediaUrl) return;
  const durationMs = Number.isFinite(audio.duration) ? Math.round(audio.duration * 1000) : null;
  const positionMs = Number.isFinite(audio.currentTime) ? Math.round(audio.currentTime * 1000) : 0;
  bridge.send({
    type, generation: load.generation, playId: load.playId, durationMs, positionMs,
    seekable: audio.seekable.length > 0 && durationMs !== null,
  });
  if (navigator.mediaSession && durationMs && durationMs > 0) {
    navigator.mediaSession.setPositionState({
      duration: durationMs / 1000,
      playbackRate: 1,
      position: Math.min(durationMs, positionMs) / 1000,
    });
  }
}

function setSessionStatus(status: MediaSessionPlaybackState): void {
  if (navigator.mediaSession) navigator.mediaSession.playbackState = status;
}

function unload(): void {
  listen?.abort();
  load = undefined;
  metadataReady = false;
  pendingPosition = undefined;
  audio.pause();
  audio.removeAttribute('src');
  audio.load();
  if (navigator.mediaSession) {
    navigator.mediaSession.metadata = null;
    navigator.mediaSession.setPositionState();
  }
  setSessionStatus('none');
}

function loadTrack(command: Extract<AudioCommand, { type: 'load' }>): void {
  unload();
  load = command;
  lastSent = 0;
  pendingPosition = command.positionMs;
  listen = new AbortController();
  const options = { signal: listen.signal };
  const seek = (positionMs: number) => {
    if (positionMs && Number.isFinite(audio.duration)) audio.currentTime = Math.min(audio.duration, positionMs / 1000);
  };
  audio.addEventListener('loadedmetadata', () => {
    if (audio.currentSrc !== command.mediaUrl) return;
    seek(pendingPosition ?? 0);
    pendingPosition = undefined;
    metadataReady = true;
  }, options);
  audio.addEventListener('canplay', () => {
    if (metadataReady && audio.currentSrc === command.mediaUrl) report('loaded');
  }, options);
  audio.addEventListener('playing', () => {
    setSessionStatus('playing');
    report('playing');
  }, options);
  audio.addEventListener('pause', () => {
    setSessionStatus('paused');
    report('paused');
  }, options);
  audio.addEventListener('waiting', () => report('waiting'), options);
  audio.addEventListener('seeked', () => report('position'), options);
  audio.addEventListener('durationchange', () => report('position'), options);
  audio.addEventListener('ended', () => report('ended'), options);
  audio.addEventListener('error', () => report('error'), options);
  audio.addEventListener('timeupdate', () => {
    const now = performance.now();
    if (now - lastSent < 250) return;
    lastSent = now;
    report('position');
  }, options);
  if (navigator.mediaSession) {
    navigator.mediaSession.metadata = new MediaMetadata({ title: command.title, artist: command.artist });
  }
  audio.src = command.mediaUrl;
  audio.load();
}

bridge.listen((command) => {
  if (command.type === 'load') return loadTrack(command);
  if (command.type === 'volume') {
    audio.volume = command.volume / 100;
    audio.muted = command.muted;
    return;
  }
  if (command.generation !== load?.generation) return;
  switch (command.type) {
    case 'play':
      void audio.play().catch(() => {
        if (load?.generation === command.generation) report('error');
      });
      break;
    case 'pause': audio.pause(); break;
    case 'unload': unload(); break;
    case 'seek':
      if (!metadataReady) pendingPosition = command.positionMs;
      else audio.currentTime = command.positionMs / 1000;
      break;
  }
});

const mediaActions: Array<[MediaSessionAction, MediaAction]> = [
  ['play', 'play'], ['pause', 'pause'], ['nexttrack', 'next'], ['previoustrack', 'previous'],
  ['seekto', 'seek'], ['seekbackward', 'seek'], ['seekforward', 'seek'],
];
for (const [event, action] of mediaActions) {
  try {
    navigator.mediaSession?.setActionHandler(event, (details) => {
      let positionMs: number | undefined;
      if (action === 'seek') {
        const offset = details.seekOffset ?? 5;
        const direction = event === 'seekforward' ? 1 : -1;
        positionMs = Math.max(0, Math.round((details.seekTime ?? audio.currentTime + direction * offset) * 1000));
      }
      bridge.send({ type: 'action', action, positionMs });
    });
  } catch {
    // Action support depends on the platform media session.
  }
}
bridge.send({ type: 'ready' });
