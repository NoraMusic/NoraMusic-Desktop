import { randomUUID } from 'node:crypto';
import { EMPTY_CLOUD_STATE, type CloudAccount, type CloudConnection, type CloudState, type CloudSubscription } from '../../shared/cloud';
import type { SettingsService } from '../settings/settingsService';
import type { DesktopStorage, StorageEntry } from '../library/storage';
import type { HistoryRecord, LibraryService } from '../library/libraryService';
import type { CredentialStore } from '../security/credentialStore';
import { HostError, invalid, record, text } from '../runtime/hostError';
import { applyCloudCollections } from './applyCloudCollections';
import { CloudApi, CloudHttpError, CLOUD_ROUTES, badCloudResponse, cloudBase, object, parseAccount, parseTokens, type CloudAvatarImage, type SessionTokens } from './cloudApi';
import {
  chunks, cloudSubscriptions, cloudTrack, entityKey, isSubscription, isVersion, keyHash, legacyRows, parseSnapshot, planSync, projectLibrary, same, v2Operations,
  type Baseline, type EntityMap, type Pending, type RecentRoomData, type Row,
} from './cloudEntities';

interface SignedIn { account: CloudAccount; tokens: SessionTokens; instance: string; base: string }
interface CachedAvatar { session: SignedIn; id: string; hash: string; image: CloudAvatarImage }
interface SyncDocument {
  partition: string; lastSyncedAt: string | null; baseline: Baseline[]; pending: Pending[];
  inheritedKeys?: string[];
  recentHistory?: HistoryRecord[];
  recentRooms?: RecentRoomData[];
}
interface RecentRoomsBridge {
  read: () => RecentRoomData[];
  apply: (rooms: readonly RecentRoomData[]) => void;
}
interface SyncOptions { playlists: boolean; subscriptions: boolean }
const NAMESPACE = 'cloud-sync';
const RETRY = [30_000, 120_000, 600_000, 3_600_000, 86_400_000];
const POLL = 5 * 60_000;

export class CloudSyncService {
  private state: CloudState = { ...EMPTY_CLOUD_STATE };
  private signedIn?: SignedIn;
  private avatarImage?: CachedAvatar;
  private document?: SyncDocument;
  private deviceId = `dev_${randomUUID()}`;
  private libraryPartition?: string;
  private authTask?: Promise<unknown>;
  private run?: Promise<CloudState>;
  private refreshTask?: Promise<void>;
  private syncAbort?: AbortController;
  private shutdown = new AbortController();
  private timer?: ReturnType<typeof setTimeout>;
  private failures = 0;
  private options: SyncOptions;
  private subscriptionDigest = '';
  private recentRoomsBridge?: RecentRoomsBridge;

  constructor(private readonly api: CloudApi, private readonly settings: SettingsService, private readonly credentials: CredentialStore,
    private readonly storage: DesktopStorage, private readonly library: LibraryService,
    private readonly localSubscriptions: () => Array<Omit<CloudSubscription, 'installed'>>,
    private readonly publish: (state: CloudState) => void) {
    this.options = this.syncOptions();
  }

  setRecentRoomsBridge(bridge: RecentRoomsBridge): void {
    this.recentRoomsBridge = bridge;
    this.publishRecentRooms();
  }

  snapshot(): CloudState { return structuredClone(this.state); }

  readAccountAvatar(id: string): CloudAvatarImage | undefined {
    const cached = this.avatarImage;
    if (cached?.id === id && cached.session === this.signedIn && !this.shutdown.signal.aborted) return cached.image;
  }

  identity(): string | null {
    const session = this.signedIn;
    return session ? keyHash(JSON.stringify([session.base, session.instance, session.account.id])) : null;
  }

