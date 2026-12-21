import { readFile, realpath } from 'node:fs/promises';
import { basename, dirname, extname, join } from 'node:path';
import { sizedArtworkUrl, type ArtworkSize } from '../../shared/playlistArtwork';
import { artworkPlaylistId, artworkTrackId } from '../catalog/trackArtwork';
import { backgroundType, BACKGROUND_PREFIX } from '../settings/backgroundService';
import { openLocal } from '../playback/mediaBroker';
import type { ArtworkImage, RemoteArtwork } from '../catalog/remoteArtwork';
import type { CloudAvatarImage } from '../cloud/cloudApi';

export const APP_ORIGIN = 'app://noramusic';
export const AUDIO_ORIGIN = 'app://audio';
export const AUDIO_PAGE = `${AUDIO_ORIGIN}/index.html`;

const UI_POLICY = [
  "default-src 'none'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' app: data:",
  "font-src 'self'",
  "media-src 'self'",
  "frame-src 'self' https: data:",
  "connect-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

const AUDIO_POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  'media-src nora-media:',
  "img-src 'self'",
  "connect-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

const PLACEHOLDER = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="12" fill="#39475c"/><path d="M28 25v17a5 5 0 1 1-3-4V20l17-4v22a5 5 0 1 1-3-4V22z" fill="white"/></svg>`;

export function createRendererProtocol(
  renderer: string, artwork: string, remoteArtwork: RemoteArtwork,
  background?: { directory: string; current: () => string },
  readTrackArtwork?: (id: string, size?: ArtworkSize) => Promise<ArtworkImage | undefined>,
  readAccountAvatar?: (id: string) => CloudAvatarImage | undefined,
  readPlaylistArtwork?: (id: string, size?: ArtworkSize) => Promise<{ image?: ArtworkImage; fallback: string } | undefined>,
  readPluginIcon?: (id: string) => Promise<{ bytes: Buffer; mime: string } | undefined> | undefined,
) {
  return async function render(request: Request): Promise<Response> {
    if (!['GET', 'HEAD'].includes(request.method)) return new Response(null, { status: 405 });
    const url = new URL(request.url);
    if (url.protocol !== 'app:' || url.host !== 'noramusic' || url.username || url.password) return missing();
    const path = url.pathname === '/' ? '/index.html' : url.pathname;
    if (path === '/placeholder.svg') return respond(request, PLACEHOLDER, MIME['.svg'], UI_POLICY);
    const pluginIcon = /^\/plugin-icon\/([a-f0-9]{64})$/.exec(path);
    if (pluginIcon) {
      const image = await readPluginIcon?.(pluginIcon[1]);
      if (!image) return missing();
      const response = respond(request, new Uint8Array(image.bytes), image.mime, "default-src 'none'; sandbox");
      response.headers.set('Cache-Control', 'private, max-age=300');
      return response;
    }
    const avatar = /^\/account-avatar\/([a-f0-9-]{36})$/.exec(path);
    if (avatar) {
      const image = readAccountAvatar?.(avatar[1]);
      if (!image) return missing();
      const response = respond(request, new Uint8Array(image.bytes), image.mime, UI_POLICY);
      response.headers.set('Cross-Origin-Resource-Policy', 'same-origin');
      return response;
    }
    if (path.startsWith(BACKGROUND_PREFIX)) {
      const mime = backgroundType(path);
      if (!mime || !background || path !== background.current()) return missing();
      try {
        const root = join(await realpath(dirname(background.directory)), basename(background.directory));
        const response = await openLocal({ kind: 'local', root, path: join(root, path.slice(BACKGROUND_PREFIX.length)), mime },
          request.method as 'GET' | 'HEAD', request.headers.get('range') ?? undefined, request.signal);
        response.headers.set('Content-Security-Policy', UI_POLICY);
        response.headers.set('X-Content-Type-Options', 'nosniff');
        return response;
      } catch { return missing(); }
    }
    const remote = /^\/catalog-art\/([a-f0-9]{64})$/.exec(path);
    const trackId = artworkTrackId(path);
    const size = url.search === '?size=large' ? 'large' : url.search === '?size=card' ? 'card' : undefined;
    if (remote || trackId) {
      const image = trackId ? await readTrackArtwork?.(trackId, size) : await remoteArtwork.read(remote![1], { size });
      if (image) return respond(request, new Uint8Array(image.bytes), image.mime, UI_POLICY);
      return respond(request, PLACEHOLDER, MIME['.svg'], UI_POLICY);
    }
    const playlistId = artworkPlaylistId(path);
    if (playlistId) {
      const cover = await readPlaylistArtwork?.(playlistId, size);
      if (cover?.image) return respond(request, new Uint8Array(cover.image.bytes), cover.image.mime, UI_POLICY);
      if (cover && audioCoverUrl(cover.fallback)) {
        return render(new Request(new URL(sizedArtworkUrl(cover.fallback, size), APP_ORIGIN), { method: request.method, signal: request.signal }));
      }
      return respond(request, PLACEHOLDER, MIME['.svg'], UI_POLICY);
    }
    let file: string;
    if (/^\/local-art\/(?:pl-)?[\da-f-]{36}\.(?:jpg|png|webp)$/.test(path)) {
      try {
        const root = join(await realpath(dirname(artwork)), basename(artwork));
        const name = path.slice('/local-art/'.length);
        const response = await openLocal({ kind: 'local', root, path: join(root, name), mime: MIME[extname(name)] },
          request.method as 'GET' | 'HEAD', undefined, request.signal);
        response.headers.set('Content-Security-Policy', UI_POLICY);
        response.headers.set('X-Content-Type-Options', 'nosniff');
        response.headers.set('Cache-Control', 'no-store');
        return response;
      } catch { return missing(); }
    } else if (path === '/index.html' || isBundledAsset(path)) {
      file = join(renderer, path.slice(1));
    } else {
      return missing();
    }
    return await serve(request, file, MIME[extname(file)] ?? 'application/octet-stream', UI_POLICY);
  };
}

export function audioCoverUrl(artwork: string | undefined): string | undefined {
  if (!artwork) return;
  try {
    const url = new URL(artwork, APP_ORIGIN);
    if (url.protocol !== 'app:' || url.host !== 'noramusic' || url.username || url.password || url.search || url.hash) return;
    if (!artworkTrackId(url.pathname)
      && !/^\/(?:local-art\/[a-f0-9-]{36}\.(?:jpg|png|webp)|catalog-art\/[a-f0-9]{64}|assets\/desktop\/cover-[1-5]\.jpg)$/.test(url.pathname)) return;
    return `${AUDIO_ORIGIN}/cover${url.pathname}`;
  } catch { return; }
}

export function createAudioProtocol(desktop: string, cover?: { current: () => string | undefined; read: ReturnType<typeof createRendererProtocol> }) {
  return (request: Request): Promise<Response> | Response => {
    if (!['GET', 'HEAD'].includes(request.method)) return new Response(null, { status: 405 });
    if (request.url === AUDIO_PAGE) {
      return respond(request, '<!doctype html><meta charset="utf-8"><title>NoraMusic Audio</title><script defer src="./audio.js"></script>', MIME['.html'], AUDIO_POLICY);
    }
    if (request.url === `${AUDIO_ORIGIN}/audio.js`) {
      return serve(request, join(desktop, 'audio.js'), MIME['.js'], AUDIO_POLICY);
    }
    if (cover && request.url === cover.current() && request.url.startsWith(`${AUDIO_ORIGIN}/cover/`)) {
      return cover.read(new Request(mediaArtworkUrl(request.url), { method: request.method, signal: request.signal }));
    }
    return missing();
  };
}

export function mediaArtworkUrl(audioUrl: string): string {
  return sizedArtworkUrl(APP_ORIGIN + new URL(audioUrl).pathname.slice('/cover'.length), 'large');
}

function isBundledAsset(path: string): boolean {
  return path.startsWith('/assets/') && path.slice(1).split('/').every((part) => /^[\w-][\w.-]*$/.test(part));
}

function missing(): Response { return new Response(null, { status: 404 }); }

async function serve(request: Request, file: string, mime: string, policy: string): Promise<Response> {
  try {
    return respond(request, new Uint8Array(await readFile(file)), mime, policy);
  } catch {
    return missing();
  }
}

function respond(request: Request, body: BodyInit, mime: string, policy: string): Response {
  return new Response(request.method === 'HEAD' ? null : body, {
    headers: {
      'Content-Type': mime,
      'Content-Security-Policy': policy,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
    },
  });
}
