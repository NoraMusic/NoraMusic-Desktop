import { describe, expect, it } from 'vitest';
import { WindowManager, type WindowAdapter } from '../windows/windowManager';

function adapter() {
  const calls: string[] = [];
  const value: WindowAdapter = {
    show: () => calls.push('show'),
    hide: () => calls.push('hide'),
    focus: () => calls.push('focus'),
    minimize: () => calls.push('minimize'),
    toggleMaximize: () => calls.push('toggleMaximize'),
    setAlwaysOnTop: (enabled) => calls.push(`alwaysOnTop:${enabled}`),
    setIgnoreMouseEvents: (enabled, options) =>
      calls.push(`ignore:${enabled}:${options?.forward ?? false}`),
  };
  return { value, calls };
}

describe('WindowManager', () => {
  it('moves between main and mini windows without changing playback ownership', () => {
    const adapters = new Map<string, ReturnType<typeof adapter>>();
    const manager = new WindowManager({
      createWindow: (role) => {
        const created = adapter();
        adapters.set(role, created);
        return created.value;
      },
    });

    expect(manager.snapshot().miniMode).toBe(false);
    expect(manager.toggleMiniMode(true)).toMatchObject({ miniMode: true });
    expect(manager.state('main').visible).toBe(false);
    expect(manager.state('mini').visible).toBe(true);

    expect(manager.toggleMiniMode(false)).toMatchObject({ miniMode: false });
    expect(manager.state('main').visible).toBe(true);
    expect(manager.state('mini').visible).toBe(false);
    expect(adapters.get('mini')?.calls).toContain('show');
  });

  it('uses mouse passthrough only for the locked lyric window', () => {
    const lyric = adapter();
    const manager = new WindowManager({
      createWindow: (role) => (role === 'lyric' ? lyric.value : adapter().value),
    });

    manager.toggleDesktopLyric(true);
    manager.setDesktopLyricLocked(true);
    expect(lyric.calls).toContain('ignore:true:true');
    expect(manager.snapshot('lyric').desktopLyricLocked).toBe(true);

    manager.setDesktopLyricLocked(false);
    expect(lyric.calls).toContain('ignore:false:false');
  });

  it('hides to tray only when the policy allows it', () => {
    let minimizeToTray = true;
    const manager = new WindowManager({
      createWindow: () => adapter().value,
      minimizeToTray: () => minimizeToTray,
    });
    expect(manager.closeMain()).toEqual({ hiddenToTray: true });
    minimizeToTray = false;
    expect(manager.closeMain()).toEqual({ hiddenToTray: false });
  });
});
