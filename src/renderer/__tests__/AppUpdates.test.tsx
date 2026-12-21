import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { DesktopClient, TopicListener } from '../../shared';
import type { AppUpdateState } from '../../shared/updates';
import { DesktopProvider, MemoryDesktopClient } from '../client';
import { AppUpdateSettings, AppUpdatesProvider } from '../components/AppUpdates';
import { UIProvider } from '../state/UIContext';

afterEach(cleanup);

function renderUpdates(initial: AppUpdateState, updates: Partial<NonNullable<DesktopClient['updates']>> = {}) {
  const idle = { currentVersion: initial.currentVersion, phase: 'idle', downloadedBytes: 0 } as const;
  const client = Object.assign(new MemoryDesktopClient({ persist: false }), {
    updates: {
      read: async () => ({ ok: true, data: idle } as const),
      check: async () => ({ ok: true, data: initial } as const),
      install: async () => ({ ok: true, data: idle } as const),
      cancel: async () => ({ ok: true, data: undefined } as const),
      quit: async () => ({ ok: true, data: undefined } as const),
      ...updates,
    },
  });
  let receive: TopicListener<'updates.changed'>;
  const subscribe = client.subscribe.bind(client);
  vi.spyOn(client, 'subscribe').mockImplementation((topic, listener) => {
    if (topic !== 'updates.changed') return subscribe(topic, listener);
    receive = listener as TopicListener<'updates.changed'>;
    return () => {};
  });
  // jsdom implements the element but does not provide the native dialog methods yet.
  const properties = { showModal: () => dialog()?.setAttribute('open', ''), close: () => dialog()?.removeAttribute('open') };
  const dialog = () => screen.queryByRole('dialog', { hidden: true });
  const prototype = HTMLDialogElement.prototype;
  const original = Object.getOwnPropertyDescriptors(prototype);
  for (const [name, value] of Object.entries(properties)) {
    if (!(name in prototype)) Object.defineProperty(prototype, name, { value, configurable: true });
  }

  render(<DesktopProvider client={client}><UIProvider><AppUpdatesProvider>
    <AppUpdateSettings />
  </AppUpdatesProvider></UIProvider></DesktopProvider>);
  return {
    publish: (state: AppUpdateState) => { act(() => receive(state)); },
    dispose: () => {
      cleanup();
      client.dispose();
      for (const name of Object.keys(properties)) if (!original[name]) Reflect.deleteProperty(prototype, name);
    },
  };
}

const state: AppUpdateState = {
  currentVersion: '1.0.0', phase: 'idle', downloadedBytes: 0,
  release: { id: 'manifest-id', latestVersion: '1.1.0', forceUpdate: false, changelog: '修复播放问题', sizeBytes: 100 },
};

it('shows the installed version, checks manually, and lets users defer an optional update', async () => {
  const { dispose } = renderUpdates(state);
  try {
    expect(await screen.findByText('当前版本 v1.0.0')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '检查更新' }));
    const dialog = await screen.findByRole('dialog', { name: 'NoraMusic v1.1.0' });
    expect(within(dialog).getByText('修复播放问题')).toBeVisible();
    fireEvent.click(within(dialog).getByRole('button', { name: '稍后再说' }));
    expect(dialog).not.toBeInTheDocument();
  } finally { dispose(); }
});

it('keeps a forced update open and reflects IPC download progress and verification failure', async () => {
  const forced: AppUpdateState = {
    ...state, release: { ...state.release!, forceUpdate: true, minSupportedVersion: '1.1.0' },
  };
  const install = vi.fn<NonNullable<DesktopClient['updates']>['install']>().mockResolvedValue({
    ok: false, error: { code: 'APP_UPDATE_FAILED', message: '下载文件 SHA256 校验失败。', retryable: true },
  });
  const quit = vi.fn().mockResolvedValue({ ok: true });
  const check = vi.fn().mockResolvedValue({ ok: true, data: { ...forced, release: { ...forced.release, id: 'new', latestVersion: '1.2.0' } } });
  const { publish, dispose } = renderUpdates(forced, { install, quit, check });
  try {
    await screen.findByText('当前版本 v1.0.0');
    publish(forced);
    const dialog = await screen.findByRole('dialog', { name: 'NoraMusic v1.1.0' });
    expect(within(dialog).queryByRole('button', { name: /稍后|关闭/ })).not.toBeInTheDocument();
    const cancel = new Event('cancel', { cancelable: true, bubbles: true });
    fireEvent(dialog, cancel);
    expect(cancel.defaultPrevented).toBe(true);
    expect(dialog).toHaveAttribute('open');
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: '下载并安装' })); });
    expect(install).toHaveBeenCalledWith({ id: 'manifest-id' });
    publish({ ...forced, phase: 'downloading', downloadedBytes: 60 });
    expect(within(dialog).getByRole('progressbar')).toHaveAttribute('value', '60');
    publish({ ...forced, phase: 'error', downloadedBytes: 100, error: '下载文件 SHA256 校验失败。' });
    expect(within(dialog).getByRole('alert')).toHaveTextContent('SHA256 校验失败');
    expect(within(dialog).getByRole('button', { name: '重新下载' })).toBeEnabled();
    fireEvent.click(within(dialog).getByRole('button', { name: '重新检查' }));
    const newer = await screen.findByRole('dialog', { name: 'NoraMusic v1.2.0' });
    expect(within(newer).queryByRole('alert')).toBeNull();
    fireEvent.click(within(newer).getByRole('button', { name: '退出应用' }));
    expect(quit).toHaveBeenCalledWith({ id: 'new' });
  } finally { dispose(); }
});

it('shows the retry reason and lets users cancel while the server prepares an installer', async () => {
  const cancel = vi.fn().mockResolvedValue({ ok: true });
  const { publish, dispose } = renderUpdates(state, { cancel });
  try {
    await screen.findByText('当前版本 v1.0.0');
    publish({ ...state, phase: 'downloading', downloadedBytes: 45, retrying: '服务器正在准备安装包，2 秒后自动重试…' });
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('status')).toHaveTextContent('2 秒后自动重试');
    fireEvent.click(within(dialog).getByRole('button', { name: '取消下载' }));
    expect(cancel).toHaveBeenCalledWith({ id: 'manifest-id' });
    publish(state);
    expect(within(dialog).getByRole('button', { name: '稍后再说' })).toBeEnabled();
  } finally { dispose(); }
});
