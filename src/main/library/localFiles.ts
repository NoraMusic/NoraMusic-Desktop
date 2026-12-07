import { lstat, open, opendir, realpath, stat } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join, relative, sep } from 'node:path';
import { parseFile, type IAudioMetadata } from 'music-metadata';

const types: Record<string, string> = {
  '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.aac': 'audio/aac',
  '.flac': 'audio/flac', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.opus': 'audio/ogg',
};

export const localMime = (path: string): string | undefined => types[extname(path).toLowerCase()];
export const pathKey = (path: string): string => process.platform === 'win32' ? path.toLowerCase() : path;

export interface LocalMetadata {
  title: string;
  artists: string[];
  album?: string;
  durationMs: number | null;
  lyrics?: { text: string; source: 'lrc' | 'embedded' };
  picture?: { type: string; data: Uint8Array };
}

export async function verifyLocalPath(root: string, path: string): Promise<string> {
  const [resolvedRoot, resolvedPath] = await Promise.all([realpath(root), realpath(path)]);
  const suffix = relative(pathKey(resolvedRoot), pathKey(resolvedPath));
  if (pathKey(resolvedRoot) !== pathKey(root) || !suffix || suffix === '..'
    || suffix.startsWith(`..${sep}`) || isAbsolute(suffix)) {
    throw new Error('External local file');
  }
  const info = await stat(resolvedPath);
  if (!info.isFile()) throw new Error('Invalid local file');
  return resolvedPath;
}

export async function* walkAudio(root: string, signal: AbortSignal, depth = 0): AsyncGenerator<string> {
  if (depth > 32) return;
  const entries = await opendir(root);
  for await (const entry of entries) {
    signal.throwIfAborted();
    const path = join(root, entry.name);
    if (entry.isDirectory() && !entry.isSymbolicLink()) {
      yield* walkAudio(path, signal, depth + 1);
    } else if (entry.isFile() && localMime(path)) yield path;
  }
}

export async function readLocalMetadata(root: string, path: string): Promise<LocalMetadata> {
  const metadata = await parseFile(path, { duration: true }).catch((): IAudioMetadata | undefined => undefined);
  const common = metadata?.common;
  const image = common?.picture?.find((picture) =>
    picture.data.byteLength <= 4 * 1024 * 1024
    && ['image/jpeg', 'image/png', 'image/webp'].includes(picture.format),
  );
  const seconds = metadata?.format.duration;
  const lrcPath = join(dirname(path), `${basename(path, extname(path))}.lrc`);
  const lrc = await readLyricsFile(root, lrcPath).catch(() => undefined);
  const embedded = common?.lyrics?.find((row) => row.text && row.text.length <= 512 * 1024)?.text;
  return {
    title: common?.title?.trim().slice(0, 512) || basename(path, extname(path)),
    artists: (common?.artists || (common?.artist ? [common.artist] : []))
      .filter(Boolean).slice(0, 32).map((artist) => artist.slice(0, 256)),
    album: common?.album?.slice(0, 512),
    durationMs: seconds && Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds * 1000) : null,
    lyrics: lrc ? { text: lrc, source: 'lrc' } : embedded ? { text: embedded, source: 'embedded' } : undefined,
    picture: image && { type: image.format, data: image.data },
  };
}

async function readLyricsFile(root: string, path: string): Promise<string | undefined> {
  if ((await lstat(path)).isSymbolicLink()) return;
  const file = await open(await verifyLocalPath(root, path), 'r');
  try {
    const buffer = Buffer.alloc(512 * 1024 + 1);
    const { bytesRead } = await file.read(buffer);
    if (bytesRead < buffer.length) return buffer.toString('utf8', 0, bytesRead);
  } finally {
    await file.close();
  }
}
