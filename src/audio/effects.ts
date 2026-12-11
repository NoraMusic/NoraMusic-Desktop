import { EQ_FREQUENCIES, SWITCH_FADE_SECONDS, type AudioEffectsSettings } from '../shared/audioSettings';

type SinkContext = AudioContext & { setSinkId?(id: string): Promise<void> };
type SinkElement = HTMLAudioElement & { setSinkId?(id: string): Promise<void> };

export class AudioEffects {
  readonly context: SinkContext = new AudioContext();
  readonly analyser = this.context.createAnalyser();
  private readonly main = this.context.createGain();
  private readonly envelope = this.context.createGain();
  private readonly equalizer = EQ_FREQUENCIES.map((frequency) => {
    const filter = this.context.createBiquadFilter();
    filter.type = 'peaking';
    filter.frequency.value = Math.min(frequency, this.context.sampleRate * 0.45);
    filter.Q.value = Math.SQRT1_2;
    return filter;
  });
  private readonly bass = this.context.createBiquadFilter();
  private readonly dry = this.context.createGain();
  private readonly wet = this.context.createGain();
  private readonly reverb = this.context.createConvolver();
  private readonly widen = this.context.createGain();
  private readonly widenSplit = this.context.createChannelSplitter(2);
  private readonly widenMerge = this.context.createChannelMerger(2);
  private readonly widenDelay = [0, 1].map(() => this.context.createDelay(0.05));
  private readonly widenCross = [0, 1].map(() => this.context.createGain());
  private readonly pan = this.context.createStereoPanner();
  private readonly compressor = this.context.createDynamicsCompressor();
  private readonly compensation = this.context.createGain();
  private readonly rooms = new Map<string, AudioBuffer>();
  private readonly bridgeSink = new Audio() as SinkElement;
  private bridgeDestination?: MediaStreamAudioDestinationNode;
  private fading = false;

  constructor(private readonly element: SinkElement) {
    this.analyser.fftSize = 2048;
    this.analyser.smoothingTimeConstant = 0.72;
    this.bass.type = 'lowshelf';
    this.bass.frequency.value = 105;
    this.wet.gain.value = 0;
    this.compressor.ratio.value = 1;
    this.widen.channelCount = 2;
    this.widen.channelCountMode = 'explicit';
    this.widen.channelInterpretation = 'speakers';
    this.widenDelay.forEach((delay) => { delay.delayTime.value = 0.012; });
    this.widenCross.forEach((gain) => { gain.gain.value = 0; });
    chain(this.context.createMediaElementSource(element), this.envelope, ...this.equalizer, this.bass, this.dry, this.widen);
    this.widen.connect(this.widenSplit);
    this.widenSplit.connect(this.widenMerge, 0, 0);
    this.widenSplit.connect(this.widenMerge, 1, 1);
    // Out-of-phase cross feed with a short delay widens the stereo image beyond the source material.
    this.widenSplit.connect(this.widenDelay[0], 1);
    this.widenDelay[0].connect(this.widenCross[0]);
    this.widenCross[0].connect(this.widenMerge, 0, 0);
    this.widenSplit.connect(this.widenDelay[1], 0);
    this.widenDelay[1].connect(this.widenCross[1]);
    this.widenCross[1].connect(this.widenMerge, 0, 1);
    chain(this.widenMerge, this.pan, this.compressor, this.compensation, this.analyser, this.main, this.context.destination);
    chain(this.bass, this.reverb, this.wet, this.widen);
  }

  async select(id: string): Promise<void> {
    if (this.context.setSinkId) {
      if (this.element.setSinkId) await this.element.setSinkId(id);
      await this.context.setSinkId(id);
      return;
    }
    if (!this.bridgeSink.setSinkId) {
      if (id) throw new Error('系统音频输出不支持指定设备。');
      return;
    }
    await this.bridgeSink.setSinkId(id);
    if (!this.bridgeDestination) {
      const bridge = this.context.createMediaStreamDestination();
      this.bridgeSink.srcObject = bridge.stream;
      try { await this.bridgeSink.play(); }
      catch (error) { this.bridgeSink.srcObject = null; throw error; }
      this.main.disconnect(this.context.destination);
      this.main.connect(bridge);
      this.bridgeDestination = bridge;
    }
  }

