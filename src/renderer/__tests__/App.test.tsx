import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App } from '../App';
import { MemoryDesktopClient } from '../client/MemoryDesktopClient';

describe('NoraMusic Desktop Frontend (F01 / F02 / F03)', () => {
  let client: MemoryDesktopClient;

  afterEach(() => {
    cleanup();
    client?.dispose();
    vi.unstubAllGlobals();
  });

  it('enables multiple sources in settings, reorders them, and supports both ways of disabling them', async () => {
    client = new MemoryDesktopClient({ persist: false });
    render(<App client={client} />);
    fireEvent.click(await screen.findByRole('button', { name: /设置/ }));
    fireEvent.click(await screen.findByRole('button', { name: '音乐源' }));
    const primary = await screen.findByRole('switch', { name: /启用音源：LX 聚合主源/ });
    const backup = screen.getByRole('switch', { name: '启用音源：LX 公益备用源' });
    expect(primary).toBeChecked();
    expect(backup).not.toBeChecked();

    fireEvent.click(backup);
    fireEvent.click(await screen.findByRole('button', { name: '确认域并启用音源' }));
    const priority = await screen.findByRole('list', { name: '已启用音源优先级' });
    expect(within(priority).getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      expect.stringContaining('LX 聚合主源'), expect.stringContaining('LX 公益备用源'),
    ]);
    expect(screen.getByText('已启用 2 个音源')).toBeVisible();
    expect(backup).toBeChecked();

    fireEvent.click(screen.getByRole('button', { name: '上移音源：LX 公益备用源' }));
    await waitFor(() => expect(within(priority).getAllByRole('listitem')[0]).toHaveTextContent('LX 公益备用源'));
    fireEvent.click(primary);
    await waitFor(() => expect(primary).not.toBeChecked());
    expect(backup).toBeChecked();
    expect(screen.queryByRole('list', { name: '已启用音源优先级' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '全部停用' }));
    expect(await screen.findByText('尚未启用在线播放音源')).toBeVisible();
    expect(backup).not.toBeChecked();
  });

  it('renders plugin homepages exclusively via Custom UI mode (PluginCustomView)', async () => {
    client = new MemoryDesktopClient({ persist: false });
    render(<App client={client} />);

    // Custom UI iframe mounts for plugins providing manifest.ui.home
    const frame = await screen.findByTitle('网易云曲库');
    expect(frame.tagName).toBe('IFRAME');
    expect(frame.getAttribute('srcdoc')).toContain('window.nora');
    expect(frame.getAttribute('srcdoc')).toContain('catalog.getHome');

    // 顶部曲库切换菜单不包含内置“聚合”项
    fireEvent.click(screen.getByRole('button', { name: '切换搜索平台' }));
    expect(screen.queryByRole('option', { name: '聚合' })).not.toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
  });

  it('renders Discover, supports search without focus-jump, and shows partial catalog failure with retry (F01)', async () => {
    client = new MemoryDesktopClient({
      persist: false,
      failingSearchPluginIds: ['p_cat_ncm'],
    });
    render(<App client={client} />);

    // Custom UI homepage mounts
    expect(await screen.findByTitle('网易云曲库')).toBeInTheDocument();

    // Focusing search input must NOT jump away from Discover
    const searchInput = screen.getByLabelText('搜索歌曲、歌手或歌单');
    fireEvent.focus(searchInput);
    expect(screen.getByTitle('网易云曲库')).toBeInTheDocument();

    // Pressing Enter after input navigates to Search and displays partial error + retry button
    fireEvent.change(searchInput, { target: { value: '周杰伦' } });
    fireEvent.keyDown(searchInput, { key: 'Enter' });

    expect(await screen.findByRole('heading', { name: '“周杰伦”' })).toBeInTheDocument();
    expect(await screen.findByRole('alert')).toHaveTextContent(/部分曲库查询失败/);

    // Clicking per-provider Retry recovers QQ catalog
    const retryBtn = screen.getByRole('button', { name: '重试' });
    fireEvent.click(retryBtn);

    await waitFor(() => {
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });
  });

  it('imports local folder and relocates missing local file (F01)', async () => {
    client = new MemoryDesktopClient({ persist: false });
    render(<App client={client} />);

    await screen.findByTitle('网易云曲库');
    fireEvent.click(screen.getByTitle('本地音乐'));

    expect(await screen.findByRole('heading', { name: '本地资料库' })).toBeInTheDocument();
    expect(screen.getByText(/文件缺失 · 点击重定位/)).toBeInTheDocument();

    // Open import local folder dialog and confirm
    fireEvent.click(screen.getByRole('button', { name: '导入本地目录' }));
    expect(await screen.findByText('授权并导入本地音乐目录')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '选择目录' }));

    await waitFor(() => {
      expect(screen.getByText(/^夜曲 \(本地收藏_/)).toBeInTheDocument();
    });

    // Click missing local file -> opens relocate modal -> confirm relocate
    fireEvent.click(screen.getByText(/文件缺失 · 点击重定位/));
    expect(await screen.findByText('重新定位缺失的本地文件')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '选择音频文件' }));

    await waitFor(() => {
      expect(screen.queryByText(/文件缺失 · 点击重定位/)).not.toBeInTheDocument();
    });
  });

  it('requests a large cover only for the visible full player and expanded mini player', async () => {
    client = new MemoryDesktopClient({ persist: false });
    const snapshot = await client.app.bootstrap();
    if (!snapshot.ok || !snapshot.data.player.track) throw new Error('Missing test track');
    const url = `app://noramusic/catalog-art/${'b'.repeat(64)}`;
    snapshot.data.player.track = { ...snapshot.data.player.track, artwork: { kind: 'remote', url } };
    vi.spyOn(client.app, 'bootstrap').mockResolvedValue(snapshot);
    const { container } = render(<App client={client} />);
    await screen.findByTitle('网易云曲库');
    expect(container.querySelector('#pb-art-img')).toHaveAttribute('src', url);
    expect(container.querySelector('.fp-cover img')).toHaveAttribute('src', url);
    fireEvent.click(screen.getByRole('button', { name: '展开全屏播放' }));
    expect(container.querySelector('.fp-cover img')).toHaveAttribute('src', `${url}?size=large`);
    fireEvent.click(screen.getByRole('tab', { name: '黑胶' }));
    expect(container.querySelector('.vinyl-label img')).toHaveAttribute('src', `${url}?size=large`);
    fireEvent.click(screen.getByRole('button', { name: '收起全屏播放' }));
    fireEvent.click(screen.getByRole('button', { name: '迷你播放器' }));
    const compact = await screen.findByRole('button', { name: '展开全出血大封面模式' });
    expect(compact.querySelector('img')).toHaveAttribute('src', url);
    fireEvent.click(compact);
    expect(document.querySelector('.mini-artwork-bg')).toHaveAttribute('src', `${url}?size=large`);
  });

  it('controls playback dock, queue drawer, fullplay (cover/vinyl/pure + Esc), and desktop lyric lock/unlock (F02)', async () => {
    client = new MemoryDesktopClient({ persist: false });
    render(<App client={client} />);

    await screen.findByTitle('网易云曲库');

    // Play / pause via PlayerDock button
    const playBtn = screen.getByRole('button', { name: '播放' });
    fireEvent.click(playBtn);
    expect(await screen.findByRole('button', { name: '暂停' })).toBeInTheDocument();

    // Open FullPlay with F key and switch to Vinyl, then close with Esc
    fireEvent.keyDown(window, { key: 'f' });
    const fullPlayRegion = screen.getByLabelText('全屏沉浸播放');
    expect(fullPlayRegion).not.toHaveClass('closed');

    fireEvent.click(screen.getByRole('tab', { name: '黑胶' }));
    expect(screen.getByRole('tab', { name: '黑胶' })).toHaveAttribute('aria-selected', 'true');

    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.getByLabelText('全屏沉浸播放')).toHaveClass('closed');
    });

    // Open Desktop Lyric, lock it, and unlock via Ctrl+Alt+U
    fireEvent.click(screen.getByRole('button', { name: '桌面歌词' }));
    expect(await screen.findByRole('region', { name: '桌面歌词' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '锁定穿透' }));
    expect(screen.getByRole('region', { name: '桌面歌词' })).toHaveClass('locked');

    fireEvent.keyDown(window, { key: 'u', ctrlKey: true, altKey: true });
    await waitFor(() => {
      expect(screen.getByRole('region', { name: '桌面歌词' })).not.toHaveClass('locked');
    });
  });

  it('switches themes, manages 4-tab plugin center with install/enable separation & permission confirmation (F03)', async () => {
    client = new MemoryDesktopClient({ persist: false });
    render(<App client={client} />);

    await screen.findByTitle('网易云曲库');

    // Open Settings -> Appearance -> Dark Theme
    fireEvent.click(screen.getByRole('button', { name: /设置/ }));
    expect(await screen.findByRole('heading', { name: '设置' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '深色' }));
    await waitFor(() => {
      expect(document.documentElement.dataset.theme).toBe('dark');
    });

    // Switch to Plugin Center -> verify 4 tabs exist
    fireEvent.click(screen.getByRole('button', { name: /插件中心/ }));
    expect(screen.getByRole('tab', { name: /已安装/ })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /插件商店/ })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /更新/ })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /商店源/ })).toBeInTheDocument();

    // Go to Store tab and install YouTube Music plugin (installs disabled!)
    fireEvent.click(screen.getByRole('tab', { name: /插件商店/ }));
    const installButtons = screen.getAllByRole('button', { name: '安装' });
    fireEvent.click(installButtons[0]);

    // Switch back to Installed tab and attempt to enable -> permission modal appears
    fireEvent.click(screen.getByRole('tab', { name: /已安装/ }));
    const ytmSwitch = await screen.findByRole('switch', { name: '启用 YouTube Music 曲库' });
    expect(ytmSwitch).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(ytmSwitch);

    expect(await screen.findByText('插件权限授权确认')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '同意授权并启用' }));

    await waitFor(() => {
      expect(screen.getByRole('switch', { name: '停用 YouTube Music 曲库' })).toHaveAttribute(
        'aria-checked',
        'true'
      );
    });
  });

  it('renders standalone mini and lyric window roles cleanly', async () => {
    client = new MemoryDesktopClient({ persist: false, role: 'mini' });
    render(<App client={client} role="mini" />);
    expect(await screen.findByRole('region', { name: '迷你播放器' })).toBeInTheDocument();

    cleanup();
    client.dispose();

    client = new MemoryDesktopClient({ persist: false, role: 'lyric' });
    render(<App client={client} role="lyric" />);
    expect(await screen.findByRole('region', { name: '桌面歌词' })).toBeInTheDocument();
  });

  it('supports two-level Settings navigation with collapsible roadmap group and conflict indicator (F03)', async () => {
    client = new MemoryDesktopClient({ persist: false });
    const readRes = await client.settings.read();
    if (readRes.ok) {
      const withConflict = readRes.data.globalShortcuts.map((s, idx) =>
        idx === 0 ? { ...s, conflict: true } : s
      );
      await client.settings.patch({ globalShortcuts: withConflict });
    }
    render(<App client={client} />);

    await screen.findByTitle('网易云曲库');
    fireEvent.click(screen.getByRole('button', { name: /设置/ }));

    // Primary groups visible, roadmap items collapsed by default
    expect(await screen.findByText('外观与播放')).toBeInTheDocument();
    expect(screen.getByText('曲库与扩展')).toBeInTheDocument();
    expect(screen.getByText('效率与系统')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /网络与代理/ })).not.toBeInTheDocument();

    // Expanding 更多扩展 reveals roadmap items
    const moreToggle = screen.getByRole('button', { name: /更多扩展/ });
    expect(moreToggle).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(moreToggle);
    expect(moreToggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('button', { name: /网络与代理/ })).toBeInTheDocument();

    // Navigating to 快捷键 shows 系统冲突 badge
    fireEvent.click(screen.getByRole('button', { name: /快捷键/ }));
    expect(await screen.findByText('系统冲突')).toBeInTheDocument();
  });
});
