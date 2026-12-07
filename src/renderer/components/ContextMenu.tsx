import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useDesktopClient, useLibrarySnapshot } from '../client';
import { useNavigation } from '../state/NavigationContext';
import { useUI } from '../state/UIContext';
import { ChevRightIcon, HeartIcon, ModeIcon, PlayIcon, PlusIcon, TrashIcon } from './Icons';

export const ContextMenu: React.FC = () => {
  const client = useDesktopClient();
  const library = useLibrarySnapshot();
  const nav = useNavigation();
  const ui = useUI();

  const menuRef = useRef<HTMLDivElement | null>(null);
  const [coords, setCoords] = useState<{ left: number; top: number; flipX: boolean }>({
    left: 0,
    top: 0,
    flipX: false,
  });

  const ctx = ui.contextMenu;

  useLayoutEffect(() => {
    if (!ctx) return;
    const w = 240;
    const h = 300;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const flipX = ctx.x + w > vw - 12;
    const flipY = ctx.y + h > vh - 12;
    setCoords({
      left: Math.max(10, flipX ? ctx.x - w : ctx.x),
      top: Math.max(10, flipY ? ctx.y - h : ctx.y),
      flipX,
    });
  }, [ctx]);

  // ArrowUp / ArrowDown keyboard navigation inside menu
  useEffect(() => {
    if (!ctx) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      const items = Array.from(
        menuRef.current?.querySelectorAll<HTMLButtonElement>(':scope > .ctx-item, :scope > .ctx-sub-wrap > .ctx-item') || []
      );
      if (items.length === 0) return;
      e.preventDefault();
      const idx = items.indexOf(document.activeElement as HTMLButtonElement);
      const next =
        e.key === 'ArrowDown'
          ? (idx + 1) % items.length
          : (idx - 1 + items.length) % items.length;
      items[next]?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [ctx]);

  if (!ctx) return null;

  const close = () => ui.closeFloatingMenus(true);

  if (ctx.kind === 'playlist') {
    const pl = library.playlists.find((p) => p.id === ctx.playlistId);
    if (!pl) return null;
    return (
      <div
        ref={menuRef}
        id="ctx-menu"
        className="glass-menu lg-surface"
        role="menu"
        style={{ left: coords.left, top: coords.top }}
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          className="ctx-item"
          role="menuitem"
          onClick={async () => {
            close();
            const res = await client.player.playPlaylist({ playlistId: pl.id, shuffle: false });
            if (!res.ok) ui.showToast(res.error.message);
          }}
        >
          <PlayIcon size={13} />
          <span>顺序播放歌单</span>
        </button>
        <button
          type="button"
          className="ctx-item"
          role="menuitem"
          onClick={async () => {
            close();
            const res = await client.player.playPlaylist({ playlistId: pl.id, shuffle: true });
            if (!res.ok) ui.showToast(res.error.message);
          }}
        >
          <ModeIcon mode="shuffle" size={13} />
          <span>随机播放歌单</span>
        </button>
        {pl.custom && (
          <>
            <div className="ctx-sep" />
            <button
              type="button"
              className="ctx-item danger"
              role="menuitem"
              onClick={async () => {
                close();
                const res = await client.library.deletePlaylist({ playlistId: pl.id });
                if (res.ok) {
                  ui.showToast(`已删除歌单「${pl.name}」`);
                  nav.go('my_playlists');
                }
              }}
            >
              <TrashIcon size={13} />
              <span>删除此歌单</span>
            </button>
          </>
        )}
      </div>
    );
  }

  const { track, contextPlaylistId } = ctx;
  const isFav = library.favoriteTrackIds.includes(track.id);
  const customPlaylists = library.playlists.filter((p) => p.custom);

  return (
    <div
      ref={menuRef}
      id="ctx-menu"
      className="glass-menu lg-surface"
      role="menu"
      style={{ left: coords.left, top: coords.top }}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="ctx-head">
        <div className="ctx-head-art">
          <img className="img-fill" src={track.artwork.url} alt="" />
        </div>
        <div style={{ minWidth: 0 }}>
          <div className="ellipsis" style={{ fontSize: 13, fontWeight: 600 }}>
            {track.title}
          </div>
          <div className="ellipsis" style={{ fontSize: 11.5, color: 'var(--text-3)' }}>
            {track.artistText}
          </div>
        </div>
      </div>

      <button
        type="button"
        className="ctx-item"
        role="menuitem"
        onClick={async () => {
          close();
          const res = await client.player.playTrack({ key: track.key });
          if (!res.ok) {
            ui.showToast(res.error.message);
            if (res.error.action === 'chooseSource') nav.openSettingsTab('sources');
          }
        }}
      >
        <PlayIcon size={13} />
        <span>立即播放</span>
      </button>

      <button
        type="button"
        className="ctx-item"
        role="menuitem"
        onClick={async () => {
          close();
          await client.queue.enqueueNext({ key: track.key, commandId: `enq_${Date.now()}` });
          ui.showToast(`已将「${track.title}」加入下一首播放`);
        }}
      >
        <PlusIcon size={13} />
        <span>下一首播放</span>
      </button>

      <button
        type="button"
        className="ctx-item"
        role="menuitem"
        onClick={async () => {
          close();
          await client.library.setFavorite({ key: track.key, favorite: !isFav });
          ui.showToast(!isFav ? `已添加到「喜爱的歌曲」` : '已从「喜爱的歌曲」移除');
        }}
      >
        <HeartIcon size={13} filled={isFav} />
        <span>{isFav ? '取消喜爱' : '添加到喜爱的歌曲'}</span>
      </button>

      <div className="ctx-sep" />

      <div className={`ctx-sub-wrap ${coords.flipX ? 'left' : ''}`}>
        <button type="button" className="ctx-item" role="menuitem" aria-haspopup="menu">
          <PlusIcon size={13} />
          <span style={{ flex: 1 }}>添加到歌单</span>
          <ChevRightIcon size={12} />
        </button>
        <div className="ctx-submenu lg-surface" role="menu">
          <button
            type="button"
            className="ctx-item"
            role="menuitem"
            onClick={() => {
              close();
              ui.openModal({ kind: 'createPlaylist' });
            }}
          >
            <PlusIcon size={12} />
            <span>新建歌单…</span>
          </button>
          {customPlaylists.length > 0 && <div className="ctx-sep" />}
          {customPlaylists.map((pl) => (
            <button
              key={pl.id}
              type="button"
              className="ctx-item"
              role="menuitem"
              onClick={async () => {
                close();
                const res = await client.library.addToPlaylist({
                  playlistId: pl.id,
                  key: track.key,
                  commandId: `add_${pl.id}_${track.id}_${Date.now()}`,
                });
                if (res.ok) ui.showToast(`已添加到「${pl.name}」`);
              }}
            >
              <span className="ellipsis">{pl.name}</span>
            </button>
          ))}
        </div>
      </div>

      <button
        type="button"
        className="ctx-item"
        role="menuitem"
        onClick={() => {
          close();
          const artist = track.artists[0] || track.artistText;
          nav.setSearchQuery(artist);
          nav.go('search');
          void client.catalog.search({
            query: artist,
            scope: { kind: 'all' },
            cursor: null,
            requestId: `artist_${Date.now()}`,
          });
        }}
      >
        <span>前往艺人：{track.artists[0] || track.artistText}</span>
      </button>

      {track.key.kind === 'local' && track.localFileMissing && (
        <button
          type="button"
          className="ctx-item"
          role="menuitem"
          onClick={async () => {
            close();
            if (track.key.kind !== 'local') return;
            if (client.isElectron) {
              const res = await client.library.relocateLocalFile({ fileId: track.key.fileId });
              if (res.ok) {
                ui.showToast(`已重新定位「${track.title}」`);
              } else if (res.error.code !== 'CANCELLED') {
                ui.showToast(res.error.message);
              }
            } else {
              ui.openModal({
                kind: 'relocateLocalFile',
                fileId: track.key.fileId,
                trackTitle: track.title,
                oldPath: track.localDisplayPath,
              });
            }
          }}
        >
          <span>重新定位本地文件</span>
        </button>
      )}

      {contextPlaylistId && (
        <>
          <div className="ctx-sep" />
          <button
            type="button"
            className="ctx-item danger"
            role="menuitem"
            onClick={async () => {
              close();
              const res = await client.library.removeFromPlaylist({
                playlistId: contextPlaylistId,
                key: track.key,
              });
              if (res.ok) ui.showToast('已从当前歌单移除');
            }}
          >
            <TrashIcon size={13} />
            <span>从当前列表移除</span>
          </button>
        </>
      )}
    </div>
  );
};
