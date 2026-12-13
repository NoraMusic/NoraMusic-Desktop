import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { trackKeyToId, type TopicListener, type TrackSummary } from '../../shared';
import { EMPTY_CLOUD_STATE } from '../../shared/cloud';
import { EMPTY_TOGETHER_STATE, type TogetherState } from '../../shared/together';
import { App } from '../App';
import { MemoryDesktopClient } from '../client/MemoryDesktopClient';

const clients: MemoryDesktopClient[] = [];
const account = { id: 'user_me', email: 'listener@example.test', nickname: '我' };
const track: TrackSummary = {
  id: 'remote:kw:one', key: { kind: 'remote', platform: 'kw', trackId: 'one' }, title: '夜行', artists: ['歌手'],
  artistText: '歌手', durationMs: 90_000, artwork: { kind: 'asset', url: '/assets/brand/logo.svg' },
};
const secondTrack = { ...track, id: 'remote:kw:two', key: { kind: 'remote' as const, platform: 'kw', trackId: 'two' }, title: '山谷' };
const recent = { roomId: 'room_example', name: '深夜电台', type: 'duo' as const, joinedAtMs: 1_791_000_000_000 };
const liveState: TogetherState = {
  ...EMPTY_TOGETHER_STATE, connection: 'connected', roomId: recent.roomId, selfId: account.id, latencyMs: 31,
  snapshot: {
    room: { roomId: recent.roomId, name: recent.name, type: recent.type, ownerId: account.id, version: 8,
      joinPolicy: 'open', playbackPermission: 'owner_admin', songRequestPolicy: 'approval' },
    members: [{ userId: account.id, role: 'owner', nickname: account.nickname }, { userId: 'user_friend', role: 'member', nickname: '好友' }],
    queue: [{ track, roomItemId: 'item_one', requestedBy: account.id }, { track: secondTrack, roomItemId: 'item_two', requestedBy: 'user_friend' }],
    playback: { currentItemId: 'item_one', isPlaying: false, positionMs: 4000, serverTimeMs: 0 },
    requests: [{ track: secondTrack, requestId: 'request_one', requestedBy: 'user_friend' }],
    messages: [{ senderId: 'user_friend', messageId: 'message_one', text: '你好，桌面端！' }],
    serverTimeMs: Date.now(),
  },
};

afterEach(() => { cleanup(); clients.splice(0).forEach((client) => client.dispose()); });

async function createClient({ signedIn = true, state = EMPTY_TOGETHER_STATE } = {}) {
  const client = new MemoryDesktopClient({ persist: false });
  clients.push(client);
  const bootstrap = client.app.bootstrap;
  vi.spyOn(client.app, 'bootstrap').mockImplementation(async () => {
    const result = await bootstrap();
    return result.ok ? { ok: true, data: { ...result.data, capabilities: { ...result.data.capabilities, together: true, cloudSync: true } } } : result;
  });
  if (signedIn) await client.settings.patch({ cloudServerUrl: 'https://cloud.example.test' });
  vi.spyOn(client.cloud, 'read').mockResolvedValue({ ok: true, data: { ...EMPTY_CLOUD_STATE, account: signedIn ? account : null } });
  vi.spyOn(client.together, 'read').mockImplementation(async () => ({ ok: true, data: state }));
  const listeners = new Set<TopicListener<'together.changed'>>();
  const subscribe = client.subscribe.bind(client);
  vi.spyOn(client, 'subscribe').mockImplementation((topic, listener) => {
    if (topic !== 'together.changed') return subscribe(topic, listener);
    const onRoom = listener as TopicListener<'together.changed'>;
    listeners.add(onRoom);
    return () => { listeners.delete(onRoom); };
  });
  return {
    client,
    publish(next: TogetherState) { state = next; act(() => listeners.forEach((listener) => listener(state))); },
  };
}

async function openRoom(heading: string) {
  fireEvent.click(await screen.findByTitle('一起听'));
  return screen.findByRole('heading', { name: heading });
}

