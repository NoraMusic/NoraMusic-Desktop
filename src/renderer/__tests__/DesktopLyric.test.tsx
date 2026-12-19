import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { DesktopProvider, MemoryDesktopClient } from '../client';
import { DesktopLyric } from '../components/DesktopLyric';

function renderLyric(client: MemoryDesktopClient) {
  return render(
    <DesktopProvider client={client} role="lyric">
      <div className="standalone-role-root">
        <DesktopLyric standalone />
      </div>
    </DesktopProvider>
  );
}

describe('DesktopLyric LyricsX minimalist window', () => {
  it('renders frosted subtitle bar by default and opens 6-item appearance popover', async () => {
    const client = new MemoryDesktopClient();
    const patchSpy = vi.spyOn(client.settings, 'patch');
    renderLyric(client);

    const region = await screen.findByRole('region', { name: '桌面歌词' });
    expect(region).toHaveClass('lx-lyric-root', 'style-glass', 'double-line', 'sweep-word');
    expect(screen.queryByRole('dialog', { name: '桌面歌词外观设置' })).not.toBeInTheDocument();

    // Open level-2 settings popover
    fireEvent.click(screen.getByRole('button', { name: '外观设置' }));
    const dialog = screen.getByRole('dialog', { name: '桌面歌词外观设置' });
    expect(dialog).toBeInTheDocument();
    expect(region).toHaveClass('lx-popover-open');

    // Toggle 1: single line
    fireEvent.click(screen.getByRole('button', { name: '单行' }));
    expect(patchSpy).toHaveBeenCalledWith(expect.objectContaining({ dlSubMode: 'none', lrcDoubleLine: false }));

    // Toggle 2: whole-line highlight
    fireEvent.click(screen.getByRole('button', { name: '整行高亮' }));
    expect(patchSpy).toHaveBeenCalledWith({ lrcWordByWord: false });

    // Toggle 3: frameless style
    fireEvent.click(screen.getByRole('button', { name: '纯无框' }));
    expect(patchSpy).toHaveBeenCalledWith({ dlStyle: 'float' });

    // Slider 4: font size
    fireEvent.change(screen.getByRole('slider', { name: '字号大小' }), { target: { value: '28' } });
    expect(patchSpy).toHaveBeenCalledWith({ dlFontSize: 28, lrcSize: 28 });

    // Slider 5: background opacity
    fireEvent.change(screen.getByRole('slider', { name: '背景浓淡' }), { target: { value: '50' } });
    expect(patchSpy).toHaveBeenCalledWith({ dlBgAlpha: 50 });

    // Stepper 6: lyric offset +100ms
    fireEvent.click(screen.getByRole('button', { name: '歌词延后 100 毫秒' }));
    expect(patchSpy).toHaveBeenCalledWith({ lyricOffsetMs: 100 });
  });

  it('closes popover and activates pure click-through when locked', async () => {
    const client = new MemoryDesktopClient();
    const lockSpy = vi.spyOn(client.app, 'setDesktopLyricLocked');
    const interactiveSpy = vi.spyOn(client.app, 'setDesktopLyricInteractive');
    renderLyric(client);

    const region = await screen.findByRole('region', { name: '桌面歌词' });
    fireEvent.click(screen.getByRole('button', { name: '外观设置' }));
    expect(screen.getByRole('dialog', { name: '桌面歌词外观设置' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '锁定穿透' }));
    expect(lockSpy).toHaveBeenCalledWith(true);
    expect(screen.queryByRole('dialog', { name: '桌面歌词外观设置' })).not.toBeInTheDocument();
    expect(region).toHaveClass('locked');
    expect(interactiveSpy).toHaveBeenLastCalledWith(false, false);

    // Floating unlock pill unlocks directly from the lyric window
    fireEvent.click(screen.getByRole('button', { name: '解锁桌面歌词' }));
    expect(lockSpy).toHaveBeenLastCalledWith(false);
  });
});
