import { afterEach, describe, expect, it } from 'vitest';
import { MemoryDesktopClient } from '../client/MemoryDesktopClient';

describe('MemoryDesktopClient (DesktopClient contract)', () => {
  let client: MemoryDesktopClient;

  afterEach(() => {
    client?.dispose();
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

  it('enforces single-active LX source and requires origin approval before activating imported source', async () => {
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
    expect(actOk.ok).toBe(true);
    if (actOk.ok) {
      const activeSources = actOk.data.sources.filter((s) => s.active);
      expect(activeSources).toHaveLength(1);
      expect(activeSources[0].id).toBe(imported.data.id);
    }
  });
});
