import type { DesktopError, MusicSourceDTO, SourcesSnapshot, TrackSummary } from '../../shared';

export function enabledSources({ activeSourceIds, sources }: SourcesSnapshot): MusicSourceDTO[] {
  const byId = new Map(sources.map((source) => [source.id, source]));
  return activeSourceIds.flatMap((id) => {
    const source = byId.get(id);
    return source ? [source] : [];
  });
}

export function needsSourcePermission(source: MusicSourceDTO): boolean {
  return source.pendingOrigins.length > 0 || source.handshakeStatus === 'needsPermission';
}

export function permissionSource(
  snapshot: SourcesSnapshot, error: DesktopError | null | undefined, track?: TrackSummary | null,
): MusicSourceDTO | undefined {
  if (error?.action !== 'grantPermission') return;
  if (error.targetId) {
    return snapshot.sources.find((source) => source.id === error.targetId
      && (source.originType === 'plugin' || needsSourcePermission(source)));
  }
  const platform = track?.key.kind === 'remote' ? track.key.platform : undefined;
  return enabledSources(snapshot).find((source) => needsSourcePermission(source) && (!platform || source.platforms.includes(platform)));
}

export function sourcePermissionModal(source: MusicSourceDTO, activateAfter = false) {
  return source.originType === 'plugin'
    ? { kind: 'pluginPermission', pluginId: source.pluginId ?? source.id, mode: 'enable',
      activateSourceAfter: activateAfter ? source.id : undefined } as const
    : { kind: 'sourcePermission', sourceId: source.id, activateAfter } as const;
}
