import React from 'react';
import type { TrackSummary } from '../../shared';
import { useDesktopClient, usePlayerSnapshot } from '../client';
import { useNavigation } from '../state/NavigationContext';
import { useUI } from '../state/UIContext';
import { formatDurationMs, MoreIcon } from './Icons';

export interface TrackListProps {
  tracks: TrackSummary[];
  showPlayedTime?: boolean;
  showSourceTag?: boolean;
  contextPlaylistId?: string;
  emptyText?: string;
}

export const TrackList: React.FC<TrackListProps> = ({
  tracks,
  showPlayedTime = false,
  showSourceTag = false,
  contextPlaylistId,
  emptyText = '暂无曲目',
}) => {
  const client = useDesktopClient();
  const player = usePlayerSnapshot();
  const nav = useNavigation();
  const ui = useUI();

  const handleRelocate = async (track: TrackSummary) => {
    if (track.key.kind !== 'local') return;
    if (client.isElectron) {
      const res = await client.library.relocateLocalFile({ fileId: track.key.fileId });
      if (res.ok) {
        ui.showToast(`已重新定位「${track.title}」，原收藏与歌单引用已保留`);
      } else if (res.error.code !== 'CANCELLED') {
        ui.showToast(res.error.message);
      }
      return;
    }
    ui.openModal({
      kind: 'relocateLocalFile',
      fileId: track.key.fileId,
      trackTitle: track.title,
      oldPath: track.localDisplayPath,
    });
  };

  const handlePlay = async (track: TrackSummary) => {
    if (track.key.kind === 'local' && track.localFileMissing) {
      await handleRelocate(track);
      return;
    }
    const res = await client.player.playTrack({ key: track.key });
    if (!res.ok) {
      ui.showToast(res.error.message);
      if (res.error.action === 'chooseSource') {
        nav.openSettingsTab('sources');
      } else if (res.error.action === 'pickLocalFile' && track.key.kind === 'local') {
        await handleRelocate(track);
      }
    }
  };

  if (tracks.length === 0) {
    return (
      <div style={{ padding: '48px 0', textAlign: 'center', color: 'var(--text-3)', fontSize: '13.5px' }}>
        {emptyText}
      </div>
    );
  }

  return (
    <div className="track-list" role="list" aria-label="曲目列表">
      <div className="t-head" aria-hidden="true">
        <span style={{ textAlign: 'center' }}>#</span>
        <span>歌曲</span>
        <span>{showPlayedTime ? '播放时间' : '专辑'}</span>
        <span style={{ textAlign: 'right' }}>时长</span>
        <span />
      </div>

      {tracks.map((t, idx) => {
        const isCurrent = player.track?.id === t.id;
        return (
          <div
            key={`${t.id}-${idx}`}
            role="listitem"
            tabIndex={0}
            className={`t-row ${isCurrent ? 'active' : ''}`}
            onClick={() => void handlePlay(t)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void handlePlay(t);
              }
            }}
            onContextMenu={(e) => ui.openTrackContextMenu(e, t, contextPlaylistId)}
          >
            <span
              className="mono"
              style={{
                fontSize: 12,
                color: isCurrent ? 'var(--accent-text)' : 'var(--text-3)',
                textAlign: 'center',
              }}
            >
              {idx + 1}
            </span>

            <div style={{ display: 'flex', alignItems: 'center', gap: 11, minWidth: 0 }}>
              <div className="t-thumb">
                <img className="img-fill" src={t.artwork.url} alt="" loading="lazy" />
              </div>
              <div style={{ minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', minWidth: 0 }}>
                  <span
                    className="ellipsis"
                    style={{
                      fontSize: '13.5px',
                      fontWeight: 500,
                      color: isCurrent ? 'var(--accent-text)' : 'var(--text-1)',
                    }}
                  >
                    {t.title}
                  </span>
                  {showSourceTag && t.providerName && (
                    <span className="local-source-tag">{t.providerName}</span>
                  )}
                  {t.localFileMissing && (
                    <span className="local-missing-badge">文件缺失 · 点击重定位</span>
                  )}
                  {t.seekableHint === false && (
                    <span className="unseekable-tag" style={{ marginLeft: 6 }}>
                      不支持拖动
                    </span>
                  )}
                </div>
                <div className="ellipsis" style={{ fontSize: 12, color: 'var(--text-3)' }}>
                  {t.artistText}
                </div>
              </div>
            </div>

            <span className="ellipsis" style={{ fontSize: '12.5px', color: 'var(--text-3)' }}>
              {showPlayedTime ? t.playedAtLabel || '最近' : t.album || t.localDisplayPath || '—'}
            </span>

            <span className="mono" style={{ fontSize: 12, color: 'var(--text-3)', textAlign: 'right' }}>
              {formatDurationMs(t.durationMs)}
            </span>

            <button
              type="button"
              className="ic-btn row-more"
              style={{ width: 26, height: 26 }}
              onClick={(e) => ui.openTrackContextMenu(e, t, contextPlaylistId)}
              title="更多操作"
              aria-label={`更多操作：${t.title}`}
            >
              <MoreIcon size={14} />
            </button>
          </div>
        );
      })}
    </div>
  );
};
