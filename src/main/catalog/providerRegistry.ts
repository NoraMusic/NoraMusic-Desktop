import type { DiscoverSection, PluginKind, Quality } from '../../shared';
import type { CatalogMethod } from '../plugin/manifest';

export interface CatalogProviderRegistration {
  pluginId: string;
  pluginName: string;
  providerKey: string;
  platforms: string[];
  methods: CatalogMethod[];
  discoverSections?: DiscoverSection[];
  qualities?: Quality[];
}

export interface CatalogProviderHandle {
  registration: CatalogProviderRegistration;
  generation: number;
  dispose(): void;
}

export interface CatalogProviderRegistryOptions {
  supportedPluginKinds?: PluginKind[];
}

/**
 * Provider ownership registry.
 *
 * Only enabled plugin instances register here. The registry rejects duplicate
 * `(pluginId, providerKey)` registrations and exposes a generation counter so
 * in-flight catalog requests can discard results from a removed instance.
 */
export class CatalogProviderRegistry {
  private providers = new Map<string, CatalogProviderRegistration>();
  private generations = new Map<string, number>();
  private supportedKinds: Set<PluginKind>;

  constructor(options: CatalogProviderRegistryOptions = {}) {
    this.supportedKinds = new Set(options.supportedPluginKinds ?? ['catalog']);
  }

  register(
    registration: CatalogProviderRegistration & { kind?: PluginKind }
  ): CatalogProviderHandle {
    const kind = registration.kind ?? 'catalog';
    if (!this.supportedKinds.has(kind)) {
      throw new Error(`Plugin kind ${kind} cannot register a catalog provider`);
    }
    const key = this.key(registration.pluginId, registration.providerKey);
    if (this.providers.has(key)) {
      throw new Error(`Provider ${registration.providerKey} is already registered by ${registration.pluginId}`);
    }

    const generation = (this.generations.get(key) ?? 0) + 1;
    this.generations.set(key, generation);
    const normalized: CatalogProviderRegistration = {
      pluginId: registration.pluginId,
      pluginName: registration.pluginName,
      providerKey: registration.providerKey,
      platforms: [...new Set(registration.platforms.map((platform) => platform.trim().toLowerCase()))],
      methods: [...new Set(registration.methods)],
      ...(registration.discoverSections ? { discoverSections: [...new Set(registration.discoverSections)] } : {}),
      ...(registration.qualities ? { qualities: [...new Set(registration.qualities)] } : {}),
    };
    this.providers.set(key, normalized);

    let disposed = false;
    return {
      registration: { ...normalized, platforms: [...normalized.platforms], methods: [...normalized.methods] },
      generation,
      dispose: () => {
        if (disposed) return;
        disposed = true;
        const current = this.providers.get(key);
        if (current === normalized) {
          this.providers.delete(key);
          this.generations.set(key, generation + 1);
        }
      },
    };
  }

  unregisterPlugin(pluginId: string): void {
    for (const [key, registration] of this.providers) {
      if (registration.pluginId !== pluginId) continue;
      this.providers.delete(key);
      this.generations.set(key, (this.generations.get(key) ?? 0) + 1);
    }
  }

  list(): CatalogProviderRegistration[] {
    return [...this.providers.values()].map((registration) => ({
      ...registration,
      platforms: [...registration.platforms],
      methods: [...registration.methods],
      ...(registration.discoverSections ? { discoverSections: [...registration.discoverSections] } : {}),
      ...(registration.qualities ? { qualities: [...registration.qualities] } : {}),
    }));
  }

  forPlugin(pluginId: string): CatalogProviderRegistration[] {
    return this.list().filter((registration) => registration.pluginId === pluginId);
  }

  forPlatform(platform: string): CatalogProviderRegistration[] {
    const normalized = platform.trim().toLowerCase();
    return this.list().filter((registration) => registration.platforms.includes(normalized));
  }

  generation(pluginId: string, providerKey: string): number {
    return this.generations.get(this.key(pluginId, providerKey)) ?? 0;
  }

  has(pluginId: string, providerKey: string): boolean {
    return this.providers.has(this.key(pluginId, providerKey));
  }

  private key(pluginId: string, providerKey: string): string {
    return `${pluginId}\u0000${providerKey}`;
  }
}
