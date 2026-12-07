import { normalizeOrigin, type NmpPermissionDeclaration } from './manifest';

export type PermissionStatus = 'granted' | 'denied' | 'prompt' | 'undeclared';

export interface PermissionRecord {
  pluginId: string;
  principal: string;
  key: string;
  name: string;
  status: Exclude<PermissionStatus, 'prompt' | 'undeclared'>;
  origins: string[];
}

export class PermissionLedger {
  private records = new Map<string, PermissionRecord>();

  constructor(records: PermissionRecord[] = []) {
    for (const row of records) this.records.set(this.recordKey(row.pluginId, row.principal, row.key), structuredClone(row));
  }

  syncDeclarations(pluginId: string, principal: string, declarations: NmpPermissionDeclaration[]): void {
    const declaredKeys = new Set(declarations.map((item) => item.key));
    for (const [recordKey, record] of this.records) {
      if (record.pluginId === pluginId && record.principal === principal && !declaredKeys.has(record.key)) {
        this.records.delete(recordKey);
      }
    }
  }

  status(
    pluginId: string,
    principal: string,
    declarations: NmpPermissionDeclaration[],
    key: string
  ): PermissionStatus {
    const declaration = declarations.find((item) => item.key === key);
    if (!declaration) return 'undeclared';
    const record = this.records.get(this.recordKey(pluginId, principal, key));
    if (!record || record.name !== declaration.name
      || (declaration.origins ?? []).some((origin) => !record.origins.includes(origin))) return 'prompt';
    return record.status;
  }

  grant(
    pluginId: string,
    principal: string,
    declarations: NmpPermissionDeclaration[],
    keys: string[]
  ): void {
    for (const key of keys) {
      const declaration = declarations.find((item) => item.key === key);
      if (!declaration) continue;
      this.records.set(this.recordKey(pluginId, principal, key), {
        pluginId,
        principal,
        key,
        name: declaration.name,
        status: 'granted',
        origins: [...(declaration.origins ?? [])],
      });
    }
  }

  revoke(pluginId: string, principal: string, key: string): boolean {
    const record = this.records.get(this.recordKey(pluginId, principal, key));
    if (!record) return false;
    record.status = 'denied';
    return true;
  }

  requiredGranted(
    pluginId: string,
    principal: string,
    declarations: NmpPermissionDeclaration[]
  ): boolean {
    return declarations.every(
      (declaration) =>
        !declaration.required ||
        this.status(pluginId, principal, declarations, declaration.key) === 'granted'
    );
  }

  canRequestOrigin(
    pluginId: string,
    principal: string,
    declarations: NmpPermissionDeclaration[],
    key: string,
    origin: string
  ): boolean {
    const declaration = declarations.find((item) => item.key === key);
    if (!declaration || this.status(pluginId, principal, declarations, key) !== 'granted') return false;
    const normalized = normalizeOrigin(origin);
    const grant = this.records.get(this.recordKey(pluginId, principal, key));
    return normalized !== null && declaration.origins?.includes(normalized) === true && grant?.origins.includes(normalized) === true;
  }

  recordsFor(pluginId: string, principal: string): PermissionRecord[] {
    return [...this.records.values()]
      .filter((record) => record.pluginId === pluginId && record.principal === principal)
      .map((record) => ({ ...record, origins: [...record.origins] }));
  }

  private recordKey(pluginId: string, principal: string, key: string): string {
    return `${pluginId}\u0000${principal}\u0000${key}`;
  }
}
