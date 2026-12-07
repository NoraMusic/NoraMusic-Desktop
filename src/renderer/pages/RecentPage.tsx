import React from 'react';
import { useDesktopClient, useLibrarySnapshot, usePlayerSnapshot } from '../client';
import { useNavigation } from '../state/NavigationContext';
import { useUI } from '../state/UIContext';
import { TrackList } from '../components/TrackList';
import { PlayIcon } from '../components/Icons';

export const RecentPage: React.FC = () => {
  const client = useDesktopClient();
  const library = useLibrarySnapshot();
  const player = usePlayerSnapshot();
  const nav = useNavigation();
  const ui = useUI();

  const recentTracks = library.recentHistory.map((entry) => ({
    ...entry.track,
    playedAtLabel:
      player.status === 'playing' && player.track?.id === entry.track.id
        ? '正在播放'
        : entry.playedAtLabel,
  }));

  const handlePlayAll = async () => {
    if (recentTracks.length === 0) return;
    const res = await client.player.playTrackList({
      keys: recentTracks.map((t) => t.key),
      startIndex: 0,
    });
    if (!res.ok) {
      ui.showToast(res.error.message);
      if (res.error.action === 'chooseSource') nav.openSettingsTab('sources');
    }
  };

  return (
    <>
      <div className="page-header">
        <h1 className="h1">最近播放</h1>
        <button
          type="button"
          className="btn"
          disabled={recentTracks.length === 0}
          onClick={() => void handlePlayAll()}
        >
          <PlayIcon size={12} />
          <span>全部播放</span>
        </button>
      </div>
      <TrackList
        tracks={recentTracks}
        showPlayedTime
        showSourceTag
        emptyText="暂无最近播放记录"
      />
    </>
  );
};
