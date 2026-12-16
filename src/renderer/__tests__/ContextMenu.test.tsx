import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DownloadTask, StorageSnapshot, TopicListener, TrackSummary } from '../../shared';
import { App } from '../App';
import { MemoryDesktopClient } from '../client/MemoryDesktopClient';

const clients: MemoryDesktopClient[] = [];
function createClient() {
  const client = new MemoryDesktopClient({ persist: false });
  clients.push(client);
  return client;
}

afterEach(() => {
  cleanup();
  clients.splice(0).forEach((client) => client.dispose());
});

async function favoriteTrack(client: MemoryDesktopClient, providerId?: string) {
  const result = await client.library.getPlaylistDetail({ playlistId: 'pl_fav' });
  if (!result.ok) throw new Error(result.error.message);
  return result.data.tracks.find((track) => track.key.kind === 'remote' && track.artists.length === 1
    && (!providerId || track.providerId === providerId))!;
}

async function showFavorites() {
  fireEvent.click(screen.getByRole('button', { name: /喜爱的歌曲/ }));
  await screen.findByRole('heading', { name: '喜爱的歌曲' });
}

async function openTrack(track: TrackSummary) {
  const trigger = await within(screen.getByRole('main')).findByRole('button', { name: `更多操作：${track.title}` });
  fireEvent.click(trigger);
  return { trigger, menu: screen.getByRole('menu', { name: `${track.title}的曲目菜单` }) };
}

function taskFor(track: TrackSummary, fields: Partial<DownloadTask> = {}): DownloadTask {
  return { id: 'download-1', track, quality: 'flac', requestedQuality: 'flac', status: 'queued', receivedBytes: 0, totalBytes: null, ...fields };
}

function connectStorage(client: MemoryDesktopClient, fields: Partial<StorageSnapshot> = {}) {
  let snapshot: StorageSnapshot = { cacheBytes: 0, cacheDir: '', downloadDir: '', cached: [], downloads: [], ...fields };
  const listeners = new Set<TopicListener<'storage.changed'>>();
  const subscribe = client.subscribe.bind(client);
  vi.spyOn(client, 'subscribe').mockImplementation((topic, listener) => {
    if (topic !== 'storage.changed') return subscribe(topic, listener);
    const onStorage = listener as TopicListener<'storage.changed'>;
    listeners.add(onStorage);
    return () => { listeners.delete(onStorage); };
  });
  vi.spyOn(client.storage, 'read').mockImplementation(async () => ({ ok: true, data: snapshot }));
  return {
    publish(update: Partial<StorageSnapshot>) {
      snapshot = { ...snapshot, ...update };
      act(() => { listeners.forEach((listener) => listener(snapshot)); });
    },
    listeners,
  };
}

it('shows cache usage and issues separate commands for cover and previous audio directories', async () => {
  const client = createClient();
  const cached = await favoriteTrack(client);
  const state = connectStorage(client, { cached: [cached], cacheBytes: 2 ** 20, inactiveCacheBytes: 2 ** 21,
    artworkCacheBytes: 2 ** 22, cacheError: '缓存目录不可用' });
  const clearOther = vi.spyOn(client.storage, 'clearOtherCache').mockImplementation(() => client.storage.read());
  const clearAudio = vi.spyOn(client.storage, 'clearCache').mockImplementation(() => client.storage.read());
  render(<App client={client} />);
  await screen.findByTitle('网易云曲库');
  fireEvent.click(screen.getByRole('button', { name: /设置/ }));
  fireEvent.click(await screen.findByRole('button', { name: /更多扩展/ }));
  fireEvent.click(screen.getByRole('button', { name: /下载与存储/ }));
  expect(await screen.findByText(/缓存合计 7.0 MB/)).toBeVisible();
  expect(screen.getByText('缓存目录不可用')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: '清除封面缓存' }));
  expect(clearOther).toHaveBeenCalledWith('artwork');
  const old = screen.getByRole('button', { name: '清除旧目录缓存' });
  await waitFor(() => expect(old).toBeEnabled());
  fireEvent.click(old);
  expect(clearOther).toHaveBeenLastCalledWith('inactive');
  expect(clearAudio).not.toHaveBeenCalled();
  state.publish({ inactiveCacheBytes: 0, pendingCacheBytes: 2 ** 20, cached: [] });
  expect(screen.queryByText('清除旧目录缓存')).not.toBeInTheDocument();
  expect(await screen.findByText(/正在使用，切歌或退出后释放/)).toBeVisible();
});

