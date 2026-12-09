import { randomUUID } from 'node:crypto';
import { open } from 'node:fs/promises';
import { basename, extname } from 'node:path';
import { validEqValues } from '../../shared/audioSettings';
import type { AudioOutputSnapshot, DesktopSettings } from '../../shared';
import type { AudioCommand, AudioEvent } from '../contracts/audio';
import { HostError } from '../runtime/hostError';
import type { SettingsService } from './settingsService';

const DEFAULT = { id: '', label: '跟随系统默认输出' };

export class AudioSettingsService {
  private state: AudioOutputSnapshot = { ready: false, canSelect: false, activeDeviceId: '', devices: [] };
  private waiters = new Map<string, (event: Extract<AudioEvent, { type: 'outputResult' }>) => void>();
  private pending: Promise<unknown> = Promise.resolve();

  constructor(private readonly settings: SettingsService, private readonly send: (command: AudioCommand) => void,
    private readonly changed: (state: AudioOutputSnapshot) => void, private readonly saved: () => void) {}

  snapshot(): AudioOutputSnapshot { return structuredClone(this.state); }

  event(event: AudioEvent): boolean {
    if (event.type === 'outputs') {
      const ids = new Set(['', 'default']);
      const devices = [DEFAULT];
      for (const device of event.devices) {
        if (ids.has(device.id)) continue;
        ids.add(device.id);
        devices.push({ id: device.id, label: device.label || `未命名音频设备 ${devices.length}` });
      }
      this.update({ devices, ready: true, canSelect: event.canSelect, error: event.error });
      const preferred = this.settings.snapshot().outputDevice;
      void this.serial(async () => {
        const target = this.hasDevice(preferred) ? preferred : '';
        if (target !== this.state.activeDeviceId) await this.route(target);
        if (target !== preferred) this.update({ error: '上次选中的设备已断开，已回退到系统默认输出。' });
      }).catch((error: Error) => this.update({ error: error.message }));
      return true;
    }
    if (event.type === 'outputResult') {
      this.waiters.get(event.requestId)?.(event);
      return true;
    }
    return false;
  }

  setOutput(deviceId: string): Promise<AudioOutputSnapshot> {
    return this.serial(async () => {
      const { abActive } = this.settings.snapshot();
      await this.saveRoute(deviceId, { [abActive === 'A' ? 'abDeviceA' : 'abDeviceB']: deviceId });
      return this.snapshot();
    });
  }

  assign(slot: 'A' | 'B', deviceId: string): Promise<DesktopSettings> {
    return this.serial(async () => {
      if (!this.hasDevice(deviceId)) throw new HostError('UNKNOWN', '该音频输出设备已断开。');
      const patch = { [slot === 'A' ? 'abDeviceA' : 'abDeviceB']: deviceId };
      if (this.settings.snapshot().abActive === slot) return this.saveRoute(deviceId, patch);
      const value = await this.settings.patch(patch);
      this.saved();
      return value;
    });
  }

  toggle(): Promise<{ active: 'A' | 'B'; device: string }> {
    return this.serial(async () => {
      const { abActive, abDeviceA, abDeviceB } = this.settings.snapshot();
      const active = abActive === 'A' ? 'B' : 'A';
      if (abDeviceA === abDeviceB) throw new HostError('UNKNOWN', '请为设备 A 和 B 选择不同的音频输出。');
      const id = active === 'A' ? abDeviceA : abDeviceB;
      const device = this.state.devices.find((item) => item.id === id);
      if (!device) throw new HostError('UNKNOWN', '对比设备已断开。');
      await this.saveRoute(id, { abActive: active });
      return { active, device: device.label };
    });
  }

  test(deviceId: string): Promise<void> {
    return this.serial(async () => { this.check(deviceId); await this.request('testOutput', deviceId); });
  }

  reset(): void {
    for (const [requestId, done] of this.waiters) done({ type: 'outputResult', requestId, ok: false, error: '音频进程已关闭。' });
    this.update({ ready: false, canSelect: false, devices: [], activeDeviceId: '' });
  }

  private async saveRoute(id: string, patch: Partial<DesktopSettings>): Promise<DesktopSettings> {
    this.check(id);
    const before = this.state.activeDeviceId;
    if (before !== id) await this.route(id);
    try {
      const settings = await this.settings.patch({ ...patch, outputDevice: id });
      this.saved();
      return settings;
    } catch (error) {
      if (before !== id) await this.route(before).catch(() => {});
      throw error;
    }
  }

  private hasDevice(id: string): boolean { return this.state.devices.some((device) => device.id === id); }

  private check(id: string): void {
    if (!this.state.ready) throw new HostError('UNKNOWN', '音频设备正在初始化，请稍后再试。', true);
    if (id && !this.state.canSelect) throw new HostError('UNKNOWN', '这个系统无法指定音频设备，请在系统设置中选择输出。');
    if (!this.hasDevice(id)) throw new HostError('UNKNOWN', '该音频输出设备已断开。');
  }

  private async route(id: string): Promise<void> {
    this.check(id);
    await this.request('setOutput', id);
    this.update({ activeDeviceId: id, error: undefined });
  }

  private request(type: 'setOutput' | 'testOutput', deviceId: string): Promise<void> {
    const requestId = randomUUID();
    return new Promise((resolve, reject) => {
      const finish = (error?: string) => {
        clearTimeout(timeout);
        this.waiters.delete(requestId);
        if (error) reject(new HostError('UNKNOWN', error, true));
        else resolve();
      };
      const timeout = setTimeout(() => finish('音频设备没有响应，请重新选择。'), 5000);
      this.waiters.set(requestId, (event) => finish(event.ok ? undefined : event.error || '音频输出失败。'));
      this.send({ type, requestId, deviceId });
    });
  }

  private update(patch: Partial<AudioOutputSnapshot>) {
    this.state = { ...this.state, ...patch };
    this.changed(this.snapshot());
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const result = this.pending.then(work);
    this.pending = result.catch(() => {});
    return result;
  }
}

export async function readUserText(path: string, limit: number): Promise<string> {
  const file = await open(path, 'r');
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > limit) throw new HostError('UNKNOWN', '导入文件超出大小限制。');
    const bytes = Buffer.alloc(info.size + 1);
    const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
    if (bytesRead > info.size) throw new HostError('UNKNOWN', '导入文件已变化，请再试一次。');
    return bytes.toString('utf8', 0, bytesRead).replace(/^\uFEFF/, '');
  } finally { await file.close(); }
}

export async function readEqPreset(path: string): Promise<Partial<DesktopSettings>> {
  let value: Record<string, unknown>;
  try { value = JSON.parse(await readUserText(path, 64 * 1024)); }
  catch { throw new HostError('UNKNOWN', '无法读取有效的均衡器 JSON。'); }
  if (!value || !validEqValues(value.values)) throw new HostError('UNKNOWN', '配置必须包含 10 段增益，范围为 −12 到 +12 dB。');
  const name = (typeof value.preset === 'string' ? value.preset.trim() : '') || basename(path, extname(path));
  return { proEqOn: true, proEqPreset: name.slice(0, 64), proEqVals: value.values, fpEqPreset: '' };
}
