import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { DesktopProvider, MemoryDesktopClient } from '../client';
import { MiniWindow, miniModeFromHeight } from '../components/MiniWindow';

function renderMini(client: MemoryDesktopClient) {
  return render(
    <DesktopProvider client={client} role="mini">
      <div className="standalone-role-root">
        <MiniWindow standalone />
      </div>
    </DesktopProvider>
  );
}

describe('MiniWindow Apple Music 3-state resizable UI', () => {
  it('maps container heights to the 3 morph states cleanly', () => {
    expect(miniModeFromHeight(138)).toBe('compact');
    expect(miniModeFromHeight(194)).toBe('compact');
    expect(miniModeFromHeight(195)).toBe('artwork');
    expect(miniModeFromHeight(304)).toBe('artwork');
    expect(miniModeFromHeight(374)).toBe('artwork');
    expect(miniModeFromHeight(375)).toBe('expanded');
    expect(miniModeFromHeight(460)).toBe('expanded');
  });

  it('uses dedicated compact top bar without glass capsule and morphs across Compact -> Artwork -> Expanded', async () => {
    const client = new MemoryDesktopClient();
    const setMiniExpanded = vi.spyOn(client.app, 'setMiniExpanded');
    const { container } = renderMini(client);

    const mini = await screen.findByRole('region', { name: '迷你播放器' });
    expect(mini).toHaveAttribute('data-mode', 'compact');
    // Compact mode uses dedicated topbar + frameless icons (no dark glass capsule)
    expect(container.querySelector('.mini-compact-topbar')).toBeInTheDocument();
    expect(container.querySelector('.mini-frameless-tools')).toBeInTheDocument();
    expect(container.querySelector('.mini-glass-capsule')).not.toBeInTheDocument();

    // Click small cover -> Artwork mode (304x304) with Dark Liquid Glass capsule
    fireEvent.click(screen.getByRole('button', { name: '展开全出血大封面模式' }));
    expect(mini).toHaveAttribute('data-mode', 'artwork');
    expect(setMiniExpanded).toHaveBeenCalledWith(false, 'artwork');
    expect(container.querySelector('.mini-glass-capsule')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '喜爱' })).toBeInTheDocument();

    // Click collapse arrow -> back to Compact (138px)
    fireEvent.click(screen.getByRole('button', { name: '收起至紧凑模式' }));
    expect(mini).toHaveAttribute('data-mode', 'compact');
    expect(setMiniExpanded).toHaveBeenLastCalledWith(false, 'compact');

    // Click Lyrics icon -> Expanded mode (460px) with Lyrics tab active
    fireEvent.click(screen.getByRole('button', { name: '歌词' }));
    expect(mini).toHaveAttribute('data-mode', 'expanded');
    expect(setMiniExpanded).toHaveBeenLastCalledWith(true, 'expanded');
    expect(screen.getByRole('tab', { name: '歌词' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tabpanel', { name: '实时歌词' })).toBeInTheDocument();

    // Switch to Queue tab inside drawer -> synced with top bar Queue icon
    fireEvent.click(screen.getByRole('tab', { name: /待播清单/ }));
    expect(screen.getByRole('tab', { name: /待播清单/ })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tabpanel', { name: '待播清单' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '待播队列' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('switches platform chrome between macOS bare traffic lights and Windows 11 controls', async () => {
    const client = new MemoryDesktopClient();
    await client.settings.patch({ osStyle: 'windows' });
    const setAlwaysOnTop = vi.spyOn(client.app, 'setMiniAlwaysOnTop');
    renderMini(client);

    const mini = await screen.findByRole('region', { name: '迷你播放器' });
    expect(mini).toHaveAttribute('data-os-style', 'windows');

    fireEvent.click(screen.getByRole('button', { name: '取消置顶' }));
    await waitFor(() => expect(setAlwaysOnTop).toHaveBeenCalledWith(false));

    await act(async () => {
      await client.settings.patch({ osStyle: 'macos' });
    });
    await waitFor(() => expect(mini).toHaveAttribute('data-os-style', 'macos'));
    expect(screen.queryByRole('button', { name: '窗口置顶' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '关闭迷你播放器' })).toBeInTheDocument();
  });

  it('centers a sought lyric within its list without scrolling the surrounding window', async () => {
    const client = new MemoryDesktopClient({ persist: false, role: 'mini' });
    const { container } = renderMini(client);
    fireEvent.click(await screen.findByRole('button', { name: '歌词' }));

    const list = container.querySelector<HTMLElement>('.mini-lyrics-list')!;
    const line = list.querySelectorAll<HTMLButtonElement>('.mini-lyric-line')[5];
    Object.defineProperty(list, 'clientHeight', { value: 100 });
    Object.defineProperties(line, { offsetTop: { value: 240 }, offsetHeight: { value: 32 } });
    list.scrollTo = vi.fn();
    line.scrollIntoView = vi.fn();

    fireEvent.click(line);
    expect(line).toHaveClass('active');
    expect(list.scrollTo).toHaveBeenCalledWith(expect.objectContaining({ top: 206 }));
    expect(line.scrollIntoView).not.toHaveBeenCalled();
  });

  it('lets Escape dismiss the volume popup before returning from the standalone player', async () => {
    const client = new MemoryDesktopClient({ persist: false, role: 'mini' });
    const showMain = vi.spyOn(client.app, 'showMainWindow');
    renderMini(client);
    fireEvent.click(await screen.findByRole('button', { name: '歌词' }));
    fireEvent.click(screen.getByRole('button', { name: '音量控制' }));
    expect(screen.getByRole('dialog', { name: '调节音量' })).toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: '调节音量' })).not.toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape', repeat: true });
    expect(showMain).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(showMain).toHaveBeenCalledTimes(1);
  });

  it('supports transport, shuffle/repeat, time toggle, wheel volume, and Space play/pause', async () => {
    const client = new MemoryDesktopClient();
    const togglePlay = vi.spyOn(client.player, 'togglePlay');
    const setMode = vi.spyOn(client.player, 'setMode');
    const setVolume = vi.spyOn(client.player, 'setVolume');
    renderMini(client);

    const mini = await screen.findByRole('region', { name: '迷你播放器' });

    const timeToggle = screen.queryByRole('button', { name: '切换显示总时长' });
    if (timeToggle) {
      expect(timeToggle.textContent).toMatch(/^-/);
      fireEvent.click(timeToggle);
      const totalBtn = screen.getByRole('button', { name: '切换显示剩余时长' });
      expect(totalBtn.textContent).not.toMatch(/^-/);
      expect(totalBtn.textContent).not.toBe('--:--');
    }

    fireEvent.click(screen.getByRole('button', { name: '随机播放' }));
    expect(setMode).toHaveBeenCalledWith({ mode: 'shuffle' });

    fireEvent.click(screen.getByRole('button', { name: '循环播放' }));
    expect(setMode).toHaveBeenCalledWith({ mode: 'repeatOne' });

    fireEvent.wheel(mini, { deltaY: -100 });
    expect(setVolume).toHaveBeenCalled();

    fireEvent.keyDown(window, { code: 'Space', key: ' ' });
    expect(togglePlay).toHaveBeenCalled();
  });

  it('exposes all 8 resize handles and forwards start/move/end IPC events', async () => {
    const client = new MemoryDesktopClient();
    const resizeSpy = vi.spyOn(client.app, 'resizeMiniWindow');
    const { container } = renderMini(client);

    await screen.findByRole('region', { name: '迷你播放器' });
    const handles = container.querySelectorAll('.mini-resize-handle');
    expect(handles.length).toBe(8);

    const southHandle = container.querySelector('.mini-resize-s')!;
    fireEvent.pointerDown(southHandle, { button: 0, pointerId: 1 });
    fireEvent.pointerMove(southHandle, { pointerId: 1 });
    fireEvent.pointerUp(southHandle, { pointerId: 1 });

    expect(resizeSpy).toHaveBeenNthCalledWith(1, { phase: 'start', edge: 's' });
    expect(resizeSpy).toHaveBeenNthCalledWith(2, { phase: 'move', edge: 's' });
    expect(resizeSpy).toHaveBeenNthCalledWith(3, { phase: 'end', edge: 's' });

    const dragSpy = vi.spyOn(client.app, 'dragMiniWindow');
    const mini = screen.getByRole('region', { name: '迷你播放器' });
    fireEvent.pointerDown(mini, { button: 0, pointerId: 2 });
    fireEvent.pointerMove(mini, { pointerId: 2 });
    fireEvent.pointerUp(mini, { pointerId: 2 });

    expect(dragSpy).toHaveBeenNthCalledWith(1, { phase: 'start' });
    expect(dragSpy).toHaveBeenNthCalledWith(2, { phase: 'move' });
    expect(dragSpy).toHaveBeenNthCalledWith(3, { phase: 'end' });
  });
});
