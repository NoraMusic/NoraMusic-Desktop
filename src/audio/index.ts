import { SWITCH_FADE_SECONDS } from '../shared/audioSettings';
import { AudioEffects, canSelectOutput, testStereo } from './effects';
import type { AudioBridge, AudioCommand, AudioDeviceEvent, AudioEvent, MediaAction } from '../main/contracts/audio';

declare global {
  interface Window { noraAudio: AudioBridge }
}

const bridge = window.noraAudio;
const audio = new Audio();
audio.preload = 'auto';
audio.crossOrigin = 'anonymous';
const effects = new AudioEffects(audio);
let crossfade = false;
let hasNext = false;
let hasStarted = false;
let spectrumTimer: ReturnType<typeof setInterval> | undefined;
let fadeTimer: ReturnType<typeof setInterval> | undefined;
let stopTimer: ReturnType<typeof setTimeout> | undefined;
let nextLoad: Extract<AudioCommand, { type: 'load' }> | undefined;
let selectedSink = '';
let load: Extract<AudioCommand, { type: 'load' }> | undefined;
let listen: AbortController | undefined;
let metadataReady = false;
let pendingPosition: number | undefined;
let lastSent = 0;

type StateEvent = Exclude<AudioEvent, AudioDeviceEvent | { type: 'ready' } | { type: 'action' }>['type'];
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
  if (fadeTimer) clearInterval(fadeTimer);
  fadeTimer = undefined;
  hasStarted = false;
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
    if (!hasStarted) effects.fadeIn(crossfade);
    hasStarted = true;
    watchFade();
    report('playing');
  }, options);
  audio.addEventListener('pause', () => {
    setSessionStatus('paused');
    watchFade();
    report('paused');
  }, options);
  audio.addEventListener('waiting', () => report('waiting'), options);
  audio.addEventListener('seeked', () => { effects.fadeIn(false); report('position'); }, options);
  audio.addEventListener('durationchange', () => report('position'), options);
  audio.addEventListener('ended', () => report('ended'), options);
  audio.addEventListener('error', () => report('error'), options);
  audio.addEventListener('timeupdate', () => {
    const now = performance.now();
    if (now - lastSent < 250) return;
    lastSent = now;
    report('position');
  }, options);
  updateMetadata(command);
  audio.src = command.mediaUrl;
  audio.load();
}

function updateMetadata(track: Extract<AudioCommand, { type: 'load' }>): void {
  if (navigator.mediaSession) {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: track.title, artist: track.artist, album: track.album ?? '',
      artwork: track.artwork ? [{ src: track.artwork }] : [],
    });
  }
}

function watchFade(): void {
  if (fadeTimer) clearInterval(fadeTimer);
  fadeTimer = undefined;
  if (!crossfade || !hasNext || audio.paused) return;
  fadeTimer = setInterval(() => {
    const remaining = audio.duration - audio.currentTime;
    if (remaining > 0 && remaining <= SWITCH_FADE_SECONDS + 0.07) effects.fadeOut(remaining);
  }, 60);
}

function spectrum(active: boolean): void {
  if (spectrumTimer) clearInterval(spectrumTimer);
  spectrumTimer = undefined;
  if (!active) return;
  const data = new Uint8Array(effects.analyser.frequencyBinCount);
  const bins = Array<number>(32).fill(0);
  spectrumTimer = setInterval(() => {
    effects.analyser.getByteFrequencyData(data);
    for (let i = 0; i < bins.length; i++) {
      const start = Math.floor(1.22 ** i);
      const end = Math.min(data.length, Math.max(start + 1, Math.floor(1.22 ** (i + 1))));
      let value = 0;
      for (let j = start; j < end; j++) value = Math.max(value, data[j] ?? 0);
      bins[i] = value;
    }
    bridge.send({ type: 'spectrum', bins: [...bins] });
  }, 67);
}

async function updateOutputs(): Promise<void> {
  const canSelect = canSelectOutput();
  try {
    const devices = (await navigator.mediaDevices.enumerateDevices()).filter((device) => device.kind === 'audiooutput');
    bridge.send({ type: 'outputs', devices: devices.slice(0, 64).map((device) => ({ id: device.deviceId, label: device.label.slice(0, 256) })), canSelect });
  } catch {
    bridge.send({ type: 'outputs', devices: [], canSelect: false, error: '无法读取音频设备。可在系统设置中修改默认输出。' });
  }
}

async function output(command: Extract<AudioCommand, { type: 'setOutput' | 'testOutput' }>): Promise<void> {
  try {
    if (command.type === 'testOutput') await testStereo(command.deviceId);
    else {
      await effects.select(command.deviceId);
      selectedSink = command.deviceId;
    }
    bridge.send({ type: 'outputResult', requestId: command.requestId, ok: true });
  } catch (error) {
    if (command.type === 'setOutput') await effects.select(selectedSink).catch(() => effects.select('').catch(() => {}));
    const category = error instanceof Error ? error.name : '';
    const message = category === 'NotFoundError' ? '指定的音频设备已断开。'
      : category === 'NotAllowedError' ? '系统未允许访问该音频输出设备。' : '无法使用指定设备，请在系统设置中检查输出。';
    bridge.send({ type: 'outputResult', requestId: command.requestId, ok: false, error: message });
  }
}

bridge.listen((command) => {
  switch (command.type) {
    case 'artwork': if (load) updateMetadata({ ...load, artwork: command.artwork }); return;
    case 'effects': {
      effects.apply(command.settings);
      if ((crossfade && !command.crossfade) || (hasNext && !command.hasNext)) effects.fadeIn(false);
      if (crossfade !== command.crossfade || hasNext !== command.hasNext) {
        crossfade = command.crossfade;
        hasNext = command.hasNext;
        watchFade();
      }
      return;
    }
    case 'spectrum': spectrum(command.active); return;
    case 'setOutput': case 'testOutput': void output(command); return;
    case 'load': if (stopTimer) nextLoad = command; else loadTrack(command); return;
    case 'volume': effects.volume(command.volume, command.muted); return;
  }
  if (command.generation === nextLoad?.generation && command.type === 'unload') {
    nextLoad = undefined;
    return;
  }
  if (command.generation !== load?.generation) return;
  switch (command.type) {
    case 'play':
      void effects.context.resume().then(() => audio.play()).catch(() => {
        if (load?.generation === command.generation) report('error');
      });
      break;
    case 'pause': audio.pause(); effects.fadeIn(false); break;
    case 'unload':
      if (command.fade && !audio.paused && !audio.ended) {
        effects.fadeOut();
        stopTimer = setTimeout(() => {
          stopTimer = undefined;
          const next = nextLoad;
          nextLoad = undefined;
          if (next) loadTrack(next);
          else unload();
        }, (SWITCH_FADE_SECONDS + 0.02) * 1000);
      } else unload();
      break;
    case 'seek':
      if (!metadataReady) pendingPosition = command.positionMs;
      else audio.currentTime = command.positionMs / 1000;
      break;
  }
});

navigator.mediaDevices?.addEventListener('devicechange', () => void updateOutputs());
void updateOutputs();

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