describe('track and playlist context menus', () => {
  it('aligns playlist entries, shows membership and counts, and toggles an existing membership', async () => {
    const client = createClient();
    const track = await favoriteTrack(client);
    const created = await client.library.createPlaylist({ name: '夜间歌单', initialTrackKey: track.key });
    if (!created.ok) throw new Error(created.error.message);
    const remove = vi.spyOn(client.library, 'removeFromPlaylist');
    render(<App client={client} />);
    await screen.findByTitle('网易云曲库');
    await showFavorites();
    const { menu, trigger } = await openTrack(track);
    const addToPlaylist = within(menu).getByRole('menuitem', { name: '添加到歌单' });
    addToPlaylist.focus();
    fireEvent.keyDown(addToPlaylist, { key: 'ArrowRight' });
    const submenu = screen.getByRole('menu', { name: '添加到歌单' });
    const create = within(submenu).getByRole('menuitem', { name: '新建歌单…' });
    expect(create).toHaveFocus();
    for (const row of [create, ...within(submenu).getAllByRole('menuitemcheckbox')]) {
      expect(row.firstElementChild).toHaveClass('ctx-item-l');
      expect(row.querySelector('.ctx-item-l .ellipsis')).toBeInTheDocument();
    }
    expect(within(submenu).getByRole('menuitemcheckbox', { name: /喜爱的歌曲/ })).toBeChecked();
    const entry = within(submenu).getByRole('menuitemcheckbox', { name: /夜间歌单/ });
    expect(entry).toBeChecked();
    expect(within(entry).getByLabelText('1 首歌曲')).toBeVisible();
    fireEvent.keyDown(create, { key: 'ArrowLeft' });
    expect(addToPlaylist).toHaveFocus();
    fireEvent.keyDown(addToPlaylist, { key: 'Escape' });
    expect(trigger).toHaveFocus();

    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('menuitem', { name: '添加到歌单' }));
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: /夜间歌单/ }));
    expect(await screen.findByText('已从「夜间歌单」移除')).toBeVisible();
    expect(remove).toHaveBeenCalledWith({ playlistId: created.data.id, key: track.key });
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('menuitem', { name: '添加到歌单' }));
    expect(screen.getByRole('menuitemcheckbox', { name: /夜间歌单/ })).not.toBeChecked();
  });

  it('adds the current track when creating a playlist and shows its cover in the sidebar', async () => {
    const client = createClient();
    const track = await favoriteTrack(client);
    const create = vi.spyOn(client.library, 'createPlaylist');
    await client.settings.patch({ prefQuality: '128k' });
    render(<App client={client} />);
    await screen.findByTitle('网易云曲库');
    await showFavorites();
    const { menu } = await openTrack(track);
    fireEvent.click(within(menu).getByRole('menuitem', { name: '添加到歌单' }));
    fireEvent.click(screen.getByRole('menuitem', { name: '新建歌单…' }));
    expect(screen.getByText(`创建后将自动添加：《${track.title}》`)).toBeVisible();
    fireEvent.change(screen.getByPlaceholderText(/输入歌单名称/), { target: { value: '我的新歌单' } });
    fireEvent.click(screen.getByRole('button', { name: '创建歌单' }));
    expect(await screen.findByRole('heading', { name: '我的新歌单' })).toBeVisible();
    expect(create).toHaveBeenCalledWith({ name: '我的新歌单', initialTrackKey: track.key });
    const sidebarEntry = screen.getByRole('button', { name: '我的新歌单' });
    expect(sidebarEntry.querySelector('img')).toHaveAttribute('src', track.artwork.url);
    expect(await within(screen.getByRole('main')).findByRole('button', { name: `更多操作：${track.title}` })).toBeVisible();
    fireEvent.contextMenu(sidebarEntry, { clientX: 900, clientY: 600 });
    expect(screen.getByRole('menuitem', { name: '全部下载' })).toBeVisible();
  });

  it('updates all three quality columns and reports only live terminal transitions', async () => {
    const client = createClient();
    const track = await favoriteTrack(client);
    const restored = taskFor(track, { id: 'old', quality: '128k', requestedQuality: '128k', status: 'failed', message: '上次退出前中断' });
    const storage = connectStorage(client, { downloads: [restored, taskFor(track)] });
    render(<App client={client} />);
    await screen.findByTitle('网易云曲库');
    expect(screen.queryByText(/上次退出前中断/)).not.toBeInTheDocument();
    await showFavorites();
    await openTrack(track);
    fireEvent.pointerOver(screen.getByRole('menuitem', { name: '下载音频' }), { pointerType: 'mouse' });
    const submenu = screen.getByRole('menu', { name: '选择下载音质' });
    for (const option of within(submenu).getAllByRole('menuitem')) {
      expect([...option.children].map((child) => child.className)).toEqual([
        expect.stringContaining('dl-tier-pill'), 'dl-opt-copy', 'dl-opt-size ellipsis',
      ]);
      expect(option.querySelector('.dl-opt-copy .dl-opt-name')).toBeVisible();
      expect(option.querySelector('.dl-opt-copy .dl-opt-spec')).toBeVisible();
    }
    const option = within(submenu).getByRole('menuitem', { name: /FLAC 无损/ });
    expect(option).toHaveTextContent('等待中');
    storage.publish({ downloads: [restored, taskFor(track, { status: 'downloading', receivedBytes: 42, totalBytes: 100 })] });
    expect(option).toHaveTextContent('下载中 42%');
    expect(screen.getByRole('button', { name: '查看 1 个进行中的下载任务' })).toBeVisible();
    storage.publish({ downloads: [restored, taskFor(track, { status: 'completed', quality: '320k', receivedBytes: 100, totalBytes: 100 })] });
    expect(option).toHaveTextContent('已下载 · 降级');
    expect(within(submenu).getByRole('menuitem', { name: /320k 极高/ })).toHaveTextContent('已下载');
    expect(screen.getByText(`《${track.title}》下载完成`)).toBeVisible();
    expect(storage.listeners.size).toBe(1);
    storage.publish({ downloads: [taskFor(track, { id: 'new', status: 'queued' })] });
    storage.publish({ downloads: [taskFor(track, { id: 'new', status: 'failed', message: '无法读取媒体文件' })] });
    expect(screen.getByText(`《${track.title}》下载失败：无法读取媒体文件`)).toBeVisible();
  });

  it('uses the host rejection to open the music source store', async () => {
    const client = createClient();
    const track = await favoriteTrack(client);
    await client.sources.deactivate();
    const download = vi.spyOn(client.storage, 'download').mockResolvedValue({ ok: false,
      error: { code: 'SOURCE_REQUIRED', message: '尚未安装音乐源插件。', action: 'openPlugins', retryable: true } });
    render(<App client={client} />);
    await screen.findByTitle('网易云曲库');
    await showFavorites();
    await openTrack(track);
    fireEvent.click(screen.getByRole('menuitem', { name: '下载音频' }));
    const option = screen.getByRole('menuitem', { name: /Hi-Res 母带/ });
    expect(option).toHaveTextContent('未启用音源');
    fireEvent.click(option);
    expect(await screen.findByText('尚未安装音乐源插件。')).toBeVisible();
    expect(download).toHaveBeenCalledWith({ key: track.key, quality: 'flac24bit' });
    expect(screen.getByRole('tab', { name: '插件商店' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getAllByRole('button', { name: '音乐源' }).some((button) => button.matches('.src-pill.active'))).toBe(true);
    expect(screen.queryByText(/加入下载队列/)).not.toBeInTheDocument();
  });

  it('shows downloadable qualities from a lower priority source that supports the track platform', async () => {
    const client = createClient();
    const track = await favoriteTrack(client, 'p_cat_qq');
    const backup = 's_lx_bak';
    await client.sources.approveOrigins({ sourceId: backup, origins: ['https://mirror.open-lx.example'] });
    await client.sources.activate({ sourceId: backup });
    await client.sources.reorderActive({ sourceIds: [backup, 's_lx_main'] });
    render(<App client={client} />);
    await screen.findByTitle('网易云曲库');
    await showFavorites();
    await openTrack(track);
    fireEvent.click(screen.getByRole('menuitem', { name: '下载音频' }));
    expect(screen.getByRole('menuitem', { name: /128k 标准/ })).toHaveTextContent(/~[\d.]+ MB|可下载/);
  });

  it('wires downloaded and cached rows through the track menu and opens the tasks tab from the badge', async () => {
    const client = createClient();
    const remote = await favoriteTrack(client);
    const library = await client.app.bootstrap();
    if (!library.ok) throw new Error(library.error.message);
    const local = library.data.library.local.tracks.find((track) => !track.localFileMissing)!;
    connectStorage(client, { cached: [remote], downloads: [taskFor(remote, { status: 'completed' }), taskFor(remote, { id: 'second' })] });
    const clear = vi.spyOn(client.storage, 'clearCache').mockResolvedValue({ ok: true, data: {
      cacheBytes: 0, cacheDir: '', downloadDir: '', cached: [], downloads: [],
    } });
    const removeDownloads = vi.spyOn(client.storage, 'deleteDownloads').mockResolvedValue({ ok: true, data: { deleted: 1 } });
    const reveal = vi.spyOn(client.storage, 'revealDownload').mockResolvedValue({ ok: true, data: undefined });
    const revealLocal = vi.spyOn(client.library, 'revealLocalFile').mockResolvedValue({ ok: true, data: undefined });
    render(<App client={client} />);
    fireEvent.click(await screen.findByRole('button', { name: '查看 1 个进行中的下载任务' }));
    expect(screen.getByRole('tab', { name: /下载任务/ })).toHaveAttribute('aria-selected', 'true');
    fireEvent.click(screen.getByRole('button', { name: '在文件夹中显示' }));
    expect(reveal).toHaveBeenLastCalledWith('download-1');
    fireEvent.click(screen.getByRole('tab', { name: /已下载/ }));
    await openTrack(remote);
    fireEvent.click(screen.getByRole('menuitem', { name: '在文件夹中显示' }));
    expect(reveal).toHaveBeenCalledTimes(2);
    await openTrack(remote);
    fireEvent.click(screen.getByRole('menuitem', { name: '删除本地下载' }));
    expect(removeDownloads).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '确认删除' }));
    expect(removeDownloads).toHaveBeenCalledWith([remote.key]);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole('tab', { name: /缓存/ }));
    await openTrack(remote);
    fireEvent.click(screen.getByRole('menuitem', { name: '清除此曲缓存' }));
    fireEvent.click(screen.getByRole('button', { name: '确认清除' }));
    expect(clear).toHaveBeenCalledWith(remote.key);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole('tab', { name: /^全部 \(/ }));
    await openTrack(local);
    expect(screen.queryByRole('menuitem', { name: '下载音频' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('menuitem', { name: '在文件夹中显示' }));
    expect(revealLocal).toHaveBeenCalledWith(local.key);
  });

  it('searches for a single artist once when entering Search from another page', async () => {
    const client = createClient();
    const track = await favoriteTrack(client);
    const search = vi.spyOn(client.catalog, 'search');
    render(<App client={client} />);
    await screen.findByTitle('网易云曲库');
    await showFavorites();
    const { menu } = await openTrack(track);
    const item = within(menu).getByRole('menuitem', { name: `前往艺人：${track.artists[0]}` });
    expect(item.querySelector('.ctx-ic svg')).toBeVisible();
    fireEvent.click(item);
    expect(await screen.findByRole('heading', { name: `“${track.artists[0]}”` })).toBeVisible();
    expect(search).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ query: track.artists[0], scope: { kind: 'all' }, cursor: null }));
  });

  it('lists multiple artists and resets the old source filter with one request from Search', async () => {
    const client = createClient();
    const track = await favoriteTrack(client, 'p_cat_ncm');
    track.artists = ['歌手甲', '歌手乙'];
    track.artistText = '歌手甲、歌手乙';
    const search = vi.spyOn(client.catalog, 'search');
    render(<App client={client} />);
    await screen.findByTitle('网易云曲库');
    const input = screen.getByRole('textbox', { name: '搜索歌曲、歌手或歌单' });
    fireEvent.change(input, { target: { value: track.title } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await screen.findByRole('heading', { name: `“${track.title}”` });
    fireEvent.click(screen.getByRole('button', { name: '切换搜索平台' }));
    const scopeMenu = screen.getByRole('listbox');
    const option = within(scopeMenu).getByRole('option', { name: '网易' });
    fireEvent.click(option);
    expect(await screen.findByRole('button', { name: /已筛选/ })).toBeVisible();
    await waitFor(() => expect(search).toHaveBeenLastCalledWith(expect.objectContaining({ scope: { kind: 'plugin', pluginId: 'p_cat_ncm' } })));
    const { menu } = await openTrack(track);
    search.mockClear();
    fireEvent.click(within(menu).getByRole('menuitem', { name: '前往艺人' }));
    const submenu = screen.getByRole('menu', { name: '选择艺人' });
    expect(within(submenu).getAllByRole('menuitem').map((item) => item.textContent)).toEqual(track.artists);
    fireEvent.click(within(submenu).getByRole('menuitem', { name: '歌手乙' }));
    expect(await screen.findByRole('heading', { name: '“歌手乙”' })).toBeVisible();
    expect(screen.queryByRole('button', { name: /已筛选/ })).not.toBeInTheDocument();
    expect(search).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ query: '歌手乙', scope: { kind: 'all' }, cursor: null }));
  });
});