it('opens the real cloud account dialog from the signed out room page', async () => {
  const { client } = await createClient({ signedIn: false });
  render(<App client={client} />);
  await openRoom('和好友同步同一首歌');
  expect(screen.queryByRole('heading', { name: '发起一起听' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '登录云账号开始一起听' }));
  expect(await screen.findByRole('heading', { name: '云账号' })).toBeVisible();
  expect(screen.getByRole('button', { name: '配置服务器' })).toBeVisible();
});

it('validates private rooms and sends the create and recent-room join forms through IPC', async () => {
  const { client } = await createClient({ state: { ...EMPTY_TOGETHER_STATE, recent: [recent] } });
  const create = vi.spyOn(client.together, 'create').mockResolvedValue({ ok: true, data: EMPTY_TOGETHER_STATE });
  const join = vi.spyOn(client.together, 'join')
    .mockResolvedValueOnce({ ok: false, error: { code: 'UNKNOWN', message: '请输入房间访问码', retryable: true } })
    .mockResolvedValue({ ok: true, data: EMPTY_TOGETHER_STATE });
  render(<App client={client} />);
  await openRoom('发起一起听');
  fireEvent.change(screen.getByPlaceholderText(/给房间起个名字/), { target: { value: '晚间散步' } });
  fireEvent.click(screen.getByRole('radio', { name: /双人私密/ }));
  fireEvent.click(screen.getByRole('button', { name: '更多权限设置' }));
  fireEvent.change(screen.getByLabelText('播放控制'), { target: { value: 'all_members' } });
  fireEvent.change(screen.getByLabelText('点歌方式'), { target: { value: 'direct' } });
  const createCode = screen.getByPlaceholderText('6–64 位访问码');
  fireEvent.change(createCode, { target: { value: '短' } });
  fireEvent.click(screen.getByRole('button', { name: '创建并进入' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('访问码须为 6–64 字节。');
  expect(create).not.toHaveBeenCalled();
  fireEvent.change(createCode, { target: { value: '测试码' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '创建并进入' })); });
  expect(create).toHaveBeenCalledWith({ name: '晚间散步', type: 'duo', joinPolicy: 'code_required', accessCode: '测试码',
    playbackPermission: 'all_members', songRequestPolicy: 'direct' });

  fireEvent.click(screen.getByRole('button', { name: /^深夜电台/ }));
  const joinCode = await screen.findByPlaceholderText('输入房间访问码');
  expect(join).toHaveBeenNthCalledWith(1, { roomId: recent.roomId });
  expect(screen.getByPlaceholderText(/粘贴邀请文案/)).toHaveValue(recent.roomId);
  await waitFor(() => expect(joinCode).toHaveFocus());
  fireEvent.change(joinCode, { target: { value: '123456' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '立即加入' })); });
  expect(join).toHaveBeenCalledWith({ roomId: recent.roomId, accessCode: '123456' });
});

