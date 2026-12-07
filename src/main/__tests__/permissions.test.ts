import { describe, expect, it } from 'vitest';
import { PermissionLedger } from '../plugin/permissions';

const declarations = [
  {
    key: 'catalog-http',
    name: 'net.https' as const,
    required: true,
    origins: ['https://catalog.example.org'],
    reason: 'Search the catalog',
  },
  {
    key: 'optional-http',
    name: 'net.https' as const,
    required: false,
    origins: ['https://images.example.org'],
    reason: 'Load artwork',
  },
];

describe('PermissionLedger', () => {
  it('tracks prompt, grant and revoke states per plugin principal', () => {
    const ledger = new PermissionLedger();
    expect(ledger.status('plugin', 'publisher#1', declarations, 'catalog-http')).toBe('prompt');
    ledger.grant('plugin', 'publisher#1', declarations, ['catalog-http']);
    expect(ledger.requiredGranted('plugin', 'publisher#1', declarations)).toBe(true);
    expect(
      ledger.canRequestOrigin(
        'plugin',
        'publisher#1',
        declarations,
        'catalog-http',
        'https://catalog.example.org'
      )
    ).toBe(true);
    expect(ledger.revoke('plugin', 'publisher#1', 'catalog-http')).toBe(true);
    expect(ledger.requiredGranted('plugin', 'publisher#1', declarations)).toBe(false);
  });

  it('does not allow a sibling origin or a different publisher to reuse a grant', () => {
    const ledger = new PermissionLedger();
    ledger.grant('plugin', 'publisher#1', declarations, ['catalog-http']);
    expect(
      ledger.canRequestOrigin(
        'plugin',
        'publisher#1',
        declarations,
        'catalog-http',
        'https://other.example.org'
      )
    ).toBe(false);
    expect(ledger.status('plugin', 'publisher#2', declarations, 'catalog-http')).toBe('prompt');
  });

  it('removes records when the declaration disappears', () => {
    const ledger = new PermissionLedger();
    ledger.grant('plugin', 'publisher#1', declarations, ['catalog-http']);
    ledger.syncDeclarations('plugin', 'publisher#1', [declarations[1]]);
    expect(ledger.recordsFor('plugin', 'publisher#1')).toHaveLength(0);
  });
});
