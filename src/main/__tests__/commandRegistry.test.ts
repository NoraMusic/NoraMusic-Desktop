import { describe, expect, it } from 'vitest';
import { CommandRegistry } from '../commands/commandRegistry';
import { createEmptyBootstrapSnapshot } from '../runtime/defaultSnapshot';
import { DesktopRuntime } from '../runtime/desktopRuntime';
import { WindowManager, type WindowAdapter } from '../windows/windowManager';
import { CatalogService } from '../catalog/catalogService';
import { LibraryService } from '../library/libraryService';
import { PlaybackCoordinator } from '../playback/playbackCoordinator';
import { MediaBroker } from '../playback/mediaBroker';
import { SettingsService } from '../settings/settingsService';
import type { DesktopStorage } from '../library/storage';

const noOpWindow = (): WindowAdapter => ({
  show: () => undefined,
  hide: () => undefined,
  focus: () => undefined,
  minimize: () => undefined,
  toggleMaximize: () => undefined,
  setAlwaysOnTop: () => undefined,
  setIgnoreMouseEvents: () => undefined,
});

describe('CommandRegistry', () => {
  it('registers window and player handlers through the runtime boundary', async () => {
    const runtime = new DesktopRuntime({
      initialSnapshot: createEmptyBootstrapSnapshot(),
    });
    const windows = new WindowManager({
      createWindow: () => noOpWindow(),
      onStateChanged: (state) => runtime.updateWindow(state),
    });
    const storage: DesktopStorage = { read: async () => [], write: async () => {} };
    const library = new LibraryService(storage, '', () => {});
    const playback = new PlaybackCoordinator({
      initial: runtime.snapshot().player, library, storage, media: new MediaBroker(),
      preferred: () => 'flac',
      send: () => {},
      changed: (player) => runtime.updatePlayer(player),
      position: (position) => runtime.updatePosition(position),
    });
    const registry = new CommandRegistry({
      runtime,
      windows,
      roleForSender: () => 'main',
      settings: new SettingsService(storage), playback, library, catalog: new CatalogService(library),
    });

    const volume = await registry.invoke(
      1,
      'player:setVolume',
      { volume: 41 },
      'app://noramusic',
      true
    );
    expect(volume.ok).toBe(true);
    expect(runtime.snapshot().player.volume).toBe(41);

    const mini = await registry.invoke(
      1,
      'window:toggleMiniMode',
      { open: true },
      'app://noramusic',
      true
    );
    expect(mini.ok).toBe(true);
    expect(runtime.snapshot().windowState.miniMode).toBe(true);

    const foreign = await registry.invoke(
      1,
      'player:setVolume',
      { volume: 20 },
      'https://foreign.example',
      true
    );
    expect(foreign.ok).toBe(false);
    registry.dispose();
    windows.dispose();
  });
});
