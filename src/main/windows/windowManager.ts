import type { MiniPlayerMode, MiniResizeEdge, WindowRole, WindowStateSnapshot } from '../../shared';

export interface ManagedWindow {
  role: WindowRole;
  visible: boolean;
  focused: boolean;
  minimized: boolean;
  maximized: boolean;
  alwaysOnTop: boolean;
  ignoreMouseEvents: boolean;
}

export interface WindowAdapter {
  show(): void;
  hide(): void;
  focus(): void;
  minimize(): void;
  toggleMaximize(): void;
  toggleFullscreen?(): void;
  setAlwaysOnTop(value: boolean): void;
  setIgnoreMouseEvents(value: boolean, options?: { forward: boolean }): void;
  dragDesktopLyric?(phase: 'start' | 'move' | 'end' | 'center', dx?: number, dy?: number): void;
  setMiniExpanded?(expanded: boolean, mode?: MiniPlayerMode): void;
  resizeMini?(phase: 'start' | 'move' | 'end', edge: MiniResizeEdge): void;
  dragMini?(phase: 'start' | 'move' | 'end'): void;
}

export interface WindowManagerOptions {
  createWindow: (role: WindowRole) => WindowAdapter;
  onStateChanged?: (state: WindowStateSnapshot) => void;
  minimizeToTray?: () => boolean;
}

/**
 * Owns the three desktop window roles while keeping playback in a separate
 * service. The adapter is intentionally small so the state machine can be
 * tested without starting Electron.
 */
export class WindowManager {
  private readonly windows = new Map<WindowRole, ManagedWindow>();
  private readonly adapters = new Map<WindowRole, WindowAdapter>();
  private readonly createWindow: WindowManagerOptions['createWindow'];
  private readonly onStateChanged?: WindowManagerOptions['onStateChanged'];
  private readonly minimizeToTray?: WindowManagerOptions['minimizeToTray'];
  private lyricVisible = false;
  private lyricLocked = false;
  private miniMode = false;
  private miniAlwaysOnTop = true;

  constructor(options: WindowManagerOptions) {
    this.createWindow = options.createWindow;
    this.onStateChanged = options.onStateChanged;
    this.minimizeToTray = options.minimizeToTray;
  }

  ensure(role: WindowRole): ManagedWindow {
    const existing = this.windows.get(role);
    if (existing) return { ...existing };

    const state: ManagedWindow = {
      role,
      visible: role === 'main',
      focused: role === 'main',
      minimized: false,
      maximized: false,
      alwaysOnTop: role === 'mini' ? this.miniAlwaysOnTop : role !== 'main',
      ignoreMouseEvents: false,
    };
    this.windows.set(role, state);
    this.adapters.set(role, this.createWindow(role));
    if (state.visible) this.adapters.get(role)?.show();
    if (state.alwaysOnTop) this.adapters.get(role)?.setAlwaysOnTop(true);
    this.publish();
    return { ...state };
  }

  state(role: WindowRole = 'main'): ManagedWindow {
    return { ...this.ensure(role) };
  }

  minimize(): ManagedWindow {
    const state = this.ensure('main');
    this.adapters.get('main')?.minimize();
    state.minimized = true;
    state.focused = false;
    state.visible = true;
    this.windows.set('main', state);
    this.publish();
    return { ...state };
  }

  toggleMaximize(): ManagedWindow {
    const state = this.ensure('main');
    this.adapters.get('main')?.toggleMaximize();
    state.maximized = !state.maximized;
    state.minimized = false;
    state.focused = true;
    this.windows.set('main', state);
    this.publish();
    return { ...state };
  }

  toggleFullscreen(): ManagedWindow {
    const state = this.ensure('main');
    this.adapters.get('main')?.toggleFullscreen?.();
    state.minimized = false;
    state.focused = true;
    this.windows.set('main', state);
    this.publish();
    return { ...state };
  }

  closeMain(): { hiddenToTray: boolean } {
    if (this.minimizeToTray?.()) {
      const state = this.ensure('main');
      state.visible = false;
      state.focused = false;
      this.adapters.get('main')?.hide();
      this.windows.set('main', state);
      this.publish();
      return { hiddenToTray: true };
    }

    return { hiddenToTray: false };
  }

  showMain(): WindowStateSnapshot {
    if (this.miniMode) {
      this.miniMode = false;
      this.hide('mini');
    }
    const state = this.ensure('main');
    state.visible = true;
    state.minimized = false;
    state.focused = true;
    this.adapters.get('main')?.show();
    this.adapters.get('main')?.focus();
    this.windows.set('main', state);
    this.publish();
    return this.snapshot('main');
  }