  /** Keep token rotation and server identity checks in the cloud service, including for WebSocket upgrades. */
  async withAuthenticatedSession<T>(
    operation: (base: string, access: string, accountId: string, signal: AbortSignal) => Promise<T>,
    requestSignal: AbortSignal,
  ): Promise<T> {
    this.base();
    const signedIn = this.signedIn;
    if (!signedIn) throw new HostError('UNKNOWN', '请先登录云账号。');
    if (this.authTask) throw new HostError('UNKNOWN', '账号设置正在更新，请重试。', true);
    const signal = AbortSignal.any([requestSignal, this.shutdown.signal]);
    const run = () => {
      signal.throwIfAborted();
      if (this.signedIn !== signedIn || this.settings.snapshot().cloudServerUrl !== signedIn.base) {
        throw new HostError('CANCELLED', '云账号已切换。');
      }
      return operation(signedIn.base, signedIn.tokens.accessToken, signedIn.account.id, signal);
    };
    const connection = await this.probeSaved(signedIn.base, signal);
    if (connection.serverInstanceId !== signedIn.instance) throw new HostError('UNKNOWN', '服务器实例已更换，请重新登录。');
    try {
      const initialAccess = signedIn.tokens.accessToken;
      try { return await run(); }
      catch (error) {
        if (!(error instanceof CloudHttpError && error.status === 401) || signal.aborted || this.signedIn !== signedIn) throw error;
        await this.refreshSession(signedIn, initialAccess, this.shutdown.signal);
        return await run();
      }
    } catch (error) {
      if (error instanceof CloudHttpError && error.status === 401 && this.signedIn === signedIn && !this.authTask) await this.clearSession();
      throw error;
    }
  }

  roomRequest(path: string, signal: AbortSignal, payload?: object): Promise<unknown> {
    return this.withAuthenticatedSession((base, token, _account, scopedSignal) =>
      this.api.call(base, path, { token, signal: scopedSignal, ...(payload && { method: 'POST', payload }) }), signal);
  }

  async restore(): Promise<void> {
    this.options = this.syncOptions();
    const [identity] = await this.storage.read<{ id: string; libraryPartition?: string }>('cloud-device');
    if (identity?.id && /^dev_[\w-]{1,120}$/.test(identity.id)) this.deviceId = identity.id;
    else await this.storage.write([{ namespace: 'cloud-device', id: 'active', value: { id: this.deviceId } }]);
    this.libraryPartition = identity?.libraryPartition;
    const base = this.settings.snapshot().cloudServerUrl;
    if (!base) return;
    await this.credentials.unlock('cloud');
    const raw = this.credentials.get('cloud', base);
    if (!raw) return;
    try {
      const row = object(JSON.parse(raw));
      if (typeof row?.instance !== 'string' || !row.instance) return;
      this.signedIn = { base, instance: row.instance, account: parseAccount(row.account), tokens: parseTokens(row.tokens) };
    } catch { return; }
    await this.loadDocument(this.signedIn);
    this.update({ account: this.signedIn.account, sessionPersistent: true });
    if (this.enabled()) this.schedule(0, true);
    else void this.account().catch(() => {});
  }

  testServer(input?: unknown): Promise<CloudConnection> {
    return this.api.probe(this.base(input), this.shutdown.signal);
  }

  saveServer(input: unknown): Promise<CloudState> {
    const base = this.base(input);
    return this.auth(async () => {
      const connection = await this.api.probe(base, this.shutdown.signal);
      const sameServer = !this.signedIn || this.signedIn.base === base && this.signedIn.instance === connection.serverInstanceId;
      if (!sameServer) await this.clearSession();
      await this.settings.patch({ cloudServerUrl: base });
      this.update({ connection, connectionError: null });
      return this.snapshot();
    });
  }

  signIn(input: unknown, register = false): Promise<CloudState> {
    const credentials = readLogin(input, register);
    return this.auth(async () => {
      const base = this.base();
      const connection = await this.probeSaved(base, this.shutdown.signal, true);
      const response = object(await this.api.call(base, register ? CLOUD_ROUTES.register : CLOUD_ROUTES.login, {
        method: 'POST', payload: credentials, signal: this.shutdown.signal,
      }));
      const signedIn = { base, instance: connection.serverInstanceId, account: parseAccount(response?.account), tokens: parseTokens(response?.session) };
      await this.saveSession(signedIn);
      this.signedIn = signedIn;
      this.avatarImage = undefined;
      this.failures = 0;
      await this.loadDocument(signedIn);
      this.update({ account: signedIn.account, avatarUrl: null, sessionPersistent: this.credentials.isPersistent('cloud', base),
        phase: 'idle', error: null, entityCount: null });
      await this.refreshAvatar(signedIn, this.shutdown.signal);
      return this.snapshot();
    });
  }

