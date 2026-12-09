import { describe, expect, it } from 'vitest';
import { fpEqToProEq, proEqToFpEq } from '../../shared/audioSettings';
import type { TrackSummary } from '../../shared';
import type { AudioCommand } from '../contracts/audio';
import { validateIpcRequest } from '../contracts/ipc';
import type { DesktopStorage } from '../library/storage';
import { deviceUrl, parseDescription, seekTime, soapBody } from '../playback/dlnaService';
import { matchQueue, parseQueueImport } from '../playback/playlistImport';
import { AudioSettingsService } from '../settings/audioSettingsService';
import { SettingsService } from '../settings/settingsService';

describe('real audio settings commands', () => {
  it('commits A/B and preferred devices only after the engine acknowledges routing', async () => {
    const settings = new SettingsService({ write: async () => {} } as unknown as DesktopStorage);
    const commands: AudioCommand[] = [];
    const audio = new AudioSettingsService(settings, (command) => commands.push(command), () => {}, () => {});
    audio.event({ type: 'outputs', devices: [{ id: 'headset', label: 'Headset' }], canSelect: true });
    await audio.assign('B', 'headset');
    const changed = audio.toggle();
    await Promise.resolve();
    const attempted = commands.pop();
    expect(attempted?.type).toBe('setOutput');
    expect(settings.snapshot().outputDevice).toBe('');
    if (attempted?.type === 'setOutput') audio.event({ type: 'outputResult', requestId: attempted.requestId, ok: true });
    expect(await changed).toEqual({ active: 'B', device: 'Headset' });
    expect(settings.snapshot().outputDevice).toBe('headset');
    expect(audio.snapshot().activeDeviceId).toBe('headset');
  });

  it('maps the five bands to paired professional EQ bands', () => {
    const quick = [-6, -2, 0, 3, 6];
    expect(fpEqToProEq(quick)).toEqual([-12, -12, -4, -4, 0, 0, 6, 6, 12, 12]);
    expect(proEqToFpEq(fpEqToProEq(quick))).toEqual(quick);
  });

  it('limits audio and new queue commands to the trusted main window', () => {
    for (const role of ['mini', 'lyric'] as const) {
      for (const command of ['audio:setOutput', 'audio:scanDlna', 'audio:setSpectrum', 'queue:importPlaylist']) {
        expect(validateIpcRequest(command, {}, { role, isMainFrame: true, origin: 'app://noramusic', expectedOrigin: 'app://noramusic' }).ok).toBe(false);
      }
    }
  });
});

it('matches M3U paths and track metadata without importing arbitrary remote URLs', () => {
  const entries = parseQueueImport('#EXTM3U\n#EXTINF:211,Art - Song\nsub/song.mp3\nhttps://example.test/untrusted.mp3', '/music/queue.m3u8');
  const track = { id: 'local:1', title: 'Song', artistText: 'Art' } as TrackSummary;
  expect(matchQueue(entries, [{ track, path: '/music/sub/song.mp3' }])).toEqual([track]);
});

it('reads AVTransport from a device description and constrains control URLs to the responding peer', () => {
  const location = deviceUrl('http://192.168.10.22:1234/upnp/device.xml', '192.168.10.22');
  const xml = '<root><friendlyName>Living &amp; Dining</friendlyName><serviceList><service><serviceType>urn:schemas-upnp-org:service:AVTransport:1</serviceType><controlURL>control</controlURL></service></serviceList></root>';
  expect(parseDescription(xml, location, '192.168.10.11')).toMatchObject({ name: 'Living & Dining', address: '192.168.10.22', url: new URL('http://192.168.10.22:1234/upnp/control') });
  expect(() => parseDescription(xml.replace('>control<', '>http://192.168.10.23/control<'), location, '192.168.10.11')).toThrow();
  expect(() => deviceUrl('http://127.0.0.1/forbidden', '127.0.0.1')).toThrow();
  expect(seekTime(3_665_000)).toBe('01:01:05');
  expect(soapBody('urn:example', 'Play', { CurrentURI: 'http://192.168.10.22/a?b=1&c=2' })).toContain('b=1&amp;c=2');
});
