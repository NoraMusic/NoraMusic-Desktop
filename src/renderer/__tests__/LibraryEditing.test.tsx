import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { App } from '../App';
import { MemoryDesktopClient } from '../client/MemoryDesktopClient';

const clients: MemoryDesktopClient[] = [];
function clientForTest() {
  const client = new MemoryDesktopClient({ persist: false });
  clients.push(client);
  return client;
}
afterEach(() => {
  cleanup();
  clients.splice(0).forEach((client) => client.dispose());
});

it('saves playlist metadata and applies a keyboard reorder through the playlist detail', async () => {
  const client = clientForTest();
  const favorites = await client.library.getPlaylistDetail({ playlistId: 'pl_fav' });
  if (!favorites.ok) throw new Error(favorites.error.message);
  const tracks = favorites.data.tracks.slice(0, 2);
  const created = await client.library.createPlaylist({ name: '晚间精选', keys: tracks.map(({ key }) => key) });
  if (!created.ok) throw new Error(created.error.message);
  const pick = vi.spyOn(client.library, 'pickPlaylistCover').mockResolvedValue({
    ok: true, data: { token: 'preview', artwork: { kind: 'local', url: 'app://noramusic/local-art/preview.png' } },
  });
  render(<App client={client} />);
  fireEvent.click(await screen.findByRole('button', { name: '晚间精选' }));
  fireEvent.click(await screen.findByRole('button', { name: '编辑歌单信息' }));
  const dialog = screen.getByRole('dialog', { name: '编辑歌单信息' });
  fireEvent.change(within(dialog).getByLabelText('歌单名称'), { target: { value: '更晚一点' } });
  fireEvent.change(within(dialog).getByLabelText('歌单简介'), { target: { value: '夜晚播放' } });
  fireEvent.click(within(dialog).getByRole('button', { name: '更换封面' }));
  await waitFor(() => expect(within(dialog).getByAltText('歌单封面预览')).toHaveAttribute('src', 'app://noramusic/local-art/preview.png'));
  expect(pick).toHaveBeenCalledWith({ playlistId: created.data.id });
  fireEvent.click(within(dialog).getByRole('button', { name: '恢复默认' }));
  fireEvent.click(within(dialog).getByRole('button', { name: '保存' }));
  await screen.findByRole('heading', { name: '更晚一点' });
  expect(screen.getByText('夜晚播放')).toBeVisible();
  const list = screen.getByRole('list', { name: '曲目列表' });
  fireEvent.keyDown(within(list).getAllByRole('listitem')[0], { key: 'ArrowDown', altKey: true });
  await waitFor(() => expect(within(list).getAllByRole('listitem')[0]).toHaveTextContent(tracks[1].title));
});

it('selects a range, queues it in a single call, and clears selection on Escape', async () => {
  const client = clientForTest();
  const enqueue = vi.spyOn(client.queue, 'enqueueBatch');
  const play = vi.spyOn(client.player, 'playTrack');
  const favorites = await client.library.getPlaylistDetail({ playlistId: 'pl_fav' });
  if (!favorites.ok) throw new Error(favorites.error.message);
  render(<App client={client} />);
  fireEvent.click(await screen.findByRole('button', { name: /喜爱的歌曲/ }));
  const list = await screen.findByRole('list', { name: '曲目列表' });
  const rows = within(list).getAllByRole('listitem');
  fireEvent.click(rows[0], { metaKey: true });
  fireEvent.click(rows[2], { shiftKey: true });
  const actions = screen.getByRole('group', { name: '批量操作' });
  expect(within(actions).getByRole('status')).toHaveTextContent('已选 3 首');
  fireEvent.click(within(actions).getByRole('button', { name: '下一首播放' }));
  await waitFor(() => expect(enqueue).toHaveBeenCalledOnce());
  expect(enqueue.mock.calls[0][0].keys).toEqual(favorites.data.tracks.slice(0, 3).map(({ key }) => key));
  expect(play).not.toHaveBeenCalled();
  await screen.findByText('已将 3 首加入下一首播放');
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(screen.queryByRole('group', { name: '批量操作' })).not.toBeInTheDocument();
});

it('rescans an authorized directory and confirms removal before sending its ID', async () => {
  const client = clientForTest();
  const bootstrap = await client.app.bootstrap();
  if (!bootstrap.ok) throw new Error(bootstrap.error.message);
  const { library } = bootstrap.data;
  const root = library.local.roots[0];
  const scan = vi.spyOn(client.library, 'rescanRoot').mockResolvedValue({ ok: true, data: library });
  const remove = vi.spyOn(client.library, 'removeRoot');
  render(<App client={client} />);
  fireEvent.click(await screen.findByRole('button', { name: '本地资料库' }));
  fireEvent.click(await screen.findByRole('button', { name: `重新扫描：${root.displayName}` }));
  expect(scan).toHaveBeenCalledWith({ rootId: root.rootId });
  await screen.findByText('目录扫描已完成');
  fireEvent.click(screen.getByRole('button', { name: `移除目录：${root.displayName}` }));
  expect(remove).not.toHaveBeenCalled();
  const dialog = screen.getByRole('dialog');
  expect(dialog).toHaveTextContent('原始音频文件会保留');
  fireEvent.click(within(dialog).getByRole('button', { name: '确认移除' }));
  expect(remove).toHaveBeenCalledWith({ rootId: root.rootId });
  await waitFor(() => expect(screen.queryByRole('button', { name: `重新扫描：${root.displayName}` })).not.toBeInTheDocument());
});
