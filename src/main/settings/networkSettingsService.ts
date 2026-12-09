import { performance } from 'node:perf_hooks';
import type { ConnectionMeasurement, NetworkSettings, ProxyState } from '../../shared/remoteSettings';
import { HostError, enumValue, flag, invalid, record } from '../runtime/hostError';
import { NetworkBroker, networkFailure, withSignal, type NetworkRouting } from '../plugin/network';
import { DIRECT, proxyAddress, systemProxyRoutes } from '../plugin/proxyTunnel';
import type { CredentialStore } from '../security/credentialStore';
import type { SettingsService } from './settingsService';

const TEST_URL = 'https://www.gstatic.com/generate_204';

export class NetworkSettingsService {
  private writes: Promise<unknown> = Promise.resolve();

  constructor(private readonly settings: SettingsService, private readonly credentials: CredentialStore,
    private readonly broker: NetworkBroker, private readonly resolveSystem: (url: string) => Promise<string>) {
    broker.configure(() => this.routing(this.settings.snapshot()));
  }

  state(): ProxyState {
    const config = this.settings.snapshot();
    const scope = proxyScope(config);
    return {
      hasProxyPass: !!this.credentials.get('proxy', scope),
      persistent: this.credentials.isPersistent('proxy', scope),
    };
  }

  save(input: unknown): Promise<ProxyState> {
    const { config, password } = readProxy(input);
    const next = this.writes.then(async () => {
      const scope = proxyScope(config);
      const original = proxyScope(this.settings.snapshot());
      if (password !== undefined || scope !== original) await this.credentials.set('proxy', scope, password ?? null);
      await this.settings.patch(config);
      return this.state();
    });
    this.writes = next.catch(() => {});
    return next;
  }

  async test(input?: unknown): Promise<ConnectionMeasurement> {
    const { config, password } = input === undefined ? { config: this.settings.snapshot(), password: undefined } : readProxy(input);
    const start = performance.now();
    try {
      const response = await this.broker.request({
        url: TEST_URL, method: 'HEAD', timeoutMs: 12_000, followRedirects: false, routing: this.routing(config, password),
        authorize: (origin) => { if (origin !== new URL(TEST_URL).origin) invalid('探测地址无效。'); },
      });
      if (!response.ok) throw new HostError('UNKNOWN', `探测服务返回 HTTP ${response.status}。`, true);
      return { latencyMs: Math.round(performance.now() - start) };
    } catch (error) { throw networkFailure(error); }
  }

  private routing(config: NetworkSettings, draft?: string | null): NetworkRouting {
    const resolve = this.resolveSystem;
    const password = draft === undefined ? this.credentials.get('proxy', proxyScope(config)) : draft ?? undefined;
    return {
      trustSystemCert: config.trustSystemCert,
      async routes(url, signal) {
        if (config.proxyMode === 'none') return [DIRECT];
        if (config.proxyMode === 'system') {
          const routes = systemProxyRoutes(await withSignal(resolve(url.href), AbortSignal.any([signal, AbortSignal.timeout(5_000)])));
          if (!routes.length) throw new HostError('UNKNOWN', '系统未返回可用的 HTTP、HTTPS 或 SOCKS5 代理。');
          return routes;
        }
        const route = proxyAddress(config.proxyHost, config.proxyPort, config.proxyMode);
        if (config.proxyMode === 'socks5' && config.proxyUser && !password) throw new HostError('UNKNOWN', '请输入 SOCKS5 代理密码。');
        return [{ ...route, ...(config.proxyUser ? { user: config.proxyUser, password } : {}) }];
      },
    };
  }
}

export function readProxy(value: unknown): { config: NetworkSettings; password?: string | null } {
  const input = record(value);
  const proxyMode = enumValue(input.proxyMode, ['none', 'system', 'http', 'socks5'] as const);
  const config = { proxyMode, proxyHost: '', proxyPort: '', proxyUser: '', trustSystemCert: flag(input.trustSystemCert) };
  if (proxyMode !== 'http' && proxyMode !== 'socks5') return { config, password: null };
  const host = readString(input.proxyHost, 300).trim().toLowerCase();
  const port = readString(input.proxyPort, 12).trim();
  const route = proxyAddress(host, port, proxyMode);
  const user = readString(input.proxyUser, 255).trim();
  if (user.includes(':') || Buffer.byteLength(user) > 255) invalid('代理用户名无效。');
  config.proxyHost = `${route.kind === 'https' ? 'https://' : ''}${route.host}`;
  config.proxyPort = String(route.port);
  config.proxyUser = user;
  const password = input.password === undefined || input.password === null ? input.password : readString(input.password, 1024);
  if (password && !user) invalid('请同时输入代理用户名。');
  if (proxyMode === 'socks5' && password && Buffer.byteLength(password) > 255) invalid('SOCKS5 密码最多为 255 字节。');
  return { config, password: user ? password : null };
}

function proxyScope(config: NetworkSettings): string {
  return JSON.stringify([config.proxyMode, config.proxyHost, config.proxyPort, config.proxyUser]);
}

function readString(value: unknown, maximum: number): string {
  if (typeof value !== 'string' || value.length > maximum || /[\x00-\x1f\x7f]/.test(value)) return invalid('代理配置无效。');
  return value;
}