  signOut(): Promise<CloudState> {
    return this.auth(async () => {
      const signedIn = this.signedIn;
      if (!signedIn) return this.snapshot();
      // Revoke the actual session before clearing the device's credentials. An expired server session is already unusable.
      try {
        const connection = await this.probeSaved(signedIn.base, this.shutdown.signal, true);
        if (connection.serverInstanceId === signedIn.instance) {
          await this.protectedCall(signedIn, CLOUD_ROUTES.logout, { method: 'POST', signal: this.shutdown.signal });
        }
      } catch (error) {
        if (!(error instanceof CloudHttpError && error.status === 401)) throw error;
      }
      await this.clearSession();
      return this.snapshot();
    });
  }

  account(): Promise<CloudState> {
    return this.auth(async () => {
      if (this.signedIn) {
        await this.verifyServer(this.signedIn, this.shutdown.signal);
        await this.refreshAccount(this.signedIn, this.shutdown.signal);
      }
      return this.snapshot();
    });
  }

  syncNow(): Promise<CloudState> {
    if (this.run) return this.run;
    if (!this.signedIn) throw new HostError('UNKNOWN', '请先登录云账号。');
    if (this.authTask) throw new HostError('UNKNOWN', '账号设置正在更新。', true);
    if (!this.enabled()) throw new HostError('UNKNOWN', '请至少开启一种同步内容。');
    this.cancelTimer();
    const signedIn = this.signedIn;
    const controller = this.syncAbort = new AbortController();
    const signal = AbortSignal.any([controller.signal, this.shutdown.signal]);
    let delay = POLL;
    const job = this.run = this.sync(signedIn, signal).catch(async (error) => {
      if (signal.aborted) throw new HostError('CANCELLED', '同步已取消。');
      if (error instanceof CloudHttpError && error.status === 401 && this.signedIn === signedIn) await this.clearSession();
      const failure = error instanceof HostError ? error : new HostError('UNKNOWN', '同步失败，请稍后重试。', true);
      delay = failure.retryable ? RETRY[Math.min(this.failures++, RETRY.length - 1)] : POLL;
      this.update({ phase: 'failed', error: failure.message });
      throw failure;
    }).finally(() => {
      if (this.run === job) { this.run = undefined; this.syncAbort = undefined; }
      if (!this.timer) this.schedule(delay);
    });
    return job;
  }

  collectionsChanged(): void { this.schedule(500, true); }

  subscriptionsChanged(): void {
    const digest = JSON.stringify(this.localSubscriptions().map(({ kind, name, url }) => [kind, name, url]));
    if (digest === this.subscriptionDigest) return;
    this.subscriptionDigest = digest;
    if (this.options.subscriptions) this.schedule(500, true);
    this.publishSubscriptions();
  }

  settingsChanged(): void {
    const next = this.syncOptions();
    if (this.options.playlists === next.playlists && this.options.subscriptions === next.subscriptions) return;
    this.options = next;
    this.syncAbort?.abort();
    this.cancelTimer();
    this.publishRecentHistory();
    this.publishRecentRooms();
    this.publishSubscriptions();
    this.update({ phase: 'idle', error: null });
    this.schedule(250, true);
  }

  resume(): void { this.schedule(0, true); }

  async close(): Promise<void> {
    this.shutdown.abort();
    this.cancelTimer();
    await Promise.allSettled([this.run, this.authTask]);
  }

