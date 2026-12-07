import { describe, expect, it } from 'vitest';
import { CatalogProviderRegistry } from '../catalog/providerRegistry';

describe('CatalogProviderRegistry', () => {
  it('registers enabled providers and advances the generation after disposal', () => {
    const registry = new CatalogProviderRegistry();
    const first = registry.register({
      pluginId: 'p.demo',
      pluginName: 'Demo',
      providerKey: 'demo',
      platforms: [' DEMO '],
      methods: ['search'],
      qualities: ['flac', '320k'],
    });
    expect(first.generation).toBe(1);
    expect(registry.forPlatform('demo')).toHaveLength(1);
    expect(registry.forPlugin('p.demo')[0].platforms).toEqual(['demo']);

    first.dispose();
    expect(registry.list()).toHaveLength(0);
    expect(registry.generation('p.demo', 'demo')).toBe(2);
  });

  it('rejects duplicate registrations and unsupported plugin kinds', () => {
    const registry = new CatalogProviderRegistry();
    registry.register({
      pluginId: 'p.demo',
      pluginName: 'Demo',
      providerKey: 'demo',
      platforms: ['demo'],
      methods: ['search'],
    });
    expect(() =>
      registry.register({
        pluginId: 'p.demo',
        pluginName: 'Demo',
        providerKey: 'demo',
        platforms: ['demo'],
        methods: ['search'],
      })
    ).toThrow(/already registered/);
    expect(() =>
      registry.register({
        pluginId: 'p.lyric',
        pluginName: 'Lyrics',
        providerKey: 'lyrics',
        platforms: ['demo'],
        methods: ['search'],
        kind: 'lyrics',
      })
    ).toThrow(/cannot register/);
  });
});
