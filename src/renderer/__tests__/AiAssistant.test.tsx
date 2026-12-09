import { cleanup, fireEvent, render, screen } from '@testing-library/react';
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