  apply(settings: AudioEffectsSettings): void {
    const time = this.context.currentTime;
    const set = (control: AudioParam, value: number) => control.setTargetAtTime(value, time, 0.02);
    this.equalizer.forEach((filter, i) => set(filter.gain, settings.proEqOn ? settings.proEqVals[i] : 0));
    const boost = { 轻度: 5, 中度: 9, 重度: 15 }[settings.fxBassLevel];
    set(this.bass.gain, settings.fxBassOn ? boost * settings.fxBassGain / 100 : 0);
    const room = settings.fxSurroundOn ? settings.fxSurroundRoom : '关闭';
    const length = { 关闭: 0, 小房间: 0.27, 中厅堂: 1.1, 大教堂: 2.7 }[room];
    if (length && !this.rooms.has(room)) this.rooms.set(room, this.impulse(length));
    const buffer = this.rooms.get(room);
    if (buffer && this.reverb.buffer !== buffer) this.reverb.buffer = buffer;
    const wet = { 关闭: 0, 小房间: 0.13, 中厅堂: 0.2, 大教堂: 0.29 }[room];
    const width = { 关闭: 0, 小房间: 0.16, 中厅堂: 0.22, 大教堂: 0.28 }[room];
    set(this.dry.gain, 1 - wet * 0.6);
    set(this.wet.gain, wet);
    set(this.widenCross[0].gain, -width);
    set(this.widenCross[1].gain, -width);
    set(this.pan.pan, settings.fxBalanceOn ? settings.fxBalanceVal / 100 : 0);
    const [threshold, ratio, makeUp] = settings.fxLoudnessOn
      ? { 轻度: [-14, 1.7, 1.8], 标准: [-21, 2.75, 3.4], 强力: [-28, 5, 5] }[settings.fxLoudnessLevel]
      : [0, 1, 0];
    set(this.compressor.threshold, threshold);
    set(this.compressor.ratio, ratio);
    const eqHeadroom = Math.max(settings.proEqOn ? Math.max(...settings.proEqVals, 0) : 0,
      settings.fxBassOn ? (boost * settings.fxBassGain / 100) : 0);
    set(this.compensation.gain, 10 ** ((makeUp - eqHeadroom * 0.75) / 20));
  }

  volume(volume: number, muted: boolean): void {
    this.main.gain.setTargetAtTime(muted ? 0 : volume / 100, this.context.currentTime, 0.012);
  }

  fadeIn(active: boolean): void {
    this.fading = false;
    const now = this.context.currentTime;
    this.envelope.gain.cancelScheduledValues(now);
    this.envelope.gain.setValueAtTime(active ? 0 : 1, now);
    if (active) this.envelope.gain.linearRampToValueAtTime(1, now + SWITCH_FADE_SECONDS);
  }

  fadeOut(length = SWITCH_FADE_SECONDS): void {
    if (this.fading) return;
    this.fading = true;
    const now = this.context.currentTime;
    const gain = this.envelope.gain;
    gain.cancelAndHoldAtTime(now);
    gain.linearRampToValueAtTime(0, now + length);
  }

  private impulse(duration: number): AudioBuffer {
    const samples = Math.ceil(duration * this.context.sampleRate);
    const buffer = this.context.createBuffer(2, samples, this.context.sampleRate);
    for (let channel = 0; channel < 2; channel++) {
      const data = buffer.getChannelData(channel);
      const preDelay = Math.round(this.context.sampleRate * (0.009 + channel * 0.003));
      for (let i = preDelay; i < samples; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / samples) ** 3.4;
    }
    return buffer;
  }
}

function chain(...nodes: AudioNode[]) {
  for (let i = 1; i < nodes.length; i++) nodes[i - 1].connect(nodes[i]);
}

export function canSelectOutput(): boolean {
  return typeof (AudioContext.prototype as SinkContext).setSinkId === 'function'
    || typeof (HTMLAudioElement.prototype as SinkElement).setSinkId === 'function';
}

export async function testStereo(deviceId: string): Promise<void> {
  const context = new AudioContext() as SinkContext;
  let sink: SinkElement | undefined;
  try {
    let destination: AudioNode = context.destination;
    if (context.setSinkId) await context.setSinkId(deviceId);
    else if (deviceId) {
      sink = new Audio() as SinkElement;
      if (!sink.setSinkId) throw new Error('不支持指定设备');
      const bridge = context.createMediaStreamDestination();
      await sink.setSinkId(deviceId);
      sink.srcObject = bridge.stream;
      await sink.play();
      destination = bridge;
    }
    await context.resume();
    const osc = context.createOscillator();
    const pan = context.createStereoPanner();
    const gain = context.createGain();
    const at = context.currentTime + 0.035;
    chain(osc, pan, gain, destination);
    gain.gain.value = 0;
    for (const [time, side, frequency] of [[at, -1, 523.25], [at + 0.34, 1, 659.25]]) {
      pan.pan.setValueAtTime(side, time);
      osc.frequency.setValueAtTime(frequency, time);
      gain.gain.setValueAtTime(0, time);
      gain.gain.linearRampToValueAtTime(0.14, time + 0.025);
      gain.gain.setValueAtTime(0.14, time + 0.16);
      gain.gain.linearRampToValueAtTime(0, time + 0.23);
    }
    await new Promise<void>((resolve) => { osc.onended = () => resolve(); osc.start(at); osc.stop(at + 0.59); });
  } finally {
    if (sink) { sink.pause(); sink.srcObject = null; }
    await context.close();
  }
}
