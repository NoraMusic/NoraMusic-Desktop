import { randomUUID } from 'node:crypto';
import type { AppUpdateRelease, AppUpdateState } from '../../shared/updates';
import { compareVersions, isVersion } from '../plugin/manifest';
import { networkFailure } from '../plugin/network';
import { HostError } from '../runtime/hostError';
import {
  object, shipHubArch, shipHubDigest, shipHubPlatform, shipHubSize, ShipHubIntegrityError,
  type ShipHubClient, type ShipHubDownload,
} from './shipHub';

const installerTypes: Partial<Record<NodeJS.Platform, string[]>> = {
  win32: ['exe', 'msi'],
  darwin: ['dmg', 'pkg'],
  linux: ['appimage', 'deb', 'rpm'],
};

interface Options {
  shipHub: ShipHubClient;
  platform: NodeJS.Platform;
  arch: NodeJS.Architecture;
  currentVersion: string;
  channel?: string;
  changed: (state: AppUpdateState) => void;
  openInstaller: (path: string) => Promise<string>;
  quit?: () => void;
}

export class AppUpdateService {
  private readonly shutdown = new AbortController();
  private state: AppUpdateState;
  private asset?: ShipHubDownload;
  private checking?: Promise<AppUpdateState>;
  private installing?: Promise<AppUpdateState>;
  private downloadController?: AbortController;

  constructor(private readonly options: Options) {
    this.state = { currentVersion: options.currentVersion, phase: 'idle', downloadedBytes: 0 };
  }

  read(): AppUpdateState { return this.state; }

  check(): Promise<AppUpdateState> {
    if (this.installing) return Promise.resolve(this.state);
    this.checking ??= this.checkLatest().finally(() => { this.checking = undefined; });
    return this.checking;
  }

  async install(id: string): Promise<AppUpdateState> {
    if (this.checking) await this.checking;
    if (!this.asset || this.state.release?.id !== id) {
      throw new HostError('APP_UPDATE_FAILED', '更新信息已失效，请重新检查更新。', true);
    }
    this.installing ??= this.openVerified(this.asset).finally(() => { this.installing = undefined; });
    return this.installing;
  }

  async close(): Promise<void> {
    this.shutdown.abort();
    await Promise.allSettled([this.checking, this.installing]);
  }

  async cancel(id: string): Promise<void> {
    if (this.state.release?.id !== id || this.state.phase !== 'downloading') return;
    this.downloadController?.abort();
    await this.installing;
  }

  private async checkLatest(): Promise<AppUpdateState> {
    const { shipHub, platform, arch, currentVersion, channel = 'stable' } = this.options;
    const platformName = shipHubPlatform(platform);
    const archName = shipHubArch(arch);
    const formats = installerTypes[platform];
    if (!platformName || !archName || !formats) throw new HostError('APP_UPDATE_FAILED', '当前系统架构不支持应用更新。');
    try {
      const latest = async (signal: AbortSignal) => {
        const data = await shipHub.get('/updates/latest', {
          platform: platformName, arch: archName, channel, current_version: currentVersion, formats: formats.join(','),
        }, signal);
        const asset = object(data.asset);
        if (data.has_update && asset && (
          asset.platform !== undefined && asset.platform !== 'universal' && asset.platform !== platformName
          || asset.arch !== undefined && asset.arch !== 'universal' && asset.arch !== archName
        )) throw new HostError('APP_UPDATE_FAILED', '更新包与当前系统或架构不匹配。', true);
        return data;
      };
      const data = await latest(this.shutdown.signal);
      if (typeof data.has_update !== 'boolean') throw new Error();
      let release: AppUpdateRelease | undefined;
      let asset: ShipHubDownload | undefined;
      if (data.has_update) {
        if (!isVersion(data.latest_version) || typeof data.force_update !== 'boolean') throw new Error();
        if (compareVersions(data.latest_version, currentVersion) > 0) {
          const metadata = object(data.asset);
          const fileName = metadata?.file_name;
          const sizeBytes = shipHubSize(metadata?.size_bytes, Number.MAX_SAFE_INTEGER);
          const sha256 = shipHubDigest(metadata?.sha256);
          const url = metadata?.download_url;
          if (typeof fileName !== 'string' || !safeInstallerName(fileName, formats) || !sizeBytes || !sha256
            || typeof url !== 'string' || !url.trim()) throw new Error();
          const refreshUrl = async (signal: AbortSignal) => {
            const next = await latest(signal);
            const candidate = object(next.asset);
            if (next.has_update !== true || next.latest_version !== data.latest_version || candidate?.file_name !== fileName
              || candidate.size_bytes !== sizeBytes || shipHubDigest(candidate.sha256) !== sha256
              || typeof candidate.download_url !== 'string' || !candidate.download_url.trim()) {
              throw new HostError('APP_UPDATE_FAILED', '更新包已变化，请重新检查更新。', true);
            }
            return candidate.download_url;
          };
          asset = {
            url, fileName, sha256, sizeBytes, maxBytes: sizeBytes, mode: platform === 'linux' ? 0o700 : 0o600,
            resume: { refreshUrl },
          };
          release = {
            id: randomUUID(), latestVersion: data.latest_version, sizeBytes, forceUpdate: data.force_update,
            changelog: typeof data.changelog === 'string' ? data.changelog.slice(0, 32_000) : '',
            minSupportedVersion: isVersion(data.min_supported_version) ? data.min_supported_version : undefined,
          };
        }
      }
      this.shutdown.signal.throwIfAborted();
      this.asset = asset;
      return this.publish({ currentVersion, release, phase: 'idle', downloadedBytes: 0 });
    } catch (error) {
      const reason = error instanceof HostError ? error.message : '无法从 ShipHub 获取更新，请稍后重试。';
      throw new HostError('APP_UPDATE_FAILED', reason, true);
    }
  }

