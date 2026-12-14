import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryDesktopClient } from '../client/MemoryDesktopClient';

describe('MemoryDesktopClient (DesktopClient contract)', () => {
  let client: MemoryDesktopClient;

  afterEach(() => {
    client?.dispose();
    vi.unstubAllGlobals();
  });

  it('bootstraps in paused state and plays local files even when online source is deactivated', async () => {
    client = new MemoryDesktopClient({ persist: false });
    const boot = await client.app.bootstrap();
    expect(boot.ok).toBe(true);
    if (!boot.ok) return;

    expect(boot.data.player.status).toBe('paused');
    expect(boot.data.library.local.tracks.length).toBeGreaterThan(0);

    // Deactivate online LX source
    await client.sources.deactivate();

    // Remote track should fail with SOURCE_REQUIRED
    const remoteTrack = boot.data.queue.upcoming.find((i) => i.track.key.kind === 'remote');
    expect(remoteTrack).toBeDefined();
    const remoteRes = await client.player.playTrack({ key: remoteTrack!.track.key });
    expect(remoteRes.ok).toBe(false);
    if (!remoteRes.ok) {
      expect(remoteRes.error.code).toBe('SOURCE_REQUIRED');
      expect(remoteRes.error.action).toBe('chooseSource');
    }

    // Local valid track should play offline without any source
    const localOkTrack = boot.data.library.local.tracks.find((t) => !t.localFileMissing);
    expect(localOkTrack).toBeDefined();
    const localRes = await client.player.playTrack({ key: localOkTrack!.key });
    expect(localRes.ok).toBe(true);
    if (localRes.ok) {
      expect(localRes.data.status).toBe('playing');
      expect(localRes.data.seekable).toBe(true);
    }
  });

  it('flags missing local file and allows relocating while preserving fileId', async () => {
    client = new MemoryDesktopClient({ persist: false });
    const boot = await client.app.bootstrap();
    if (!boot.ok) throw new Error('bootstrap failed');

    const missing = boot.data.library.local.tracks.find((t) => t.localFileMissing);
    expect(missing).toBeDefined();
    if (!missing || missing.key.kind !== 'local') return;

    const failPlay = await client.player.playTrack({ key: missing.key });
    expect(failPlay.ok).toBe(false);
    if (!failPlay.ok) expect(failPlay.error.code).toBe('LOCAL_FILE_MISSING');

    const relocated = await client.library.relocateLocalFile({
      fileId: missing.key.fileId,
      newDisplayPath: 'D:/Music/稻香.flac',
    });
    expect(relocated.ok).toBe(true);

    const retryPlay = await client.player.playTrack({ key: missing.key });
    expect(retryPlay.ok).toBe(true);
  });

  it('handles multi-catalog partial search failure and retries failed provider', async () => {
    client = new MemoryDesktopClient({
      persist: false,
      failingSearchPluginIds: ['p_cat_qq'],
    });

    const res = await client.catalog.search({
      query: '周杰伦',
      scope: { kind: 'all' },
      cursor: null,
      requestId: 'req_1',
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.data.partialError?.code).toBe('CATALOG_PARTIAL_ERROR');
    const qqStatus = res.data.providers.find((p) => p.pluginId === 'p_cat_qq');
    const healthyReady = res.data.providers.some(
      (p) => p.pluginId !== 'p_cat_qq' && p.status === 'ready'
    );
    expect(qqStatus?.status).toBe('error');
    expect(healthyReady).toBe(true);
    expect(res.data.items.length).toBeGreaterThan(0);

    // Retry failing provider
    const retryRes = await client.catalog.search({
      query: '周杰伦',
      scope: { kind: 'all' },
      cursor: null,
      requestId: 'req_2',
      retryPluginId: 'p_cat_qq',
    });
    expect(retryRes.ok).toBe(true);
    if (!retryRes.ok) return;
    expect(retryRes.data.partialError).toBeNull();
  });

  it('separates plugin install from enable, enforces permission confirmation, and supports update & rollback', async () => {
    client = new MemoryDesktopClient({ persist: false });

    // Install store plugin -> installedDisabled
    const inst = await client.plugins.installFromStore({ pluginId: 'p_cat_ytm' });
    expect(inst.ok).toBe(true);
    if (!inst.ok) return;
    const ytm = inst.data.plugins.find((p) => p.id === 'p_cat_ytm');
    expect(ytm?.installed).toBe(true);
    expect(ytm?.desiredEnabled).toBe(false);
    expect(ytm?.state).toBe('installedDisabled');

    // Enabling without granting required permission fails with PLUGIN_PERMISSION_REQUIRED
    const enFail = await client.plugins.setEnabled({ pluginId: 'p_cat_ytm', enabled: true });
    expect(enFail.ok).toBe(false);
    if (!enFail.ok) expect(enFail.error.code).toBe('PLUGIN_PERMISSION_REQUIRED');

    // Granting permission enables plugin
    const enOk = await client.plugins.setEnabled({
      pluginId: 'p_cat_ytm',
      enabled: true,
      grantedPermissionKeys: ['catalog-http'],
    });
    expect(enOk.ok).toBe(true);
    if (enOk.ok) {
      const enabledYtm = enOk.data.plugins.find((p) => p.id === 'p_cat_ytm');
      expect(enabledYtm?.desiredEnabled).toBe(true);
      expect(enabledYtm?.state).toBe('ready');
    }

    // Update p_cat_ncm requires new permission confirmation first
    const updNeedPerm = await client.plugins.updatePlugin({ pluginId: 'p_cat_ncm' });
    expect(updNeedPerm.ok).toBe(false);
    if (!updNeedPerm.ok) expect(updNeedPerm.error.code).toBe('PLUGIN_PERMISSION_REQUIRED');

    const updOk = await client.plugins.updatePlugin({
      pluginId: 'p_cat_ncm',
      approveNewPermissions: true,
    });
    expect(updOk.ok).toBe(true);
    if (updOk.ok) {
      const ncm = updOk.data.plugins.find((p) => p.id === 'p_cat_ncm');
      expect(ncm?.version).toBe('2.1.0');
      expect(ncm?.previousVersion).toBe('2.0.0');
    }

    // Rollback restores previous version
    const rbOk = await client.plugins.rollbackPlugin({ pluginId: 'p_cat_ncm' });
    expect(rbOk.ok).toBe(true);
    if (rbOk.ok) {
      const ncm = rbOk.data.plugins.find((p) => p.id === 'p_cat_ncm');
      expect(ncm?.version).toBe('2.0.0');
    }
  });

  it('adds an authorized source to the enabled list and supports reordering and targeted deactivation', async () => {
    client = new MemoryDesktopClient({ persist: false });
    const imported = await client.sources.importFromUrl({
      url: 'https://sources.example.com/lx-v2.js',
      name: '自定义 LX 源',
    });
    expect(imported.ok).toBe(true);
    if (!imported.ok) return;

    const actNeedPerm = await client.sources.activate({ sourceId: imported.data.id });
    expect(actNeedPerm.ok).toBe(false);
    if (!actNeedPerm.ok) expect(actNeedPerm.error.code).toBe('PLUGIN_PERMISSION_REQUIRED');

    await client.sources.approveOrigins({
      sourceId: imported.data.id,
      origins: imported.data.pendingOrigins,
    });

    const actOk = await client.sources.activate({ sourceId: imported.data.id });
    if (!actOk.ok) throw new Error(actOk.error.message);
    expect(actOk.data.sources.filter((s) => s.active).map((s) => s.id)).toEqual(['s_lx_main', imported.data.id]);
    expect(actOk.data.activeSourceIds).toEqual(['s_lx_main', imported.data.id]);
    expect(await client.sources.activate({ sourceId: imported.data.id })).toEqual(actOk);
    expect(await client.sources.reorderActive({ sourceIds: ['s_lx_main', 's_lx_main'] })).toMatchObject({ ok: false });
    expect(await client.sources.reorderActive({ sourceIds: [imported.data.id, 's_lx_main'] })).toMatchObject({
      ok: true, data: { activeSourceId: imported.data.id, activeSourceIds: [imported.data.id, 's_lx_main'] },
    });
    expect(await client.sources.deactivate({ sourceId: imported.data.id })).toMatchObject({
      ok: true, data: { activeSourceId: 's_lx_main', activeSourceIds: ['s_lx_main'] },
    });
  });

  it('plays through a lower priority source when the preferred one does not cover the platform', async () => {
    client = new MemoryDesktopClient({ persist: false });
    const boot = await client.app.bootstrap();
    if (!boot.ok) throw new Error(boot.error.message);
    const backup = boot.data.sources.sources.find(({ id }) => id === 's_lx_bak')!;
    await client.sources.approveOrigins({ sourceId: backup.id, origins: backup.pendingOrigins });
    await client.sources.activate({ sourceId: backup.id });
    await client.sources.reorderActive({ sourceIds: [backup.id, 's_lx_main'] });
    const tx = boot.data.queue.upcoming.find(({ track }) => track.key.kind === 'remote' && track.key.platform === 'tx')!;
    const playing = await client.player.playTrack({ key: tx.track.key });
    if (!playing.ok) throw new Error(playing.error.message);
    expect(playing.data.status).toBe('playing');
    await client.sources.deactivate({ sourceId: backup.id });
    expect(await client.app.bootstrap()).toMatchObject({ ok: true, data: { player: playing.data } });
    await client.sources.deactivate();
    expect(await client.app.bootstrap()).toMatchObject({ ok: true, data: { player: { status: 'paused' } } });
  });

  it('reads the old preview selection and restores imported sources in their new priority order', async () => {
    const stored = new Map([['noramusic.desktop.v1.state', JSON.stringify({ activeSourceId: 's_lx_main' })]]);
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value),
    });
    client = new MemoryDesktopClient();
    expect(await client.sources.list()).toMatchObject({
      ok: true, data: { activeSourceIds: ['s_lx_main'], activeSourceId: 's_lx_main' },
    });
    const imported = await client.sources.importFromFile({ fileName: 'backup.js' });
    if (!imported.ok) throw new Error(imported.error.message);
    const { id, pendingOrigins } = imported.data;
    await client.sources.approveOrigins({ sourceId: id, origins: pendingOrigins });
    await client.sources.activate({ sourceId: id });
    await client.sources.reorderActive({ sourceIds: [id, 's_lx_main'] });
    client.dispose();
    client = new MemoryDesktopClient();
    expect(await client.sources.list()).toMatchObject({
      ok: true, data: { activeSourceIds: [id, 's_lx_main'], activeSourceId: id,
        sources: expect.arrayContaining([expect.objectContaining({ id, active: true })]) },
    });
  });
});
