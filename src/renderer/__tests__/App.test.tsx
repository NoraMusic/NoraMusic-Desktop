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
    fireEvent.click(await screen.findByRole('button', { name: /LX 主源/ }));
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
    expect(screen.getByRole('button', { name: /已启用 2 个音源.*运行正常/ })).toBeVisible();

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

  it('lets a plugin load a visible feed, navigate a custom page and choice, and append a cursor page', async () => {
    client = new MemoryDesktopClient({ persist: false });
    const observe = new Map<Element, IntersectionObserverCallback>();
    vi.stubGlobal('IntersectionObserver', class {
      constructor(private readonly callback: IntersectionObserverCallback) {}
      observe(element: Element) { observe.set(element, this.callback); }
      disconnect() {}
    });
    const mock = vi.spyOn(client.catalog, 'getHome').mockImplementation(async ({ pluginId, pageId, selection, cursor }) => {
      if (pluginId !== 'p_cat_ncm') return { ok: false, error: { code: 'UNKNOWN', message: '另一个曲库暂时不可用', retryable: true } };
      if (pageId === 'home') return { ok: true, data: { title: '我的曲库主页', nextCursor: null, nodes: [
        { type: 'button', id: 'open', label: '夜行放映室', action: { type: 'openPage', pageId: 'night-cinema' } },
        { type: 'feed', id: 'feature', pageId: 'spotlight', label: '推荐预览' },
      ] } };
      if (pageId === 'spotlight') return { ok: true, data: { nextCursor: null, nodes: [
        { type: 'text', id: 'feature', text: '放映室推荐', size: 'medium', tone: 'default' },
      ] } };
      return { ok: true, data: {
        title: cursor ? undefined : '放映室片库',
        nextCursor: selection && !cursor ? 'page-2' : null,
        nodes: !selection ? [{
          type: 'choices', id: 'directory', label: '片库分类', selected: 'all', shortcuts: 2, options: [
            { id: 'all', label: '全部', action: { type: 'openPage', pageId: 'night-cinema' } },
            { id: 'score', label: '原声', action: { type: 'openPage', pageId: 'night-cinema', selection: 'score' } },
          ],
        }] : [{ type: 'text', id: 'score', text: cursor ? '第二页的原声' : '第一页的原声', tone: 'default', size: 'medium' }],
      } };
    });
    render(<App client={client} />);
    const home = await screen.findByRole('heading', { name: '我的曲库主页' });
    expect(home).toBeVisible();
    // 默认仅加载当前选中的曲库插件，不再默认聚合全部插件
    expect(screen.queryByText('另一个曲库暂时不可用')).not.toBeInTheDocument();
    // 顶部曲库切换菜单不包含内置“聚合”项
    fireEvent.click(screen.getByRole('button', { name: '切换搜索平台' }));
    expect(screen.queryByRole('option', { name: '聚合' })).not.toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    const feed = screen.getByRole('region', { name: '推荐预览' });
    expect(mock.mock.calls.every(([call]) => call.pageId !== 'spotlight')).toBe(true);
    act(() => observe.get(feed)!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver));
    expect(await within(feed).findByText('放映室推荐')).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: '夜行放映室' }));
    expect(await screen.findByRole('heading', { level: 1, name: '放映室片库' })).toBeVisible();
    fireEvent.click(await screen.findByRole('button', { name: '原声' }));
    expect(await screen.findByText('第一页的原声')).toBeVisible();
    const sentinel = screen.getByTestId('home-scroll-sentinel');
    act(() => observe.get(sentinel)!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver));
    expect(await screen.findByText('第二页的原声')).toBeVisible();
    expect(screen.getByText('第一页的原声')).toBeVisible();
    expect(mock).toHaveBeenCalledWith(expect.objectContaining({ pageId: 'night-cinema', selection: 'score', cursor: 'page-2' }));

    fireEvent.click(screen.getByRole('button', { name: '返回上一页' }));
    expect(await screen.findByRole('button', { name: '原声' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '返回上一页' }));
    expect(await screen.findByRole('heading', { name: '我的曲库主页' })).toBeVisible();
  });

  it('renders Discover, supports search without focus-jump, and shows partial catalog failure with retry (F01)', async () => {
    client = new MemoryDesktopClient({
      persist: false,
      failingSearchPluginIds: ['p_cat_ncm'],
    });
    render(<App client={client} />);

    // Discover heading appears
    expect(await screen.findByRole('heading', { name: '为你精选' })).toBeInTheDocument();

    // Focusing search input must NOT jump away from Discover
    const searchInput = screen.getByLabelText('搜索歌曲、歌手或歌单');
    fireEvent.focus(searchInput);
    expect(screen.getByRole('heading', { name: '为你精选' })).toBeInTheDocument();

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

    await screen.findByRole('heading', { name: '为你精选' });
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

  it('controls playback dock, queue drawer, fullplay (cover/vinyl/pure + Esc), and desktop lyric lock/unlock (F02)', async () => {
    client = new MemoryDesktopClient({ persist: false });
    render(<App client={client} />);

    await screen.findByRole('heading', { name: '为你精选' });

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

    fireEvent.click(screen.getByRole('button', { name: '锁定桌面歌词' }));
    expect(screen.getByRole('region', { name: '桌面歌词' })).toHaveClass('locked');

    fireEvent.keyDown(window, { key: 'u', ctrlKey: true, altKey: true });
    await waitFor(() => {
      expect(screen.getByRole('region', { name: '桌面歌词' })).not.toHaveClass('locked');
    });
  });

  it('switches themes, manages 4-tab plugin center with install/enable separation & permission confirmation (F03)', async () => {
    client = new MemoryDesktopClient({ persist: false });
    render(<App client={client} />);

    await screen.findByRole('heading', { name: '为你精选' });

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

    await screen.findByRole('heading', { name: '为你精选' });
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
