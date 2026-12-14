import React, { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { DownloadTask, MusicSourceDTO, PlaylistSummary, Quality, TrackSummary } from '../../shared';
import { QUALITY_CHOICES, QUALITY_ORDER } from '../../shared/storageSettings';
import { NO_ARTWORK, updatePlaylistTracks } from '../../shared/playlistArtwork';
import { useDesktopClient, useDesktopSettings, useLibrarySnapshot, useQueueSnapshot, useSourcesSnapshot } from '../client';
import { useStorage } from '../client/useStorage';
import { useTogether } from '../client/useTogether';
import { roomCanManage } from '../../shared/together';
import { useNavigation } from '../state/NavigationContext';
import { enabledSources, needsSourcePermission } from '../state/sourceSelection';
import { useTrackActions } from '../state/useTrackActions';
import { useUI, type ContextMenuState } from '../state/UIContext';
import { requireResult } from './LibraryDialogs';
import { ArtistIcon, CheckIcon, ChevRightIcon, DownloadIcon, FolderIcon, HeartIcon, ModeIcon, MoreIcon, PlayIcon, PlusIcon, TrashIcon, formatDurationMs } from './Icons';

type Submenu = 'playlist' | 'download' | 'artist' | 'playlistDownload';
type MenuState = NonNullable<ContextMenuState>;
const EDGE = 8;
const GAP = 4;
const DOWNLOAD_TIERS: Record<Quality, string> = { flac24bit: 'Hi-Res', flac: 'SQ', '320k': 'HQ', '128k': 'STD' };
const ESTIMATED_KBPS: Record<Quality, number> = { flac24bit: 1800, flac: 900, '320k': 320, '128k': 128 };

function estimateQualitySize(durationMs: number | null | undefined, quality: Quality): string {
  if (!durationMs || !Number.isFinite(durationMs) || durationMs <= 0) return '可下载';
  const mb = ((durationMs / 1000) * (ESTIMATED_KBPS[quality] / 8)) / 1024;
  return mb >= 10 ? `~${Math.round(mb)} MB` : `~${Math.max(0.1, mb).toFixed(1)} MB`;
}

function clampMenu(position: number, size: number, limit: number) {
  return Math.max(EDGE, Math.min(position, limit - size - EDGE));
}

function menuButtons(menu: HTMLElement | null) {
  return Array.from(menu?.querySelectorAll<HTMLButtonElement>(':scope > button[role]') ?? []);
}

type QualityVisualState = 'ready' | 'active' | 'done' | 'muted';

function describeQuality(
  track: TrackSummary,
  sources: MusicSourceDTO[],
  tasks: DownloadTask[],
  quality: Quality
): { text: string; state: QualityVisualState } {
  const active = activeDownload(tasks, quality);
  if (active?.status === 'queued') return { text: '等待中', state: 'active' };
  if (active?.status === 'downloading') {
    return {
      text: active.totalBytes ? `下载中 ${Math.min(100, Math.round(active.receivedBytes / active.totalBytes * 100))}%` : '下载中',
      state: 'active',
    };
  }
  const complete = completedDownload(tasks, quality);
  if (complete) return { text: complete.quality === quality ? '已下载' : '已下载 · 降级', state: 'done' };
  if (!sources.length) return { text: '未启用音源', state: 'muted' };
  const platform = track.key.kind === 'remote' ? track.key.platform : '';
  const supported = sources.filter((source) => source.supportedInV1 && source.platforms.includes(platform));
  if (!supported.length) return { text: '平台不可用', state: 'muted' };
  const authorized = supported.filter((source) => !needsSourcePermission(source));
  if (!authorized.length) return { text: '待授权', state: 'muted' };
  const available = QUALITY_ORDER.filter((item) => (!track.qualities?.length || track.qualities.includes(item))
    && authorized.some((source) => source.qualities.includes(item)));
  if (available.includes(quality)) return { text: estimateQualitySize(track.durationMs, quality), state: 'ready' };
  if (available.some((item) => QUALITY_ORDER.indexOf(item) < QUALITY_ORDER.indexOf(quality))) return { text: '可能降级', state: 'muted' };
  return { text: '不可用', state: 'muted' };
}

function activeDownload(tasks: DownloadTask[], quality: Quality) {
  return tasks.find((task) => task.requestedQuality === quality && (task.status === 'queued' || task.status === 'downloading'));
}

function completedDownload(tasks: DownloadTask[], quality: Quality) {
  return tasks.find((task) => task.status === 'completed' && task.quality === quality)
    ?? tasks.find((task) => task.status === 'completed' && task.requestedQuality === quality);
}

function PlaylistCover({ playlist }: { playlist: PlaylistSummary }) {
  return playlist.systemFavorites
    ? <span className="fav-artwork ctx-cover"><HeartIcon size={11} filled /></span>
    : <img className="ctx-cover" src={playlist.artwork.url} alt="" />;
}

function Leading({ icon, label }: { icon: React.ReactNode; label: string }) {
  return <span className="ctx-item-l">
    <span className="ctx-ic">{icon}</span>
    <span className="ellipsis">{label}</span>
  </span>;
}

function EditPencilIcon({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4 12.5-12.5z" />
    </svg>
  );
}

function MenuHeading({ cover, title, subtitle }: { cover: React.ReactNode; title: string; subtitle: string }) {
  return <div className="ctx-head" aria-hidden="true">
    <div className="ctx-thumb">{cover}</div>
    <div className="ctx-meta">
      <div className="ctx-title ellipsis">{title}</div>
      <div className="ctx-sub ellipsis">{subtitle}</div>
    </div>
  </div>;
}

function OpenMenu({ ctx }: { ctx: MenuState }) {
  const client = useDesktopClient();
  const library = useLibrarySnapshot();
  const queue = useQueueSnapshot();
  const settings = useDesktopSettings();
  const storage = useStorage();
  const together = useTogether();
  const sources = enabledSources(useSourcesSnapshot());
  const nav = useNavigation();
  const ui = useUI();
  const { relocate, reportError, revealLabel } = useTrackActions();
  const rootRef = useRef<HTMLDivElement>(null);
  const subRef = useRef<HTMLDivElement>(null);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const focusSub = useRef<Submenu | null>(null);
  const [selection, setSelection] = useState<{ ctx: MenuState; kind: Submenu } | null>(null);
  const openSub = selection?.ctx === ctx ? selection.kind : null;
  const playlist = ctx.kind === 'playlist' ? library.playlists.find((pl) => pl.id === ctx.playlist.id) ?? ctx.playlist : undefined;

  const cancelHover = useCallback(() => {
    clearTimeout(hoverTimer.current);
    hoverTimer.current = undefined;
  }, []);

  const position = useCallback(() => {
    const root = rootRef.current;
    if (!root) return;
    const { innerWidth, innerHeight } = window;
    const { width, height } = root.getBoundingClientRect();
    const left = clampMenu(ctx.x + width <= innerWidth - EDGE ? ctx.x : ctx.x - width, width, innerWidth);
    const top = clampMenu(ctx.y + height <= innerHeight - EDGE ? ctx.y : ctx.y - height, height, innerHeight);
    root.style.left = `${left}px`;
    root.style.top = `${top}px`;

    const sub = subRef.current;
    const trigger = root.querySelector(`[data-submenu="${openSub}"]`);
    if (!sub || !trigger) return;
    const anchor = trigger.getBoundingClientRect();
    const measured = sub.getBoundingClientRect();
    const right = left + width + GAP;
    const roomRight = innerWidth - EDGE - right;
    const roomLeft = left - GAP - EDGE;
    const useRight = roomRight >= measured.width || roomRight >= roomLeft;
    const x = useRight ? right : left - measured.width - GAP;
    const down = Math.max(EDGE, anchor.top - 32);
    const y = down + measured.height <= innerHeight - EDGE ? down : anchor.bottom + 6 - measured.height;
    sub.style.left = `${clampMenu(x, measured.width, innerWidth)}px`;
    sub.style.top = `${clampMenu(y, measured.height, innerHeight)}px`;
  }, [ctx, openSub]);

  useLayoutEffect(() => {
    position();
    window.addEventListener('resize', position);
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(position);
    if (rootRef.current) resize?.observe(rootRef.current);
    if (subRef.current) resize?.observe(subRef.current);
    return () => { window.removeEventListener('resize', position); resize?.disconnect(); };
  }, [position]);

  useLayoutEffect(() => {
    focusSub.current = null;
    menuButtons(rootRef.current)[0]?.focus({ preventScroll: true });
    return cancelHover;
  }, [ctx, cancelHover]);

  useLayoutEffect(() => {
    if (openSub && focusSub.current === openSub) {
      menuButtons(subRef.current)[0]?.focus();
      focusSub.current = null;
    }
  }, [openSub]);

  const close = () => {
    if (ctx.trigger.isConnected) ctx.trigger.focus({ preventScroll: true });
    ui.closeFloatingMenus(true);
  };
  const chooseSub = (kind: Submenu | null) => setSelection(kind ? { ctx, kind } : null);
  const openFromKeyboardOrClick = (kind: Submenu) => {
    cancelHover();
    if (openSub === kind) menuButtons(subRef.current)[0]?.focus();
    else {
      focusSub.current = kind;
      chooseSub(kind);
    }
  };
  const hoverRootItem = (kind: Submenu | null) => {
    cancelHover();
    if (openSub === kind) return;
    if (!openSub) chooseSub(kind);
    else hoverTimer.current = setTimeout(() => {
      // The pointer can cross another row on its way to a submenu.
      if (subRef.current?.contains(document.activeElement)) return;
      chooseSub(kind);
    }, 200);
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    const focused = document.activeElement as HTMLButtonElement | null;
    const inSubmenu = Boolean(subRef.current?.contains(focused));
    const kind = focused?.dataset.submenu as Submenu | undefined;
    const items = menuButtons(inSubmenu ? subRef.current : rootRef.current);
    if (event.key === 'Tab') { close(); return; }
    switch (event.key) {
      case 'Escape': close(); break;
      case 'ArrowRight':
        if (kind && !inSubmenu) openFromKeyboardOrClick(kind);
        break;
      case 'ArrowLeft':
        if (openSub) {
          cancelHover();
          rootRef.current?.querySelector<HTMLButtonElement>(`[data-submenu="${openSub}"]`)?.focus();
          chooseSub(null);
        }
        break;
      case 'Home':
      case 'End':
      case 'ArrowDown':
      case 'ArrowUp': {
        if (!items.length) return;
        cancelHover();
        if (!inSubmenu) chooseSub(null);
        const index = focused ? items.indexOf(focused) : -1;
        const next = (event.key === 'Home' || (index < 0 && event.key === 'ArrowDown')) ? 0
          : (event.key === 'End' || index < 0) ? items.length - 1
            : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
        items[next].focus();
        break;
      }
      default: return;
    }
    event.preventDefault();
    event.stopPropagation();
  };

  const item = (label: string, icon: React.ReactNode, act: () => void | Promise<void>, className = '') => (
    <button type="button" role="menuitem" tabIndex={-1} className={`ctx-item ${className}`}
      onPointerEnter={(event) => { if (event.pointerType !== 'touch') hoverRootItem(null); }}
      onClick={() => { close(); void act(); }}>
      <Leading icon={icon} label={label} />
    </button>
  );
  const submenuTrigger = (kind: Submenu, label: string, icon: React.ReactNode) => (
    <button type="button" role="menuitem" tabIndex={-1} className="ctx-item" data-submenu={kind}
      aria-haspopup="menu" aria-expanded={openSub === kind} aria-controls={openSub === kind ? 'ctx-submenu' : undefined}
      onPointerEnter={(event) => { if (event.pointerType !== 'touch') hoverRootItem(kind); }}
      onClick={() => openFromKeyboardOrClick(kind)}>
      <Leading icon={icon} label={label} />
      <ChevRightIcon size={12} />
    </button>
  );

  const renderPlaylistMenu = (pl: PlaylistSummary) => {
    const executePlay = async (shuffle: boolean): Promise<string> => {
      const result = await client.player.playPlaylist({ playlistId: pl.id, shuffle });
      if (!result.ok) {
        reportError(result.error);
        return '';
      }
      return shuffle ? `已开始随机播放「${pl.name}」` : `已开始播放「${pl.name}」`;
    };
    const play = async (shuffle: boolean) => {
      const existingQueueCount = (queue.current ? 1 : 0) + queue.upcoming.length;
      if (existingQueueCount > 0) {
        ui.openModal({
          kind: 'confirmLibraryAction',
          title: shuffle ? '随机播放并替换播放队列？' : '顺序播放并替换播放队列？',
          description: `当前播放队列中已有 ${existingQueueCount} 首歌曲，此操作会替换当前播放队列。`,
          label: shuffle ? '确认随机播放' : '确认顺序播放',
          confirm: () => executePlay(shuffle),
        });
        return;
      }
      await executePlay(shuffle);
    };
    const enqueue = async () => {
      const detail = await client.library.getPlaylistDetail({ playlistId: pl.id });
      if (!detail.ok) { reportError(detail.error); return; }
      if (!detail.data.tracks.length) { ui.showToast('歌单暂无可加入的曲目'); return; }
      const result = await client.queue.enqueueBatch({ keys: detail.data.tracks.map((track) => track.key), commandId: crypto.randomUUID() });
      if (result.ok) ui.showToast(`已将「${pl.name}」的 ${detail.data.tracks.length} 首歌曲加入下一首`);
      else reportError(result.error);
    };
    const quality = QUALITY_CHOICES.find((choice) => choice.value === settings.prefQuality);
    const downloadAll = async (chosen: Quality) => {
      const result = await client.storage.download({ playlistId: pl.id, quality: chosen });
      if (!result.ok) { reportError(result.error); return; }
      const { added, skipped, warning } = result.data;
      ui.showToast(added || skipped ? `已加入 ${added} 首，跳过 ${skipped} 首。${warning?.message ?? ''}` : '歌单暂无可下载的曲目');
    };
    return <>
      <div ref={rootRef} id="ctx-menu" className="glass-menu context-menu-panel" role="menu" aria-label={`${pl.name}的歌单菜单`} onScroll={position}>
        <MenuHeading cover={<PlaylistCover playlist={pl} />} title={pl.name} subtitle={`${pl.trackCount} 首歌曲`} />
        {item('顺序播放歌单', <PlayIcon size={13} />, () => play(false))}
        {item('随机播放歌单', <ModeIcon mode="shuffle" size={13} />, () => play(true))}
        {item('全部加入下一首', <PlusIcon size={13} />, enqueue)}
        {submenuTrigger('playlistDownload', '全部下载', <DownloadIcon size={13} />)}
        {pl.custom && <>
          <div className="ctx-sep" role="separator" />
          {item('编辑歌单信息', <EditPencilIcon size={13} />, async () => {
            const detail = await client.library.getPlaylistDetail({ playlistId: pl.id });
            if (!detail.ok) { reportError(detail.error); return; }
            const { playlist, tracks } = detail.data;
            const byId = new Map(tracks.map((track) => [track.id, track.artwork]));
            const automaticArtwork = updatePlaylistTracks({ ...playlist, artwork: NO_ARTWORK, customArtwork: false },
              playlist.trackIds, (id) => byId.get(id)).artwork;
            ui.openModal({ kind: 'editPlaylist', playlist, automaticArtwork });
          })}
          {item('删除此歌单', <TrashIcon />, async () => {
            const result = await client.library.deletePlaylist({ playlistId: pl.id });
            if (!result.ok) { reportError(result.error); return; }
            ui.showToast(`已删除歌单「${pl.name}」`);
            if (nav.view === 'playlist_detail' && nav.playlistId === pl.id) nav.go('my_playlists');
          }, 'danger')}
        </>}
      </div>
      {openSub === 'playlistDownload' && <div id="ctx-submenu" ref={subRef} className="ctx-submenu ctx-download-menu"
        role="menu" aria-label="选择下载音质" onPointerEnter={cancelHover}>
        <div className="ctx-sub-title" aria-hidden="true">选择下载音质</div>
        {QUALITY_CHOICES.map((choice) => {
          const tierCls = choice.value === 'flac24bit' ? ' master' : choice.value === 'flac' ? ' lossless' : '';
          return <button key={choice.value} type="button" className={`dl-opt-item${choice.value === settings.prefQuality ? ' is-default' : ''}`} role="menuitem" tabIndex={-1}
            onClick={() => { close(); void downloadAll(choice.value); }}>
            <span className={`dl-tier-pill${tierCls}`} aria-hidden="true">{DOWNLOAD_TIERS[choice.value]}</span>
            <span className="dl-opt-copy">
              <span className="dl-opt-name ellipsis">{choice.label}</span>
              <span className="dl-opt-spec ellipsis">{choice.spec}</span>
            </span>
            <span className="dl-opt-size ellipsis">
              {choice.value === settings.prefQuality ? <span className="dl-default-tag">默认</span> : ''}
            </span>
          </button>;
        })}
      </div>}
    </>;
  };

  const renderTrackMenu = (state: Extract<MenuState, { kind: 'track' }>) => {
    const { track, contextPlaylistId, localView, move } = state;
    const roomRole = together.snapshot?.members.find(({ userId }) => userId === together.selfId)?.role;
    const requestSong = !roomCanManage(roomRole) && together.snapshot?.room.songRequestPolicy === 'approval';
    const isFavorite = library.favoriteTrackIds.includes(track.id);
    const artists = [...new Set((track.artists.length ? track.artists : [track.artistText]).map((artist) => artist.trim()).filter(Boolean))];
    const tasks = storage.downloads.filter((task) => task.track.id === track.id);
    const completed = tasks.filter((task) => task.status === 'completed');
    const setFavorite = async () => {
      const result = await client.library.setFavorite({ key: track.key, favorite: !isFavorite });
      if (!result.ok) reportError(result.error, track);
      else ui.showToast(isFavorite ? '已从「喜爱的歌曲」移除' : '已添加到「喜爱的歌曲」');
    };
    const revealDownload = async (task: DownloadTask) => {
      const result = await client.storage.revealDownload(task.id);
      if (!result.ok) reportError(result.error);
    };
    const showPlaylist = (pl: PlaylistSummary) => {
      const checked = pl.systemFavorites ? isFavorite : pl.trackIds.includes(track.id);
      return <button key={pl.id} type="button" role="menuitemcheckbox" tabIndex={-1} aria-checked={checked} className="ctx-item"
        onClick={async () => {
          close();
          if (pl.systemFavorites) { await setFavorite(); return; }
          const input = { playlistId: pl.id, key: track.key };
          const result = checked ? await client.library.removeFromPlaylist(input) : await client.library.addToPlaylist(input);
          if (!result.ok) reportError(result.error, track);
          else ui.showToast(checked ? `已从「${pl.name}」移除` : `已添加到「${pl.name}」`);
        }}>
        <span className="ctx-item-l">
          <PlaylistCover playlist={pl} />
          <span className="ellipsis" title={pl.name}>{pl.name}</span>
        </span>
        <span className="ctx-membership">
          {checked && <CheckIcon size={13} />}
          <span aria-label={`${pl.trackCount} 首歌曲`}>{pl.trackCount}</span>
        </span>
      </button>;
    };

    const showSubmenu = () => {
      switch (openSub) {
        case 'playlist':
          return <>
            <button type="button" role="menuitem" tabIndex={-1} className="ctx-item" onClick={() => {
              close();
              ui.openModal({ kind: 'createPlaylist', initialTab: 'create', initialTrack: track });
            }}><Leading icon={<PlusIcon size={12} />} label="新建歌单…" /></button>
            <div className="ctx-sep" role="separator" />
            {library.playlists.filter((pl) => pl.custom || pl.systemFavorites).map(showPlaylist)}
          </>;
        case 'download':
          return <>
            <div className="ctx-sub-title" aria-hidden="true">选择下载音质</div>
            {QUALITY_CHOICES.map((choice) => {
              const active = activeDownload(tasks, choice.value);
              const downloaded = active ? undefined : completedDownload(tasks, choice.value);
              const status = describeQuality(track, sources, tasks, choice.value);
              const actual = QUALITY_CHOICES.find((value) => value.value === downloaded?.quality)?.label;
              const title = active ? '查看下载任务' : downloaded ? `${revealLabel} · ${actual}` : `${choice.label} · ${status.text}`;
              const tierCls = choice.value === 'flac24bit' ? ' master' : choice.value === 'flac' ? ' lossless' : '';
              return <button key={choice.value} type="button" className={`dl-opt-item is-${status.state}`} role="menuitem" tabIndex={-1} title={title}
                onClick={async () => {
                  close();
                  if (active) { nav.setLocalTab('tasks'); return; }
                  if (downloaded) { await revealDownload(downloaded); return; }
                  const result = await client.storage.download({ key: track.key, quality: choice.value });
                  if (!result.ok) reportError(result.error, track);
                  else ui.showToast(result.data.added ? `已将「${track.title}」加入下载队列` : '此曲目的所选音质已排队或已下载');
                }}>
                <span className={`dl-tier-pill${tierCls}`} aria-hidden="true">{DOWNLOAD_TIERS[choice.value]}</span>
                <span className="dl-opt-copy">
                  <span className="dl-opt-name ellipsis">{choice.label}</span>
                  <span className="dl-opt-spec ellipsis">{choice.spec}</span>
                </span>
                <span className="dl-opt-size ellipsis">{status.text}</span>
              </button>;
            })}
          </>;
        case 'artist':
          return artists.map((artist) => <button key={artist} type="button" role="menuitem" tabIndex={-1} className="ctx-item"
            onClick={() => { close(); nav.openSearch(artist, 'all'); }}>
            <Leading icon={<ArtistIcon size={13} />} label={artist} />
          </button>);
      }
    };

    return <>
      <div ref={rootRef} id="ctx-menu" className="glass-menu context-menu-panel" role="menu" aria-label={`${track.title}的曲目菜单`} onScroll={position}>
        <MenuHeading cover={<img className="img-fill" src={track.artwork.url} alt="" />} title={track.title}
          subtitle={`${track.artistText} · ${formatDurationMs(track.durationMs)}`} />
        {item('立即播放', <PlayIcon size={13} />, async () => {
          const result = await client.player.playTrack({ key: track.key });
          if (!result.ok) reportError(result.error, track);
        })}
        {item('下一首播放', <PlusIcon size={13} />, async () => {
          const result = await client.queue.enqueueNext({ key: track.key, commandId: crypto.randomUUID() });
          if (!result.ok) reportError(result.error, track);
          else ui.showToast(`已将「${track.title}」加入下一首播放`);
        })}
        {item(isFavorite ? '取消喜爱' : '添加到喜爱的歌曲', <HeartIcon size={13} filled={isFavorite} />, setFavorite, isFavorite ? 'liked' : '')}
        <div className="ctx-sep" role="separator" />
        {submenuTrigger('playlist', '添加到歌单', <PlusIcon size={13} />)}
        {track.key.kind === 'remote' && track.key.platform !== 'demo' && roomRole && roomRole !== 'guest'
          && together.connection === 'connected' && item(requestSong ? '点歌到一起听' : '加入一起听队列', <PlusIcon size={13} />, async () => {
            const result = await client.together.dispatch({ kind: 'add', key: track.key });
            if (result.ok) ui.showToast(requestSong ? '已提交点歌，等待审批' : '已加入一起听队列');
            else reportError(result.error);
          })}
        {track.key.kind === 'remote' && submenuTrigger('download', '下载音频', <DownloadIcon size={13} />)}
        {(localView === 'downloaded' || track.key.kind === 'local') && item(revealLabel, <FolderIcon size={13} />, async () => {
          if (localView === 'downloaded' && completed[0]) { await revealDownload(completed[0]); return; }
          if (track.key.kind === 'local') {
            const result = await client.library.revealLocalFile(track.key);
            if (!result.ok) reportError(result.error, track);
          } else ui.showToast('没有可定位的已下载文件。');
        })}
        {artists.length > 1 ? submenuTrigger('artist', '前往艺人', <ArtistIcon size={13} />)
          : artists.length === 1 && item(`前往艺人：${artists[0]}`, <ArtistIcon size={13} />, () => nav.openSearch(artists[0], 'all'))}
        {track.key.kind === 'local' && track.localFileMissing && item('重新定位本地文件', <FolderIcon size={13} />, () => relocate(track))}
        {track.key.kind === 'local' && item('歌曲信息', <MoreIcon size={13} />, () => ui.openModal({ kind: 'trackInfo', track }))}
        {move?.up && item('上移', <ChevronMove up />, move.up)}
        {move?.down && item('下移', <ChevronMove />, move.down)}

        {state.extraItems?.length ? <>
          <div className="ctx-sep" role="separator" />
          {state.extraItems.map((extra) => item(extra.label, <TrashIcon />, extra.action, extra.danger ? 'danger' : ''))}
        </> : null}

        {(localView || contextPlaylistId) && <div className="ctx-sep" role="separator" />}
        {localView === 'cached' && item('清除此曲缓存', <TrashIcon />, () => ui.openModal({
          kind: 'confirmLibraryAction', title: '清除歌曲缓存？', label: '确认清除',
          description: `将删除《${track.title}》的缓存文件。`,
          confirm: async () => { requireResult(await client.storage.clearCache(track.key)); return '已清除歌曲缓存'; },
        }), 'danger')}
        {localView === 'downloaded' && item('删除本地下载', <TrashIcon />, () => ui.openModal({
          kind: 'confirmLibraryAction', title: '删除歌曲下载？', label: '确认删除',
          description: `将从磁盘删除《${track.title}》的下载文件及其附带歌词。`,
          confirm: async () => {
            const { deleted } = requireResult(await client.storage.deleteDownloads([track.key]));
            return `已删除 ${deleted} 个下载文件`;
          },
        }), 'danger')}
        {contextPlaylistId && item('从当前列表移除', <TrashIcon />, async () => {
          const result = await client.library.removeFromPlaylist({ playlistId: contextPlaylistId, key: track.key });
          ui.showToast(result.ok ? '已从当前歌单移除' : result.error.message);
        }, 'danger')}
      </div>
      {openSub && <div id="ctx-submenu" ref={subRef} className={`ctx-submenu${openSub === 'download' ? ' ctx-download-menu' : ''}`}
        role="menu" aria-label={openSub === 'download' ? '选择下载音质' : openSub === 'playlist' ? '添加到歌单' : '选择艺人'}
        onPointerEnter={cancelHover}>
        {showSubmenu()}
      </div>}
    </>;
  };

  return <div className="context-menu-layer" onKeyDown={onKeyDown} onClick={(event) => event.stopPropagation()}
    onPointerLeave={() => hoverRootItem(null)}>
    {ctx.kind === 'track' && renderTrackMenu(ctx)}
    {playlist && renderPlaylistMenu(playlist)}
  </div>;
}

export function ContextMenu() {
  const { contextMenu } = useUI();
  return contextMenu ? <OpenMenu ctx={contextMenu} /> : null;
}

function ChevronMove({ up = false }: { up?: boolean }) {
  return <span style={{ display: 'inline-flex', transform: `rotate(${up ? -90 : 90}deg)` }}>
    <ChevRightIcon size={13} />
  </span>;
}
