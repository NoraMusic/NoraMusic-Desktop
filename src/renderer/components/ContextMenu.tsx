import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useDesktopClient, useLibrarySnapshot } from '../client';
import { useNavigation } from '../state/NavigationContext';
import { DOWNLOAD_QUALITIES, usePreferences } from '../state/PreferencesContext';
import { useUI } from '../state/UIContext';
import { ChevRightIcon, HeartIcon, ModeIcon, PlayIcon, PlusIcon, TrashIcon } from './Icons';

function fmtDur(sec?: number): string {
  if (!sec || !Number.isFinite(sec)) return '--:--';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export const ContextMenu: React.FC = () => {
  const client = useDesktopClient();
  const library = useLibrarySnapshot();
  const nav = useNavigation();
  const ui = useUI();
  const { startDownloadTrack, downloadPlaylistAll, removeDownloadedTrack, removeCachedTrack } =
    usePreferences();

  const menuRef = useRef<HTMLDivElement | null>(null);
  const [openSub, setOpenSub] = useState<'playlist' | 'download' | null>(null);
  const [coords, setCoords] = useState<{
    left: number;
    top: number;
    flipX: boolean;
    flipY: boolean;
  }>({
    left: 0,
    top: 0,
    flipX: false,
    flipY: false,
  });

  const ctx = ui.contextMenu;

  useLayoutEffect(() => {
    if (!ctx) return;
    setOpenSub(null);
    const w = 248;
    const h = ctx.kind === 'playlist' ? 240 : 340;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const flipX = ctx.x + w > vw - 12;
    const flipY = ctx.y + h > vh - 12;
    setCoords({
      left: Math.max(10, flipX ? ctx.x - w : ctx.x),
      top: Math.max(10, flipY ? ctx.y - h : ctx.y),
      flipX,
      flipY,
    });
  }, [ctx]);

  useEffect(() => {
    if (!ctx) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      const items = Array.from(
        menuRef.current?.querySelectorAll<HTMLButtonElement>(
          ':scope > .ctx-item, :scope > .ctx-sub-wrap > .ctx-item'
        ) || []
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
  const origin = `${coords.flipX ? 'right' : 'left'} ${coords.flipY ? 'bottom' : 'top'}`;

  if (ctx.kind === 'playlist') {
    const pl = library.playlists.find((p) => p.id === ctx.playlistId);
    if (!pl) return null;
    return (
      <div
        ref={menuRef}
        id="ctx-menu"
        className="glass-menu lg-surface"
        role="menu"
        style={{ left: coords.left, top: coords.top, transformOrigin: origin }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="ctx-head">
          <div className="ctx-thumb">
            {pl.systemFavorites ? (
              <div className="fav-artwork" style={{ width: '100%', height: '100%' }}>
                <HeartIcon size={16} filled />
              </div>
            ) : (
              <img className="img-fill" src={pl.artwork.url} alt="" />
            )}
          </div>
          <div className="ctx-meta">
            <div className="ctx-title ellipsis">{pl.name}</div>
            <div className="ctx-sub ellipsis">{pl.trackCount} 首歌曲</div>
          </div>
        </div>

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
          <span className="ctx-item-l">
            <span className="ctx-ic">
              <PlayIcon size={13} />
            </span>
            <span>顺序播放歌单</span>
          </span>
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
          <span className="ctx-item-l">
            <span className="ctx-ic">
              <ModeIcon mode="shuffle" size={13} />
            </span>
            <span>随机播放歌单</span>
          </span>
        </button>

        <button
          type="button"
          className="ctx-item"
          role="menuitem"
          onClick={async () => {
            close();
            const detail = await client.library.getPlaylistDetail({ playlistId: pl.id });
            if (detail.ok && detail.data.tracks.length > 0) {
              for (let i = detail.data.tracks.length - 1; i >= 0; i -= 1) {
                const tr = detail.data.tracks[i];
                await client.queue.enqueueNext({
                  key: tr.key,
                  commandId: `enq_pl_${pl.id}_${i}_${Date.now()}`,
                });
              }
              ui.showToast(`已将「${pl.name}」全部 ${detail.data.tracks.length} 首加入下一首`);
            } else {
              ui.showToast('歌单暂无可加入的曲目');
            }
          }}
        >
          <span className="ctx-item-l">
            <span className="ctx-ic">
              <PlusIcon size={13} />
            </span>
            <span>全部加入下一首</span>
          </span>
        </button>

        <button
          type="button"
          className="ctx-item"
          role="menuitem"
          onClick={async () => {
            close();
            const detail = await client.library.getPlaylistDetail({ playlistId: pl.id });
            if (detail.ok && detail.data.tracks.length > 0) {
              const added = downloadPlaylistAll(
                detail.data.tracks.map((t) => ({
                  id: t.id,
                  title: t.title,
                  artist: t.artistText,
                  cover: t.artwork.url,
                })),
                'flac'
              );
              ui.showToast(
                added > 0
                  ? `已将 ${added} 首曲目加入 FLAC 下载队列`
                  : '歌单曲目已在下载队列或已下载'
              );
            } else {
              ui.showToast('歌单暂无可下载曲目');
            }
          }}
        >
          <span className="ctx-item-l">
            <span className="ctx-ic">
              <svg
                width="13"
                height="13"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                <polyline points="7 10 12 15 17 10" />
                <line x1="12" y1="15" x2="12" y2="3" />
              </svg>
            </span>
            <span>全部下载 (FLAC)</span>
          </span>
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
              <span className="ctx-item-l">
                <span className="ctx-ic">
                  <TrashIcon size={13} />
                </span>
                <span>删除此歌单</span>
              </span>
            </button>
          </>
        )}
      </div>
    );
  }

  const { track, contextPlaylistId, localView } = ctx;
  const isFav = library.favoriteTrackIds.includes(track.id);
  const favPlaylist = library.playlists.find((p) => p.systemFavorites);
  const customPlaylists = library.playlists.filter((p) => p.custom);
  const losslessQualities = DOWNLOAD_QUALITIES.filter((q) => q.lossless);
  const compressedQualities = DOWNLOAD_QUALITIES.filter((q) => !q.lossless);

  return (
    <div
      ref={menuRef}
      id="ctx-menu"
      className="glass-menu lg-surface"
      role="menu"
      style={{ left: coords.left, top: coords.top, transformOrigin: origin }}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="ctx-head">
        <div className="ctx-thumb">
          <img className="img-fill" src={track.artwork.url} alt="" />
        </div>
        <div className="ctx-meta">
          <div className="ctx-title ellipsis">{track.title}</div>
          <div className="ctx-sub ellipsis">
            {track.artistText} · {fmtDur(track.durationMs ? track.durationMs / 1000 : undefined)}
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
        <span className="ctx-item-l">
          <span className="ctx-ic">
            <PlayIcon size={13} />
          </span>
          <span>立即播放</span>
        </span>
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
        <span className="ctx-item-l">
          <span className="ctx-ic">
            <PlusIcon size={13} />
          </span>
          <span>下一首播放</span>
        </span>
      </button>

      <button
        type="button"
        className={`ctx-item ${isFav ? 'liked' : ''}`}
        role="menuitem"
        onClick={async () => {
          close();
          await client.library.setFavorite({ key: track.key, favorite: !isFav });
          ui.showToast(!isFav ? '已添加到「喜爱的歌曲」' : '已从「喜爱的歌曲」移除');
        }}
      >
        <span className="ctx-item-l">
          <span className="ctx-ic">
            <HeartIcon size={13} filled={isFav} />
          </span>
          <span>{isFav ? '取消喜爱' : '添加到喜爱的歌曲'}</span>
        </span>
      </button>

      <div className="ctx-sep" />

      <div
        className={`ctx-sub-wrap ${openSub === 'playlist' ? 'open' : ''}`}
        onMouseEnter={() => setOpenSub('playlist')}
        onMouseLeave={() => setOpenSub((cur) => (cur === 'playlist' ? null : cur))}
      >
        <button
          type="button"
          className="ctx-item"
          role="menuitem"
          aria-haspopup="menu"
          onClick={() => setOpenSub((cur) => (cur === 'playlist' ? null : 'playlist'))}
        >
          <span className="ctx-item-l">
            <span className="ctx-ic">
              <PlusIcon size={13} />
            </span>
            <span>添加到歌单</span>
          </span>
          <ChevRightIcon size={12} />
        </button>
        <div className={`ctx-submenu lg-surface ${coords.flipX ? 'flip-left' : ''}`} role="menu">
          <button
            type="button"
            className="ctx-item"
            role="menuitem"
            onClick={() => {
              close();
              ui.openModal({ kind: 'createPlaylist', initialTab: 'create' });
            }}
          >
            <PlusIcon size={12} />
            <span>新建歌单…</span>
          </button>
          <div className="ctx-sep" />
          {favPlaylist && (
            <button
              type="button"
              className="ctx-item"
              role="menuitem"
              onClick={async () => {
                close();
                await client.library.setFavorite({ key: track.key, favorite: true });
                ui.showToast('已添加到「喜爱的歌曲」');
              }}
            >
              <span
                className="fav-artwork"
                style={{ width: 20, height: 20, borderRadius: 4, flexShrink: 0 }}
              >
                <HeartIcon size={11} filled />
              </span>
              <span className="ellipsis">{favPlaylist.name}</span>
            </button>
          )}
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
              <img
                src={pl.artwork.url}
                alt=""
                style={{ width: 20, height: 20, borderRadius: 4, objectFit: 'cover', flexShrink: 0 }}
              />
              <span className="ellipsis">{pl.name}</span>
            </button>
          ))}
        </div>
      </div>

      <div
        className={`ctx-sub-wrap ${openSub === 'download' ? 'open' : ''}`}
        onMouseEnter={() => setOpenSub('download')}
        onMouseLeave={() => setOpenSub((cur) => (cur === 'download' ? null : cur))}
      >
        <button
          type="button"
          className="ctx-item"
          role="menuitem"
          aria-haspopup="menu"
          onClick={() => setOpenSub((cur) => (cur === 'download' ? null : 'download'))}
        >
          <span className="ctx-item-l">
            <span className="ctx-ic">
              <svg
                width="13"
                height="13"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                <polyline points="7 10 12 15 17 10" />
                <line x1="12" y1="15" x2="12" y2="3" />
              </svg>
            </span>
            <span>下载音频</span>
          </span>
          <ChevRightIcon size={12} />
        </button>
        <div
          className={`ctx-submenu lg-surface ${coords.flipX ? 'flip-left' : ''}`}
          role="menu"
          style={{ minWidth: 230 }}
        >
          <div className="ctx-sub-title">选择下载音质</div>
          {losslessQualities.map((q) => (
            <button
              key={q.id}
              type="button"
              className="dl-opt-item"
              role="menuitem"
              onClick={() => {
                close();
                startDownloadTrack(
                  {
                    id: track.id,
                    title: track.title,
                    artist: track.artistText,
                    cover: track.artwork.url,
                  },
                  q.id
                );
                ui.showToast(`已开始下载「${track.title}」(${q.name})`);
              }}
            >
              <span className="dl-tier-pill mono">{q.tier}</span>
              <span style={{ flex: 1, minWidth: 0, textAlign: 'left' }}>
                <div className="dl-opt-name">{q.name}</div>
                <div className="dl-opt-spec">{q.spec}</div>
              </span>
              <span className="dl-opt-size mono">{q.size}</span>
            </button>
          ))}
          <div className="ctx-sep" />
          {compressedQualities.map((q) => (
            <button
              key={q.id}
              type="button"
              className="dl-opt-item"
              role="menuitem"
              onClick={() => {
                close();
                startDownloadTrack(
                  {
                    id: track.id,
                    title: track.title,
                    artist: track.artistText,
                    cover: track.artwork.url,
                  },
                  q.id
                );
                ui.showToast(`已开始下载「${track.title}」(${q.name})`);
              }}
            >
              <span className="dl-tier-pill mono">{q.tier}</span>
              <span style={{ flex: 1, minWidth: 0, textAlign: 'left' }}>
                <div className="dl-opt-name">{q.name}</div>
                <div className="dl-opt-spec">{q.spec}</div>
              </span>
              <span className="dl-opt-size mono">{q.size}</span>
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

      {localView && (
        <>
          <div className="ctx-sep" />
          <button
            type="button"
            className="ctx-item danger"
            role="menuitem"
            onClick={() => {
              close();
              if (localView === 'cached') {
                removeCachedTrack(track.id);
                ui.showToast(`已清除「${track.title}」缓存`);
              } else {
                removeDownloadedTrack(track.id);
                ui.showToast(`已删除本地下载「${track.title}」`);
              }
            }}
          >
            <span className="ctx-item-l">
              <span className="ctx-ic">
                <TrashIcon size={13} />
              </span>
              <span>{localView === 'cached' ? '清除此曲缓存' : '删除本地下载'}</span>
            </span>
          </button>
        </>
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
            <span className="ctx-item-l">
              <span className="ctx-ic">
                <TrashIcon size={13} />
              </span>
              <span>从当前列表移除</span>
            </span>
          </button>
        </>
      )}
    </div>
  );
};