  private async sync(signedIn: SignedIn, signal: AbortSignal): Promise<CloudState> {
    this.update({ phase: 'syncing', error: null });
    await this.verifyServer(signedIn, signal);
    await this.refreshAccount(signedIn, signal);
    const doc = this.document!;
    const scope = this.options;
    const baseline = new Map(doc.baseline.map((entry) => [entityKey(entry.row), entry]));
    const include = (type: Row['type']) => isSubscription(type) ? scope.subscriptions : scope.playlists;
    const initial = this.localEntities(scope);
    const inherited = new Set(doc.inheritedKeys);
    const summaryRaw = await this.protectedCall(signedIn, CLOUD_ROUTES.summary, { signal });
    const summary = object(summaryRaw);
    if (!isVersion(summary?.serverCursor) || !isVersion(summary.entityCount)) throw badCloudResponse();
    for (let attempt = 0; attempt < 3; attempt++) {
      signal.throwIfAborted();
      const remote = await this.remoteEntities(signedIn, scope, signal);
      const { rows, cursor } = remote;
      this.addLegacyTombstones(rows, baseline, scope);
      const pending = new Map(this.document!.pending.filter(({ entity }) => include(entity.type)).map((entry) => [entityKey(entry.entity), entry]));
      const withheld = doc.pending.filter(({ entity }) => !include(entity.type));
      const onDevice = new Map(initial);
      for (const key of inherited) {
        // A persisted operation was queued while this account was active.
        const queued = pending.get(key)?.local;
        if (queued) onDevice.set(key, queued);
        else onDevice.delete(key);
      }
      const activeBaseline = new Map([...baseline].filter(([key, value]) => include(value.row.type) && (!inherited.has(key) || pending.has(key))));
      const plan = planSync(onDevice, rows, activeBaseline, pending);
      await this.store({ ...doc, pending: [...withheld, ...plan] });
      this.update({ pendingCount: plan.length });
      try {
        await this.upload(signedIn, plan, cursor, !doc.lastSyncedAt, signal);
      } catch (error) {
        if (error instanceof CloudHttpError && (error.status === 409 || error.serverCode === 'SYNC_CURSOR_EXPIRED'
          || error.status === 404 && error.serverCode === 'NOT_FOUND') && attempt < 2) continue;
        throw error;
      }
      const snapshot = plan.length ? await this.remoteEntities(signedIn, scope, signal) : remote;
      const final = snapshot.rows;
      const recentTracks = scope.playlists ? snapshot.recents.map(({ track, playedAtMs }) => ({ item: cloudTrack(track), playedAtMs })) : [];
      const recentHistory = scope.playlists ? recentTracks.map(({ item: { track }, playedAtMs }) => ({
        playId: `cloud-recent:${track.id}:${playedAtMs}`, trackId: track.id, playedAtMs,
      })) : doc.recentHistory;
      const recentRooms = scope.playlists
        ? [...final.values()]
          .flatMap((row) => row.type === 'room-recent' && row.value ? [row.value] : [])
          .sort((a, b) => b.lastSeenAtMs - a.lastSeenAtMs)
          .slice(0, 20)
        : doc.recentRooms;
      this.addLegacyTombstones(final, baseline, scope);
      // A legacy delete may remove a playlist added in this very snapshot and missing from the old baseline.
      for (const { entity, baseVersion } of plan) {
        if (entity.type === 'legacy-playlist' && !entity.value && !final.has(entityKey(entity))) {
          final.set(entityKey(entity), { ...entity, version: baseVersion + 1 });
        }
      }
      let updated = doc;
      await this.library.applyCloudCollections(() => {
        signal.throwIfAborted();
        const current = this.localEntities(scope);
        const visible = new Map(final);
        for (const key of inherited) if (!final.get(key)?.value && !pending.has(key)) visible.delete(key);
        const stillInherited = [...inherited].filter((key) => {
          const type = key.slice(0, key.indexOf('/')) as Row['type'];
          if (!include(type)) return true;
          return final.get(key)?.value ? !same(initial.get(key), current.get(key)) : current.has(key);
        });
        const changes = applyCloudCollections(this.library, initial, current, visible, baseline, (mirror) => {
          updated = { ...doc, lastSyncedAt: new Date().toISOString(), baseline: mirror, pending: withheld, inheritedKeys: stillInherited, recentHistory, recentRooms };
          return this.entry(updated);
        });
        changes.tracks.push(...recentTracks.map(({ item }) => item));
        return changes;
      });
      this.document = updated;
      this.publishRecentHistory();
      this.publishRecentRooms();
      signal.throwIfAborted();
      this.failures = 0;
      this.update({ phase: 'synced', lastSyncedAt: updated.lastSyncedAt, pendingCount: withheld.length, entityCount: summary.entityCount });
      this.publishSubscriptions();
      return this.snapshot();
    }
    throw new HostError('STALE_REVISION', '云数据正在变更，请再次同步。', true);
  }

  private async remoteEntities(signedIn: SignedIn, options: SyncOptions, signal: AbortSignal) {
    // The current Go v2 batch always returns empty changes and its cursor is the max per-entity version.
    // Read a snapshot on every sync so updates to a lower-version entity are seen, including deletions.
    const snapshot = parseSnapshot(await this.protectedCall(signedIn, CLOUD_ROUTES.snapshot, { signal }));
    for (const [key, row] of snapshot.rows) {
      if (isSubscription(row.type) ? !options.subscriptions : !options.playlists) snapshot.rows.delete(key);
    }
    if (!options.playlists) return snapshot;
    let legacy = legacyRows(await this.protectedCall(signedIn, CLOUD_ROUTES.playlists, { signal }));
    if (legacy.length >= 200) {
      const complete = object(await this.protectedCall(signedIn, CLOUD_ROUTES.playlistSnapshot, { signal }));
      legacy = legacyRows(complete?.playlists);
    }
    for (const row of legacy) snapshot.rows.set(entityKey(row), row);
    return snapshot;
  }

