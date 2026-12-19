import type {
  DesktopError,
  DesktopSettings,
  LibrarySnapshot,
  PlayerSnapshot,
  Result,
  TopicName,
  WindowRole,
  WindowStateSnapshot,
} from '../../shared';
import { isIpcChannel, type IpcChannel, type IpcSenderContext, validateIpcRequest } from '../contracts/ipc';
import type {
  HostBootstrapSnapshot as BootstrapSnapshot, HostTopicListener as TopicListener, HostTopicPayloadMap as TopicPayloadMap,
} from '../contracts/plugin';
import { TopicBus } from './topicBus';
import { createEmptyBootstrapSnapshot } from './defaultSnapshot';
import { errorResult } from './hostError';

export type CommandHandler<TPayload = unknown, TResult = unknown> = (
  payload: TPayload,
  context: IpcSenderContext
) => Promise<Result<TResult>> | Result<TResult>;

export interface DesktopRuntimeOptions {
  initialSnapshot: BootstrapSnapshot;
  appOrigin?: string;
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

function fail<T>(error: DesktopError): Result<T> {
  return { ok: false, error };
}

function unknownCommand(message: string): DesktopError {
  return {
    code: 'UNKNOWN',
    message,
    retryable: false,
  };
}

/**
 * Main-process state boundary shared by Electron windows and service modules.
 *
 * Services update state through explicit projection methods and publish a
 * complete DTO snapshot. This prevents a renderer from observing a partially
 * updated queue, player, or plugin state.
 */
export class DesktopRuntime {
  readonly topics = new TopicBus();
  readonly appOrigin: string;

  private snapshotState: BootstrapSnapshot;
  private handlers = new Map<IpcChannel, CommandHandler>();

  constructor(options: DesktopRuntimeOptions) {
    this.snapshotState = clone(options.initialSnapshot);
    this.appOrigin = options.appOrigin ?? 'app://noramusic';
  }

  bootstrap(role: WindowRole = 'main'): Result<BootstrapSnapshot> {
    const snapshot = clone(this.snapshotState);
    if (role !== 'main') {
      const empty = createEmptyBootstrapSnapshot(role);
      snapshot.library = this.libraryForRole(role);
      snapshot.plugins = empty.plugins;
      snapshot.sources = empty.sources;
      snapshot.queue = role === 'mini' ? snapshot.queue : empty.queue;
      snapshot.settings = this.settingsForRole(role);
    }
    snapshot.role = role;
    snapshot.windowState = {
      ...snapshot.windowState,
      role,
      isElectron: true,
      platform: createEmptyBootstrapSnapshot(role).windowState.platform,
    };
    return { ok: true, data: snapshot };
  }

  libraryForRole(role: WindowRole, library = this.snapshotState.library): LibrarySnapshot {
    if (role === 'main') return clone(library);
    const result = createEmptyBootstrapSnapshot(role).library;
    const currentId = this.snapshotState.player.track?.id;
    if (role === 'mini' && currentId && library.favoriteTrackIds.includes(currentId)) {
      result.favoriteTrackIds = [currentId];
    }
    return result;
  }

  settingsForRole(role: WindowRole, settings = this.snapshotState.settings): DesktopSettings {
    if (role === 'main') return clone(settings);
    const defaults = createEmptyBootstrapSnapshot(role).settings;
    const { themeMode, accentIdx, osStyle, glassLevel, dlStyle, dlSubMode, dlFontSize, dlBgAlpha, dlAlign, dlUseCustomStyle } = settings;
    const appearance = { ...defaults, globalShortcuts: [], themeMode, accentIdx, osStyle, glassLevel, dlStyle, dlSubMode, dlFontSize, dlBgAlpha, dlAlign, dlUseCustomStyle };
    if (role === 'mini') return appearance;
    const { lyricOffsetMs, lrcFonts, lrcWeight, lrcColor, lrcShadow, lrcMaskOn, lrcMaskColor, lrcAlwaysSongInfo, lrcAnim, lrcWordByWord } = settings;
    return { ...appearance, lyricOffsetMs, lrcFonts: [...lrcFonts], lrcWeight, lrcColor, lrcShadow, lrcMaskOn, lrcMaskColor, lrcAlwaysSongInfo, lrcAnim, lrcWordByWord };
  }