it('runs queue and approval actions and retains chat text after a server rate limit', async () => {
  const { client, publish } = await createClient({ state: liveState });
  const dispatch = vi.spyOn(client.together, 'dispatch').mockImplementation(async (action) => action.kind === 'chat'
    ? { ok: false, error: { code: 'UNKNOWN', message: '发送消息太快，请稍后再试。', retryable: true } }
    : { ok: true, data: liveState });
  const copy = vi.spyOn(client.together, 'copyRoomId').mockResolvedValue({ ok: true, data: undefined });
  render(<App client={client} />);
  expect(await openRoom(recent.name)).toBeVisible();
  expect(screen.getByText('已连接 · 31ms')).toBeVisible();
  expect(screen.getByRole('log')).toHaveTextContent('你好，桌面端！');
  fireEvent.click(screen.getByRole('button', { name: '邀请好友' }));
  fireEvent.click(screen.getByRole('button', { name: '仅复制房间号' }));
  expect(await screen.findByText('已复制房间号')).toBeVisible();
  expect(copy).toHaveBeenCalledWith();

  const queue = within(screen.getByRole('list', { name: '房间队列' }));
  expect(queue.getByRole('button', { name: '上移：夜行' })).toBeDisabled();
  await act(async () => { fireEvent.click(queue.getByRole('button', { name: '上移：山谷' })); });
  await act(async () => { fireEvent.click(queue.getByRole('button', { name: '播放：山谷' })); });
  await act(async () => { fireEvent.click(queue.getByRole('button', { name: '移除：夜行' })); });
  expect(dispatch).toHaveBeenCalledWith({ kind: 'move', roomItemId: 'item_two', afterItemId: null });
  expect(dispatch).toHaveBeenCalledWith({ kind: 'play', roomItemId: 'item_two', positionMs: 0 });
  expect(dispatch).toHaveBeenCalledWith({ kind: 'remove', roomItemId: 'item_one' });

  fireEvent.click(screen.getByRole('tab', { name: /待审批点歌/ }));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '通过' })); });
  expect(dispatch).toHaveBeenCalledWith({ kind: 'review', requestId: 'request_one', approve: true });
  publish({ ...liveState, snapshot: { ...liveState.snapshot!, requests: [] } });
  expect(screen.getByText('暂无待审批的点歌申请')).toBeVisible();

  const draft = screen.getByLabelText('聊天消息');
  fireEvent.change(draft, { target: { value: '嗨'.repeat(684) } });
  expect(screen.getByRole('button', { name: '发送消息' })).toBeDisabled();
  fireEvent.change(draft, { target: { value: '听到了' } });
  fireEvent.click(screen.getByRole('button', { name: '发送消息' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('发送消息太快');
  expect(draft).toHaveValue('听到了');
  dispatch.mockResolvedValueOnce({ ok: true, data: liveState });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '发送消息' })); });
  expect(dispatch).toHaveBeenCalledWith({ kind: 'chat', text: '听到了' });
  expect(draft).toHaveValue('');
});

it('shows the member-only request action in online track menus and lets the picker reach later songs', async () => {
  const snapshot = liveState.snapshot!;
  const memberState = { ...liveState, snapshot: { ...snapshot, room: { ...snapshot.room, ownerId: 'user_friend' }, members: [
    { ...snapshot.members[0], role: 'member' as const }, { ...snapshot.members[1], role: 'owner' as const },
  ], requests: [] } };
  const { client } = await createClient({ state: memberState });
  const originalDetail = await client.library.getPlaylistDetail({ playlistId: 'pl_fav' });
  if (!originalDetail.ok) throw new Error(originalDetail.error.message);
  const tracks = Array.from({ length: 25 }, (_, index) => {
    const key = { kind: 'remote' as const, platform: 'kw', trackId: `picker-${index + 1}` };
    return { ...track, id: trackKeyToId(key), key, title: `候选曲目 ${index + 1}` };
  });
  vi.spyOn(client.library, 'getPlaylistDetail').mockResolvedValue({ ok: true, data: { ...originalDetail.data, tracks } });
  const dispatch = vi.spyOn(client.together, 'dispatch').mockResolvedValue({ ok: true, data: memberState });
  render(<App client={client} />);
  await openRoom(recent.name);
  expect(await screen.findByText('当前房间由房主和管理员控制播放进度')).toBeVisible();
  expect(screen.queryByRole('tab', { name: /待审批点歌/ })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '点歌' }));
  fireEvent.click(await screen.findByRole('button', { name: '显示更多歌曲' }));
  fireEvent.click(screen.getByRole('button', { name: '点歌：候选曲目 25' }));
  expect(await screen.findByText('已提交《候选曲目 25》，等待审批')).toBeVisible();
  expect(dispatch).toHaveBeenCalledWith({ kind: 'add', key: tracks[24].key });

  fireEvent.click(screen.getByRole('button', { name: /喜爱的歌曲/ }));
  await screen.findByRole('heading', { name: '喜爱的歌曲' });
  fireEvent.click(await screen.findByRole('button', { name: '更多操作：候选曲目 1' }));
  fireEvent.click(screen.getByRole('menuitem', { name: '点歌到一起听' }));
  expect(await screen.findByText('已提交点歌，等待审批')).toBeVisible();
  expect(dispatch).toHaveBeenCalledWith({ kind: 'add', key: tracks[0].key });
});