  private addLegacyTombstones(rows: EntityMap<Row>, baseline: EntityMap<Baseline>, options: SyncOptions): void {
    if (!options.playlists) return;
    for (const [key, { row }] of baseline) {
      if (row.type === 'legacy-playlist' && !rows.has(key)) {
        rows.set(key, { ...row, value: null, version: row.version + (row.value ? 1 : 0) });
      }
    }
  }

  private async upload(signedIn: SignedIn, plan: Pending[], cursor: number, registerDevice: boolean, signal: AbortSignal): Promise<void> {
    const operations = v2Operations(plan.filter(({ entity }) => entity.type !== 'legacy-playlist'));
    const batches = chunks(operations, (item) => Buffer.byteLength(JSON.stringify(item)));
    if (!batches.length && registerDevice) batches.push([]);
    for (const batch of batches) {
      const result = object(await this.protectedCall(signedIn, CLOUD_ROUTES.batch, { method: 'POST', signal,
        payload: { deviceId: this.deviceId, cursor, clientSchemaVersion: 1, operations: batch, events: [] },
      }));
      if (!Array.isArray(result?.ackedOperationIds) || !isVersion(result.nextCursor) || !Array.isArray(result.conflicts)) throw badCloudResponse();
      if (result.conflicts.length) throw new CloudHttpError(409, 'VERSION_CONFLICT');
      const acknowledged = new Set(result.ackedOperationIds);
      if (batch.some(({ operationId }) => !acknowledged.has(operationId))) throw badCloudResponse();
      cursor = result.nextCursor;
    }
    for (const change of plan) {
      const { entity, baseVersion, id } = change;
      if (entity.type !== 'legacy-playlist') continue;
      const route = `${CLOUD_ROUTES.playlists}/${encodeURIComponent(entity.id)}`;
      const operationId = id;
      if (!entity.value) {
        await this.protectedCall(signedIn, route, { method: 'DELETE', signal, payload: { operationId, baseVersion } });
      } else {
        const { title, description, tracks } = entity.value;
        if (tracks.length > 500) throw new HostError('UNKNOWN', '旧版云歌单最多支持 500 首歌曲。');
        const entries = tracks.map((snapshot, position) => ({ trackKey: snapshot.key, snapshot, position }));
        await this.protectedCall(signedIn, route, { method: 'PUT', signal, payload: { operationId, baseVersion, title, description, entries } });
      }
    }
  }

  private localEntities(options: SyncOptions): EntityMap {
    const entries = options.playlists ? projectLibrary(this.library) : new Map();
    if (options.playlists && this.recentRoomsBridge) {
      for (const room of this.recentRoomsBridge.read()) {
        entries.set(`room-recent/${room.roomId}`, { type: 'room-recent', id: room.roomId, value: room });
      }
    }
    if (options.subscriptions) for (const subscription of cloudSubscriptions(this.localSubscriptions())) entries.set(entityKey(subscription), subscription);
    return entries;
  }

  private publishSubscriptions(): void {
    const local = new Set(cloudSubscriptions(this.localSubscriptions()).map(entityKey));
    const subscriptions: CloudSubscription[] = [];
    if (this.options.subscriptions) for (const { row } of this.document?.baseline ?? []) {
      if ((row.type === 'plugin-subscription' || row.type === 'source-subscription') && row.value) {
        subscriptions.push({ kind: row.type === 'plugin-subscription' ? 'repository' : 'source', ...row.value, installed: local.has(entityKey(row)) });
      }
    }
    this.update({ subscriptions });
  }

  private publishRecentHistory(): void {
    this.library.setCloudHistory((this.options.playlists && this.document?.recentHistory) || []);
  }

  private publishRecentRooms(): void {
    this.recentRoomsBridge?.apply((this.options.playlists && this.document?.recentRooms) || []);
  }

