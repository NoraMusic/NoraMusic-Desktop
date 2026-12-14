import type { DesktopError, TrackSummary } from '../../shared';
import { useDesktopClient, useLibrarySnapshot, usePluginsSnapshot, useSourcesSnapshot, useWindowState } from '../client';
import { useNavigation } from './NavigationContext';
import { permissionSource, sourcePermissionModal } from './sourceSelection';
import { useUI } from './UIContext';

export function useTrackActions() {
  const client = useDesktopClient();
  const { platform } = useWindowState();
  const sources = useSourcesSnapshot();
  const { plugins } = usePluginsSnapshot();
  const library = useLibrarySnapshot();
  const nav = useNavigation();
  const ui = useUI();

  const relocate = async (track: TrackSummary) => {
    if (track.key.kind !== 'local') return;
    const { fileId } = track.key;
    if (client.isElectron) {
      const result = await client.library.relocateLocalFile({ fileId });
      if (result.ok) ui.showToast(`已重新定位「${track.title}」`);
      else if (result.error.code !== 'CANCELLED') ui.showToast(result.error.message);
    } else {
      ui.openModal({ kind: 'relocateLocalFile', fileId, trackTitle: track.title, oldPath: track.localDisplayPath });
    }
  };

  const reportError = (error: DesktopError, track?: TrackSummary) => {
    if (error.code === 'CANCELLED') return;
    ui.showToast(error.message);
    switch (error.action) {
      case 'chooseSource':
        nav.openSettingsTab('sources');
        break;
      case 'openPlugins':
        nav.openSettingsTab('plugins', 'store', 'source');
        break;
      case 'grantPermission': {
        const source = permissionSource(sources, error, track);
        const target = error.targetId;
        if (target && plugins.some((plugin) => plugin.id === target && plugin.installed)) {
          ui.openModal({ kind: 'pluginPermission', pluginId: target, mode: 'enable' });
        } else if (source) {
          ui.openModal(sourcePermissionModal(source));
        } else {
          nav.openSettingsTab('sources');
        }
        break;
      }
      case 'pickLocalFile': {
        const local = track?.key.kind === 'local' ? track : library.local.tracks.find(({ key }) =>
          key.kind === 'local' && key.fileId === error.targetId);
        if (local) void relocate(local);
        else nav.setLocalTab('missing');
        break;
      }
    }
  };

  return { relocate, reportError, revealLabel: platform === 'macos' ? '在访达中显示' : '在文件夹中显示' };
}
