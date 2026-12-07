import { describe, expect, it } from 'vitest';
import {
  compareVersions,
  normalizeOrigin,
  validateNmpManifest,
} from '../plugin/manifest';

const validManifest = {
  formatVersion: 1,
  apiVersion: 1,
  id: 'org.example.demo-catalog',
  publisherId: 'org.example',
  name: 'Demo catalog',
  version: '1.2.3',
  minAppVersion: '0.1.0',
  kind: 'catalog',
  entry: 'dist/index.js',
  storageSchemaVersion: 1,
  providers: [
    {
      key: 'demo',
      platforms: ['org.example.demo'],
      methods: ['search', 'discover'],
    },
  ],
  permissions: [
    {
      key: 'catalog-http',
      name: 'net.https',
      required: true,
      origins: ['https://catalog.example.org'],
      reason: 'Search the catalog',
    },
  ],
};

describe('Nora plugin manifest', () => {
  it('normalizes a valid catalog manifest and creates a stable permission fingerprint', () => {
    const result = validateNmpManifest(validManifest);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.manifest.entry).toBe('dist/index.js');
    expect(result.data.manifest.permissions?.[0].origins).toEqual([
      'https://catalog.example.org',
    ]);
    expect(result.data.permissionFingerprint).toContain('"key":"catalog-http"');
  });

  it('rejects unsafe paths, unsupported permissions, and non-HTTPS origins', () => {
    const result = validateNmpManifest({
      ...validManifest,
      entry: '../run.js',
      permissions: [
        {
          key: 'bad',
          name: 'net.https',
          origins: ['http://example.com', 'https://example.com/path'],
          reason: 'bad',
        },
      ],
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.map((error) => error.path)).toEqual(
      expect.arrayContaining(['entry', 'permissions[0].origins'])
    );
  });

  it('accepts exact origins and compares stable release versions', () => {
    expect(normalizeOrigin('HTTPS://Example.COM/')).toBe('https://example.com');
    expect(normalizeOrigin('https://example.com/path')).toBeNull();
    expect(compareVersions('1.2.0', '1.1.9')).toBe(1);
    expect(compareVersions('1.2.0', '1.2.0')).toBe(0);
    expect(compareVersions('1.2.0-beta.1', '1.2.0')).toBe(-1);
  });
});
