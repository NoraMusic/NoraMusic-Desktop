import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import type { RemoteArtwork } from '../catalog/remoteArtwork';

export const APP_ORIGIN = 'app://noramusic';
export const AUDIO_ORIGIN = 'app://audio';
export const AUDIO_PAGE = `${AUDIO_ORIGIN}/index.html`;

const UI_POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

const AUDIO_POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  'media-src nora-media:',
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

export function createRendererProtocol(renderer: string, artwork: string, remoteArtwork: RemoteArtwork) {
  return async (request: Request): Promise<Response> => {
    if (!['GET', 'HEAD'].includes(request.method)) return new Response(null, { status: 405 });
    const url = new URL(request.url);
    if (url.protocol !== 'app:' || url.host !== 'noramusic' || url.username || url.password) return missing();
    const path = url.pathname === '/' ? '/index.html' : url.pathname;
    if (path === '/placeholder.svg') return respond(request, PLACEHOLDER, MIME['.svg'], UI_POLICY);
    const remote = /^\/catalog-art\/([a-f0-9]{64})$/.exec(path);
    if (remote) {
      const image = await remoteArtwork.read(remote[1]);
      if (image) return respond(request, new Uint8Array(image.bytes), image.mime, UI_POLICY);
      return respond(request, PLACEHOLDER, MIME['.svg'], UI_POLICY);
    }
    let file: string;
    if (/^\/local-art\/[\da-f-]{36}\.(?:jpg|png|webp)$/.test(path)) {
      file = join(artwork, path.slice('/local-art/'.length));
    } else if (path === '/index.html' || isBundledAsset(path)) {
      file = join(renderer, path.slice(1));
    } else {
      return missing();
    }
    return await serve(request, file, MIME[extname(file)] ?? 'application/octet-stream', UI_POLICY);
  };
}

export function createAudioProtocol(desktop: string) {
  return (request: Request): Promise<Response> | Response => {
    if (!['GET', 'HEAD'].includes(request.method)) return new Response(null, { status: 405 });
    if (request.url === AUDIO_PAGE) {
      return respond(request, '<!doctype html><meta charset="utf-8"><title>NoraMusic Audio</title><script defer src="./audio.js"></script>', MIME['.html'], AUDIO_POLICY);
    }
    if (request.url === `${AUDIO_ORIGIN}/audio.js`) {
      return serve(request, join(desktop, 'audio.js'), MIME['.js'], AUDIO_POLICY);
    }
    return missing();
  };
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