  toggleMiniMode(open?: boolean): WindowStateSnapshot {
    this.miniMode = open ?? !this.miniMode;
    const main = this.ensure('main');
    if (this.miniMode) {
      const mini = this.ensure('mini');
      mini.visible = true;
      mini.focused = true;
      mini.minimized = false;
      this.adapters.get('mini')?.show();
      this.adapters.get('mini')?.focus();
      this.windows.set('mini', mini);
      main.focused = false;
      this.adapters.get('main')?.hide();
      main.visible = false;
    } else {
      this.hide('mini');
      main.visible = true;
      main.focused = true;
      main.minimized = false;
      this.adapters.get('main')?.show();
      this.adapters.get('main')?.focus();
    }
    this.windows.set('main', main);
    this.publish();
    return this.snapshot('main');
  }

  windowClosed(role: WindowRole): void {
    this.windows.delete(role);
    this.adapters.delete(role);
    if (role === 'mini') this.miniMode = false;
    if (role === 'lyric') {
      this.lyricVisible = false;
      this.lyricLocked = false;
    }
    this.publish();
  }

  toggleDesktopLyric(open?: boolean): WindowStateSnapshot {
    this.lyricVisible = open ?? !this.lyricVisible;
    const lyric = this.ensure('lyric');
    lyric.visible = this.lyricVisible;
    lyric.focused = this.lyricVisible && !this.lyricLocked;
    if (this.lyricVisible) {
      this.adapters.get('lyric')?.show();
      this.adapters.get('lyric')?.setAlwaysOnTop(true);
    } else {
      this.adapters.get('lyric')?.hide();
      this.lyricLocked = false;
      lyric.ignoreMouseEvents = false;
      this.adapters.get('lyric')?.setIgnoreMouseEvents(false, { forward: true });
    }
    this.windows.set('lyric', lyric);
    this.publish();
    return this.snapshot('lyric');
  }

  setDesktopLyricLocked(locked: boolean): WindowStateSnapshot {
    this.lyricLocked = locked;
    const lyric = this.ensure('lyric');
    lyric.ignoreMouseEvents = locked;
    lyric.focused = !locked && lyric.visible;
    this.adapters.get('lyric')?.setIgnoreMouseEvents(locked, { forward: locked });
    this.windows.set('lyric', lyric);
    this.publish();
    return this.snapshot('lyric');
  }

  setDesktopLyricInteractive(interactive: boolean, allowWhenLocked = false): void {
    if (!this.lyricVisible) return;
    if (this.lyricLocked && !allowWhenLocked) {
      this.adapters.get('lyric')?.setIgnoreMouseEvents(true, { forward: true });
      return;
    }
    this.adapters.get('lyric')?.setIgnoreMouseEvents(!interactive, { forward: true });
  }

  dragDesktopLyric(phase: 'start' | 'move' | 'end' | 'center', dx?: number, dy?: number): void {
    if (!this.lyricVisible || this.lyricLocked) return;
    this.adapters.get('lyric')?.dragDesktopLyric?.(phase, dx, dy);
  }

  setMiniExpanded(expanded: boolean, mode: MiniPlayerMode = 'compact'): void {
    if (!this.miniMode) return;
    this.adapters.get('mini')?.setMiniExpanded?.(expanded, mode);
  }

  resizeMini(phase: 'start' | 'move' | 'end', edge: MiniResizeEdge): void {
    if (!this.miniMode) return;
    this.adapters.get('mini')?.resizeMini?.(phase, edge);
  }

  dragMini(phase: 'start' | 'move' | 'end'): void {
    if (!this.miniMode) return;
    this.adapters.get('mini')?.dragMini?.(phase);
  }

  setMiniAlwaysOnTop(alwaysOnTop: boolean): WindowStateSnapshot {
    this.miniAlwaysOnTop = alwaysOnTop;
    const mini = this.windows.get('mini');
    if (mini) {
      mini.alwaysOnTop = alwaysOnTop;
      this.adapters.get('mini')?.setAlwaysOnTop(alwaysOnTop);
      this.windows.set('mini', mini);
    }
    this.publish();
    return this.snapshot('mini');
  }

  snapshot(role: WindowRole = 'main'): WindowStateSnapshot {
    return {
      role,
      miniMode: this.miniMode,
      miniAlwaysOnTop: this.miniAlwaysOnTop,
      desktopLyricVisible: this.lyricVisible,
      desktopLyricLocked: this.lyricLocked,
      isElectron: true,
    };
  }

  dispose(): void {
    this.windows.clear();
    this.adapters.clear();
  }

  private hide(role: WindowRole): void {
    const state = this.ensure(role);
    state.visible = false;
    state.focused = false;
    this.adapters.get(role)?.hide();
    this.windows.set(role, state);
    this.publish();
  }

  private publish(): void {
    this.onStateChanged?.(this.snapshot());
  }
}
