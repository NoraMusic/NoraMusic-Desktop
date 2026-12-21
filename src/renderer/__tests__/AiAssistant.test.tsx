import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { App } from '../App';
import { MemoryDesktopClient } from '../client';

const client = new MemoryDesktopClient({ persist: false });
afterEach(() => { cleanup(); client.dispose(); vi.restoreAllMocks(); });

it('retries a failed turn and sends the next question with its successful history', async () => {
  const bootstrap = client.app.bootstrap.bind(client.app);
  vi.spyOn(client.app, 'bootstrap').mockImplementation(async () => {
    const result = await bootstrap();
    if (result.ok) result.data.capabilities.aiAssistant = true;
    return result;
  });
  vi.spyOn(client.ai, 'read').mockResolvedValue({ ok: true, data: { configured: true, hasApiKey: true, persistent: true } });
  const chat = vi.spyOn(client.ai, 'chat')
    .mockResolvedValueOnce({ ok: false, error: { code: 'UNKNOWN', message: '服务暂不可用', retryable: true } })
    .mockResolvedValue({ ok: true, data: { role: 'assistant', content: '试试爵士。' } });
  render(<App client={client} />);
  fireEvent.click(await screen.findByRole('button', { name: '打开 AI 音乐助手' }));
  const input = await screen.findByLabelText('给 AI 助手的消息');
  fireEvent.change(input, { target: { value: '推荐音乐' } });
  fireEvent.click(screen.getByRole('button', { name: '发送' }));
  expect(await screen.findByText('服务暂不可用')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: '重试' }));
  expect(await screen.findByText('试试爵士。')).toBeVisible();
  fireEvent.change(input, { target: { value: '有哪些歌？' } });
  fireEvent.click(screen.getByRole('button', { name: '发送' }));
  expect(chat.mock.calls[2][0]).toEqual([
    { role: 'user', content: '推荐音乐' }, { role: 'assistant', content: '试试爵士。' }, { role: 'user', content: '有哪些歌？' },
  ]);
  await screen.findAllByText('试试爵士。');
});

it('renders interactive track cards from tool calls and clears conversation on New Chat', async () => {
  const bootstrap = client.app.bootstrap.bind(client.app);
  vi.spyOn(client.app, 'bootstrap').mockImplementation(async () => {
    const result = await bootstrap();
    if (result.ok) result.data.capabilities.aiAssistant = true;
    return result;
  });
  vi.spyOn(client.ai, 'read').mockResolvedValue({ ok: true, data: { configured: true, hasApiKey: true, persistent: true } });
  vi.spyOn(client.ai, 'chat').mockResolvedValue({
    ok: true,
    data: {
      role: 'assistant',
      content: '找到了一首 **晴天**。',
      tools: [{
        id: 'tool-1',
        name: 'search_tracks',
        label: '搜索歌曲',
        status: 'done',
        summary: '找到 1 首「晴天」相关歌曲',
        tracks: [{
          ref: 't1',
          key: { kind: 'remote', platform: 'wy', trackId: '186016' },
          title: '晴天',
          artistText: '周杰伦',
          sourceLabel: '网易云',
        }],
      }],
    },
  });
  const snap = await client.app.bootstrap();
  const playTrack = vi.spyOn(client.player, 'playTrack').mockResolvedValue({
    ok: true,
    data: snap.ok ? snap.data.player : ({} as never),
  });
  const clearSession = vi.spyOn(client.ai, 'clearSession').mockResolvedValue({ ok: true, data: undefined });

  render(<App client={client} />);
  fireEvent.click(await screen.findByRole('button', { name: '打开 AI 音乐助手' }));
  const input = await screen.findByLabelText('给 AI 助手的消息');
  fireEvent.change(input, { target: { value: '搜一下晴天' } });
  fireEvent.click(screen.getByRole('button', { name: '发送' }));

  const log = screen.getByRole('log', { name: 'AI 对话' });
  expect(await within(log).findByText('搜索歌曲')).toBeVisible();
  expect(within(log).getByText('周杰伦')).toBeVisible();

  fireEvent.click(within(log).getByRole('button', { name: '播放' }));
  expect(playTrack).toHaveBeenCalledWith({ key: { kind: 'remote', platform: 'wy', trackId: '186016' } });

  fireEvent.click(screen.getByRole('button', { name: '新对话' }));
  expect(clearSession).toHaveBeenCalledTimes(1);
});

it('renders Markdown headings, tables, lists, and inline formatting in assistant replies', async () => {
  const bootstrap = client.app.bootstrap.bind(client.app);
  vi.spyOn(client.app, 'bootstrap').mockImplementation(async () => {
    const result = await bootstrap();
    if (result.ok) result.data.capabilities.aiAssistant = true;
    return result;
  });
  vi.spyOn(client.ai, 'read').mockResolvedValue({ ok: true, data: { configured: true, hasApiKey: true, persistent: true } });
  vi.spyOn(client.ai, 'chat').mockResolvedValue({
    ok: true,
    data: {
      role: 'assistant',
      content: [
        '## 你的歌单',
        '| 歌单名 | 曲目数 |',
        '|---|---|',
        '| 我喜欢 | 437 首 |',
        '',
        '- **陈奕迅** — 10 次',
        '- `EQ` 已开启',
      ].join('\n'),
    },
  });

  render(<App client={client} />);
  fireEvent.click(await screen.findByRole('button', { name: '打开 AI 音乐助手' }));
  const input = await screen.findByLabelText('给 AI 助手的消息');
  fireEvent.change(input, { target: { value: '盘点我的听歌数据' } });
  fireEvent.click(screen.getByRole('button', { name: '发送' }));

  const log = screen.getByRole('log', { name: 'AI 对话' });
  expect(await within(log).findByRole('heading', { level: 2, name: '你的歌单' })).toBeVisible();
  expect(within(log).getByRole('table')).toBeVisible();
  expect(within(log).getByText('437 首')).toBeVisible();
  expect(within(log).getByRole('list')).toBeVisible();
  expect(within(log).getByText('EQ').tagName).toBe('CODE');
});