  private async refreshAccount(signedIn: SignedIn, signal: AbortSignal): Promise<void> {
    const account = parseAccount(await this.protectedCall(signedIn, CLOUD_ROUTES.account, { signal }));
    if (account.id !== signedIn.account.id) throw new HostError('UNKNOWN', '服务器返回了不同的账号。');
    const avatarChanged = JSON.stringify(account.avatar) !== JSON.stringify(signedIn.account.avatar);
    if (avatarChanged || account.nickname !== signedIn.account.nickname || account.email !== signedIn.account.email) {
      await this.saveSession({ ...signedIn, account });
      signedIn.account = account;
      if (avatarChanged) this.avatarImage = undefined;
      this.update({ account, ...(avatarChanged && { avatarUrl: null }) });
    }
    await this.refreshAvatar(signedIn, signal);
  }

  private async refreshAvatar(signedIn: SignedIn, signal: AbortSignal): Promise<void> {
    const avatar = signedIn.account.avatar;
    const cached = this.avatarImage;
    if (avatar?.kind !== 'custom' || (cached?.session === signedIn && cached.hash === avatar.hash)) return;
    try {
      const image = await this.protectedRequest(signedIn, signal, (token) =>
        this.api.downloadAvatar(signedIn.base, token, avatar.hash, signal));
      if (signal.aborted || this.signedIn !== signedIn) return;
      const id = randomUUID();
      this.avatarImage = { id, session: signedIn, hash: avatar.hash, image };
      this.update({ avatarUrl: `app://noramusic/account-avatar/${id}` });
    } catch {
      // Photos can lag behind their metadata or be temporarily unavailable.
      // Use the default avatar and retry on the next account or sync request.
    }
  }

  private protectedCall(signedIn: SignedIn, path: string, options: Parameters<CloudApi['call']>[2] = {}): Promise<unknown> {
    return this.protectedRequest(signedIn, options.signal, (token) => this.api.call(signedIn.base, path, { ...options, token }));
  }

  private async protectedRequest<T>(signedIn: SignedIn, signal: AbortSignal | undefined, request: (token: string) => Promise<T>): Promise<T> {
    // Never send persisted credentials until the server instance has been checked after startup.
    const connection = await this.probeSaved(signedIn.base, signal);
    if (connection.serverInstanceId !== signedIn.instance) throw new HostError('UNKNOWN', '服务器实例已更换，请重新登录。');
    const access = signedIn.tokens.accessToken;
    try {
      return await request(access);
    } catch (error) {
      if (!(error instanceof CloudHttpError && error.status === 401)) throw error;
      await this.refreshSession(signedIn, access, signal);
      return request(signedIn.tokens.accessToken);
    }
  }

  private async refreshSession(signedIn: SignedIn, previousAccess: string, signal?: AbortSignal): Promise<void> {
    if (this.refreshTask) return this.refreshTask;
    if (signedIn.tokens.accessToken !== previousAccess) return;
    const task = this.refreshTask = (async () => {
      const response = object(await this.api.call(signedIn.base, CLOUD_ROUTES.refresh, { method: 'POST', signal,
        payload: { refreshToken: signedIn.tokens.refreshToken },
      }));
      if (response?.accountId !== signedIn.account.id) throw badCloudResponse();
      const tokens = parseTokens(response.session);
      if (this.signedIn !== signedIn) throw new HostError('CANCELLED', '云账号已切换。');
      await this.saveSession({ ...signedIn, tokens });
      signedIn.tokens = tokens;
      this.update({ sessionPersistent: this.credentials.isPersistent('cloud', signedIn.base) });
    })();
    try { await task; }
    finally { if (this.refreshTask === task) this.refreshTask = undefined; }
  }

  private saveSession(signedIn: SignedIn): Promise<void> {
    return this.credentials.set('cloud', signedIn.base, JSON.stringify({ account: signedIn.account, tokens: signedIn.tokens, instance: signedIn.instance }));
  }

  private async clearSession(): Promise<void> {
    await this.credentials.set('cloud', '', null);
    this.signedIn = undefined;
    this.avatarImage = undefined;
    this.document = undefined;
    this.publishRecentHistory();
    this.publishRecentRooms();
    this.update({ ...EMPTY_CLOUD_STATE, connection: this.state.connection, connectionError: this.state.connectionError });
  }

  private async probeSaved(base: string, signal?: AbortSignal, force = false): Promise<CloudConnection> {
    if (!force && this.state.connection && this.settings.snapshot().cloudServerUrl === base) return this.state.connection;
    try {
      const connection = await this.api.probe(base, signal);
      signal?.throwIfAborted();
      this.update({ connection, connectionError: null });
      return connection;
    } catch (error) {
      if (!signal?.aborted) this.update({ connection: null, connectionError: error instanceof HostError ? error.message : '无法连接云服务器。' });
      throw error;
    }
  }

