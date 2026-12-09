import type { ConnectionMeasurement } from './remoteSettings';

export interface CloudSettings {
  cloudServerUrl: string;
  cloudSyncPlaylists: boolean;
  cloudSyncPlugins: boolean;
}

export const DEFAULT_CLOUD_SETTINGS: CloudSettings = {
  cloudServerUrl: '', cloudSyncPlaylists: true, cloudSyncPlugins: true,
};

export type CloudAvatar =
  | { kind: 'preset'; presetId: string }
  | { kind: 'custom'; hash: string };

export interface CloudAccount { id: string; email: string; nickname: string; avatar?: CloudAvatar }
export interface CloudCredentials { email: string; password: string }
export interface CloudRegistration extends CloudCredentials { inviteCode: string }
export interface CloudConnection extends ConnectionMeasurement { serverInstanceId: string; apiVersion: string }
export interface CloudSubscription {
  kind: 'repository' | 'source'; name: string; url: string; installed: boolean;
}
export interface CloudState {
  connection: CloudConnection | null;
  connectionError: string | null;
  account: CloudAccount | null;
  avatarUrl: string | null;
  sessionPersistent: boolean;
  phase: 'idle' | 'syncing' | 'synced' | 'failed';
  lastSyncedAt: string | null;
  error: string | null;
  pendingCount: number;
  entityCount: number | null;
  subscriptions: CloudSubscription[];
}

export const EMPTY_CLOUD_STATE: CloudState = {
  connection: null, connectionError: null, account: null, avatarUrl: null, sessionPersistent: false,
  phase: 'idle', lastSyncedAt: null, error: null, pendingCount: 0, entityCount: null, subscriptions: [],
};
