import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import electron from 'electron';
import { build } from 'esbuild';
import { readOfficialPublishers } from './build-desktop.mjs';
import { measurePackaged, smokePackaged } from './smoke-packaged.mjs';

const { values: { packaged, 'live-https': liveHttps, ffmpeg, 'windows-media': windowsMedia,
  'windows-installer': windowsInstaller, performance, 'soak-minutes': soak,
  'official-store-preview': officialPreview, 'live-official-store': officialPublishers,
  'desktop-lyric': desktopLyric, 'audio-cache': audioCache } } = parseArgs({
  options: {
    packaged: { type: 'string' }, 'live-https': { type: 'boolean' }, ffmpeg: { type: 'string' },
    'windows-media': { type: 'boolean' }, 'windows-installer': { type: 'boolean' },
    performance: { type: 'boolean' }, 'soak-minutes': { type: 'string' }, 'official-store-preview': { type: 'boolean' },
    'live-official-store': { type: 'string' }, 'desktop-lyric': { type: 'boolean' }, 'audio-cache': { type: 'boolean' },
  },
});
if (windowsMedia && (process.platform !== 'win32' || !packaged)) {
  throw new Error('--windows-media requires a packaged Windows executable');
}
if (windowsInstaller && (process.platform !== 'win32' || process.arch !== 'x64' || performance || soak !== undefined)) {
  throw new Error('--windows-installer requires Windows x64 and runs as part of the functional smoke');
}
if (performance && (!packaged || windowsMedia || liveHttps || ffmpeg)) {
  throw new Error('--performance requires --packaged and runs separately from playback smoke options');
}
if (soak !== undefined && (!Number.isFinite(Number(soak)) || Number(soak) <= 0 || Number(soak) > 60
  || packaged || windowsMedia || liveHttps || ffmpeg || performance)) {
  throw new Error('--soak-minutes accepts a positive duration up to 60 and runs separately from other smoke modes');
}
if (officialPreview && (packaged || ffmpeg || liveHttps || windowsInstaller || windowsMedia || performance || soak !== undefined)) {
  throw new Error('--official-store-preview runs separately from the other smoke modes');
}
if (officialPublishers !== undefined
  && (!officialPublishers || officialPreview || packaged || ffmpeg || liveHttps || windowsInstaller || windowsMedia || performance || soak !== undefined)) {
  throw new Error('--live-official-store requires a public publisher records file and runs separately from the other smoke modes');
}
if (desktopLyric && (packaged || ffmpeg || liveHttps || windowsInstaller || windowsMedia
  || performance || soak !== undefined || officialPreview || officialPublishers !== undefined)) {
  throw new Error('--desktop-lyric runs separately from other smoke modes');
}
if (audioCache && (packaged || ffmpeg || liveHttps || windowsInstaller || windowsMedia
  || performance || soak !== undefined || officialPreview || officialPublishers !== undefined || desktopLyric)) {
  throw new Error('--audio-cache runs separately from other smoke modes');
}
const pluginRepo = resolve(process.env.NORA_PLUGINS_ROOT ?? '../NoraMusic-Plugins');
const scratch = await realpath(tmpdir());
const prefix = join(scratch, 'nora-smoke-');
const profile = await mkdtemp(prefix);
const fixtures = join(profile, 'plugin-fixtures');
const runner = resolve('dist', `${basename(profile)}.cjs`);
try {
  if (!officialPublishers && !desktopLyric && !audioCache) {
    const authorExample = !officialPreview && soak === undefined && !performance ? ['--typescript'] : [];
    await run(process.execPath, [join(pluginRepo, 'tools', 'smoke-fixtures.mjs'), '--out', fixtures, ...authorExample], { cwd: pluginRepo });
  }
  const publisherFile = officialPreview ? join(fixtures, 'official-publishers.json') : officialPublishers;
  await build({
    entryPoints: ['scripts/smoke-desktop.ts'],
    outfile: runner,
    bundle: true,
    platform: 'node',
    target: 'node24',
    packages: 'external',
    define: {
      NORA_SMOKE_OFFICIAL_PUBLISHERS: JSON.stringify(await readOfficialPublishers(publisherFile)),
    },
  });
  if (ffmpeg) await prepareFormats(ffmpeg);
  const options = {
    env: {
      ...process.env, NORA_SMOKE_PROFILE: profile, NORA_SMOKE_FIXTURES: fixtures,
      NORA_SMOKE_DESKTOP: resolve('dist/desktop'),
    },
  };
  if (audioCache) {
    await run(electron, [runner, '--audio-cache'], options);
    await run(electron, [runner, '--audio-cache', '--restore-smoke'], options);
  } else if (desktopLyric) {
    await run(electron, [runner, '--desktop-lyric'], options);
  } else if (officialPreview) {
    await run(electron, [runner, '--official-store-preview'], options);
    await run(electron, [runner, '--restore-official-store'], options);
  } else if (officialPublishers) {
    await run(electron, [runner, '--live-official-store'], options);
  } else if (soak !== undefined) {
    await run(electron, [runner, `--soak-minutes=${soak}`], options);
  } else if (performance) {
    await run(electron, [runner, '--prepare-performance'], options);
    await measurePackaged(resolve(packaged), profile);
  } else {
    await run(electron, [runner], options);
    await run(electron, [runner, '--restore-smoke'], options);
    if (packaged) await smokePackaged(resolve(packaged), profile, windowsMedia);
    if (windowsInstaller) {
      const { smokeWindowsInstaller } = await import('./smoke-win-installer.mjs');
      await smokeWindowsInstaller(profile);
    }
    if (liveHttps) await run(electron, [runner, '--live-https'], options);
  }
} finally {
  const target = await realpath(profile);
  if (target === profile && dirname(target) === scratch && basename(target).startsWith('nora-smoke-')) {
    await rm(target, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  }
  await rm(runner, { force: true });
}

function run(program, args, options) {
  return new Promise((resolve, reject) => {
    const proc = spawn(program, args, {
      ...options,
      stdio: 'inherit',
      windowsHide: true,
    });
    proc.once('error', reject);
    proc.once('exit', (code) => code === 0 ? resolve() : reject(new Error(`${basename(program)} exited with ${code}`)));
  });
}

async function prepareFormats(program) {
  const library = join(profile, '样本音乐');
  await mkdir(library);
  for (const [file, codec] of [['MP3.mp3', 'libmp3lame'], ['AAC.m4a', 'aac'], ['FLAC.flac', 'flac']]) {
    await run(program, [
      '-hide_banner', '-loglevel', 'error', '-nostdin', '-i', join(fixtures, 'tone.wav'),
      '-ar', '44100', '-c:a', codec, join(library, file),
    ], {});
  }
}