  private async verifyServer(session: SignedIn, signal: AbortSignal): Promise<void> {
    const connection = await this.probeSaved(session.base, signal, true);
    if (connection.serverInstanceId === session.instance) return;
    await this.clearSession();
    throw new HostError('UNKNOWN', '服务器实例已更换，请重新登录。');
  }

  private auth<T>(work: () => Promise<T>): Promise<T> {
    if (this.authTask) throw new HostError('UNKNOWN', '账号设置正在更新。', true);
    this.cancelTimer();
    this.syncAbort?.abort();
    const running = this.run;
    const task = this.authTask = (async () => {
      await running?.catch(() => {});
      try {
        return await work();
      } catch (error) {
        if (error instanceof CloudHttpError && error.status === 401 && error.serverCode === 'AUTH_EXPIRED') await this.clearSession();
        throw error;
      }
    })();
    return task.finally(() => {
      if (this.authTask === task) this.authTask = undefined;
      if (this.state.phase === 'syncing') this.update({ phase: 'idle' });
      this.schedule(0, true);
    });
  }

  private async loadDocument(session: SignedIn): Promise<void> {
    const partition = keyHash(JSON.stringify([session.base, session.instance, session.account.id]));
    const docs = await this.storage.read<SyncDocument>(NAMESPACE);
    let document = docs.find((entry) => entry.partition === partition) ?? { partition, lastSyncedAt: null, baseline: [], pending: [] };
    if (this.libraryPartition !== partition) {
      if (this.libraryPartition || docs.some((entry) => entry.partition !== partition)) {
        const local = this.localEntities({ playlists: true, subscriptions: true });
        // The library stays on this device when accounts change. Only new local
        // content and this account's own cloud content can sync automatically.
        document = { ...document, inheritedKeys: [...new Set([
          ...(document.inheritedKeys ?? []), ...local.keys(), ...document.baseline.map(({ row }) => entityKey(row)),
        ])] };
      }
      await this.storage.write([
        { namespace: 'cloud-device', id: 'active', value: { id: this.deviceId, libraryPartition: partition } },
        this.entry(document),
      ]);
      this.libraryPartition = partition;
    }
    this.document = document;
    this.publishRecentHistory();
    this.publishRecentRooms();
    this.update({ pendingCount: document.pending.length, lastSyncedAt: document.lastSyncedAt });
    this.publishSubscriptions();
  }

  private async store(document: SyncDocument): Promise<void> { await this.storage.write([this.entry(document)]); this.document = document; }
  private entry(doc: SyncDocument): StorageEntry { return { namespace: NAMESPACE, id: doc.partition, value: doc }; }
  private enabled(): boolean { return this.options.playlists || this.options.subscriptions; }
  private syncOptions(): SyncOptions {
    const settings = this.settings.snapshot();
    return { playlists: settings.cloudSyncPlaylists, subscriptions: settings.cloudSyncPlugins };
  }
  private base(input?: unknown): string {
    const url = input === undefined ? this.settings.snapshot().cloudServerUrl : text(record(input).url, 2048);
    if (!url) throw new HostError('UNKNOWN', '请先配置云服务器。');
    return cloudBase(url);
  }
  private cancelTimer(): void { clearTimeout(this.timer); this.timer = undefined; }

  private schedule(delay: number, replace = false): void {
    if (!this.signedIn || !this.enabled() || this.shutdown.signal.aborted || this.authTask || !replace && this.timer) return;
    this.cancelTimer();
    this.timer = setTimeout(() => {
      this.timer = undefined;
      if (this.run) { this.schedule(500); return; }
      void this.syncNow().catch(() => {});
    }, delay);
    this.timer.unref();
  }

  private update(patch: Partial<CloudState>): void { this.state = { ...this.state, ...patch }; this.publish(this.snapshot()); }
}

function readLogin(input: unknown, register: boolean) {
  const value = record(input);
  const email = text(value.email, 254).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+$/.test(email)) invalid('请输入有效的邮箱。');
  const password = value.password;
  if (typeof password !== 'string' || !password || Buffer.byteLength(password) > 256 || register && Buffer.byteLength(password) < 12) {
    invalid(register ? '密码长度需为 12 至 256 字节。' : '请输入云账号密码。');
  }
  return { email, password, ...(register && { inviteCode: text(value.inviteCode, 512) }) };
}
