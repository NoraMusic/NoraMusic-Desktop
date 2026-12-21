import type { ArtworkSize } from '../../shared/playlistArtwork';

// Existing libraries and cloud snapshots often only have the list thumbnail.
// Only change known resize parameters on their original CDN, never signed URLs.
export function artworkVariant(url: URL, size: ArtworkSize): string | undefined {
  const { hostname, pathname, search, origin } = url;
  if (size === 'large' && /^p\d+\.music\.126\.net$/.test(hostname) && /^\?param=\d{1,3}y\d{1,3}$/.test(search)) {
    const [width, height] = search.slice(7).split('y').map(Number);
    if (width === height && width > 0 && width < 800) return `${origin}${pathname}?param=800y800`;
  }
  if (search) return;

  let path = pathname;
  if (/^img[1-4]\.(?:kwcdn\.)?kuwo\.cn$/.test(hostname)) {
    const target = size === 'large' ? 1000 : 500;
    path = path.replace(/^\/star\/albumcover\/(\d{2,3})\//, (match, pixels) =>
      Number(pixels) < target ? `/star/albumcover/${target}/` : match);
  } else if (size === 'large') {
    if (hostname === 'imge.kugou.com' || hostname === 'imgessl.kugou.com') {
      path = path.replace(/^\/stdmusic\/(?:120|150|240|400)\//, '/stdmusic/800/');
    } else if (hostname === 'y.gtimg.cn') {
      path = path.replace(/^\/music\/photo_new\/T002R(?:150x150|300x300|500x500)(?=M000\w+\.jpg$)/, '/music/photo_new/T002R800x800');
    } else if (/^p\d+-luna\.douyinpic\.com$/.test(hostname)) {
      path = path.replace(/-qishui:0:360\.image$/, '-qishui:0:720.image');
    }
  }
  if (path !== pathname) return origin + path;
}