  private async openVerified(asset: ShipHubDownload): Promise<AppUpdateState> {
    const controller = this.downloadController = new AbortController();
    const signal = AbortSignal.any([this.shutdown.signal, controller.signal]);
    this.publish({ ...this.state, phase: 'downloading', downloadedBytes: 0, error: undefined });
    let file: Awaited<ReturnType<ShipHubClient['download']>> | undefined;
    try {
      file = await this.options.shipHub.download(asset, signal,
        (downloadedBytes) => this.publish({ ...this.state, downloadedBytes, retrying: undefined }),
        () => this.publish({ ...this.state, phase: 'verifying' }),
        (retrying) => this.publish({ ...this.state, retrying }));
      signal.throwIfAborted();
      this.publish({ ...this.state, phase: 'opening' });
      if (await this.options.openInstaller(file.path)) {
        throw new HostError('APP_UPDATE_FAILED', '无法在系统中打开安装器。', true);
      }
    } catch (error) {
      await file?.cleanup().catch(() => {});
      if (controller.signal.aborted) {
        return this.publish({ ...this.state, phase: 'idle', downloadedBytes: 0, retrying: undefined });
      }
      const message = file ? '无法在系统中打开安装器。' : downloadError(error);
      this.publish({ ...this.state, phase: 'error', error: message, retrying: undefined });
      throw new HostError('APP_UPDATE_FAILED', message, true);
    } finally { this.downloadController = undefined; }
    const state = this.publish({ ...this.state, phase: 'opened' });
    if (this.options.platform === 'win32') this.options.quit?.();
    return state;
  }

  private publish(state: AppUpdateState): AppUpdateState {
    this.state = state;
    this.options.changed(state);
    return state;
  }
}

function downloadError(error: unknown): string {
  if (error instanceof ShipHubIntegrityError || error instanceof HostError) return error.message;
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  if (code === 'ENOSPC') return '磁盘空间不足，请清理临时文件后重试。';
  if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') return '无法写入安装包，请检查临时目录权限。';
  if (code === 'EIO') return '保存安装包失败，请检查磁盘后重试。';
  return networkFailure(error, '安装包下载中断，请检查网络后重试。').message;
}

function safeInstallerName(name: string, formats: string[]): boolean {
  return name.length <= 200 && !/[<>:"/\\|?*\u0000-\u001f]/.test(name)
    && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)
    && name === name.trim() && name.lastIndexOf('.') > 0 && formats.includes(name.slice(name.lastIndexOf('.') + 1).toLowerCase());
}