  topicForRole<K extends TopicName>(role: WindowRole, topic: K, payload: TopicPayloadMap[K]): TopicPayloadMap[K] {
    if (topic === 'window.changed') return { ...payload, role } as TopicPayloadMap[K];
    if (topic === 'library.changed') return this.libraryForRole(role) as TopicPayloadMap[K];
    if (topic === 'settings.changed') return this.settingsForRole(role) as TopicPayloadMap[K];
    return payload;
  }

  lyricPlayback(): Pick<BootstrapSnapshot, 'player' | 'lyrics'> {
    return { player: this.snapshotState.player, lyrics: this.snapshotState.lyrics };
  }

  snapshot(): BootstrapSnapshot {
    return clone(this.snapshotState);
  }

  registerHandler<TPayload, TResult>(
    channel: IpcChannel,
    handler: CommandHandler<TPayload, TResult>
  ): () => void {
    this.handlers.set(channel, handler as CommandHandler);
    return () => {
      if (this.handlers.get(channel) === handler) this.handlers.delete(channel);
    };
  }

  async invoke(
    channel: unknown,
    payload: unknown,
    context: Omit<IpcSenderContext, 'expectedOrigin'>
  ): Promise<Result<unknown>> {
    const validation = validateIpcRequest(channel, payload, {
      ...context,
      expectedOrigin: this.appOrigin,
    });
    if (!validation.ok) return validation;

    if (channel === 'app:bootstrap') return this.bootstrap(context.role);
    if (!isIpcChannel(channel)) {
      return fail(unknownCommand('IPC channel is not registered'));
    }

    const handler = this.handlers.get(channel);
    if (!handler) {
      return fail(unknownCommand(`No main-process handler registered for ${channel}`));
    }

    try {
      return await handler(payload, {
        ...context,
        expectedOrigin: this.appOrigin,
      });
    } catch (error) {
      return fail(errorResult(error));
    }
  }

  updatePlayer(next: PlayerSnapshot): void {
    this.updateSnapshot({ player: next });
  }

  updatePosition(position: TopicPayloadMap['player.position']): void {
    if (this.snapshotState.player.playId !== position.playId) return;
    const { positionMs, durationMs, seekable } = position;
    Object.assign(this.snapshotState.player, { positionMs, durationMs, seekable });
    this.publish('player.position', position);
  }

  updateWindow(next: WindowStateSnapshot): void {
    this.snapshotState.windowState = clone(next);
    this.publish('window.changed', this.snapshotState.windowState);
  }

  updateSnapshot(patch: Partial<BootstrapSnapshot>): void {
    this.snapshotState = {
      ...this.snapshotState,
      ...clone(patch),
    };
    this.publishSnapshotChanges(patch);
  }

  subscribe<K extends TopicName>(topic: K, listener: TopicListener<K>): () => void {
    return this.topics.subscribe(topic, listener);
  }

  publish<K extends TopicName>(topic: K, payload: TopicPayloadMap[K]): void {
    this.topics.publish(topic, clone(payload));
  }

  close(): void {
    this.topics.clear();
    this.handlers.clear();
  }

  private publishSnapshotChanges(patch: Partial<BootstrapSnapshot>): void {
    if (patch.player) this.publish('player.changed', this.snapshotState.player);
    if (patch.queue) this.publish('queue.changed', this.snapshotState.queue);
    if (patch.lyrics) this.publish('lyrics.changed', this.snapshotState.lyrics);
    if (patch.library) this.publish('library.changed', this.snapshotState.library);
    if (patch.plugins) this.publish('plugins.changed', this.snapshotState.plugins);
    if (patch.sources) this.publish('sources.changed', this.snapshotState.sources);
    if (patch.settings) this.publish('settings.changed', this.snapshotState.settings);
    if (patch.windowState) this.publish('window.changed', this.snapshotState.windowState);
  }

}
