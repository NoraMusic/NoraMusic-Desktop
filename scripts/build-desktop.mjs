import { createPublicKey } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { build } from 'esbuild';

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await buildDesktop(process.env.NORA_OFFICIAL_PUBLISHERS_FILE);
}

async function buildDesktop(publishersFile) {
  const official = await readOfficialPublishers(publishersFile);
  await Promise.all([
    build({
      entryPoints: {
        main: 'src/main/electron.ts',
        preload: 'src/preload/index.ts',
        'audio-preload': 'src/preload/audio.ts',
        'storage-worker': 'src/main/library/storageWorker.ts',
        'plugin-runner': 'src/main/plugin/runnerEntry.ts',
      },
      outdir: 'dist/desktop',
      outExtension: { '.js': '.cjs' },
      bundle: true,
      sourcemap: true,
      platform: 'node',
      target: 'node24',
      define: { NORA_OFFICIAL_PUBLISHERS: JSON.stringify(official) },
      external: ['electron', 'music-metadata', 'quickjs-emscripten', 'yauzl', 'ipaddr.js'],
    }),
    build({
      entryPoints: ['src/audio/index.ts'],
      outfile: 'dist/desktop/audio.js',
      bundle: true,
      sourcemap: true,
      platform: 'browser',
      target: 'es2022',
    }),
  ]);
}

export async function readOfficialPublishers(path) {
  if (!path) return [];
  const rows = JSON.parse(await readFile(path, 'utf8'));
  if (!Array.isArray(rows) || rows.length < 1 || rows.length > 128) {
    throw new Error('NORA_OFFICIAL_PUBLISHERS_FILE requires between 1 and 128 public publisher records');
  }
  const seen = new Set();
  return rows.map(({ publisherId, name, spki }) => {
    if (typeof publisherId !== 'string' || publisherId.length > 128 || !/^[a-z0-9]+(?:[._-][a-z0-9]+)*$/.test(publisherId)
      || typeof name !== 'string' || !name.trim() || name.length > 120
      || typeof spki !== 'string' || spki.length > 128) throw new Error('Invalid official publisher record');
    const der = Buffer.from(spki, 'base64');
    const key = createPublicKey({ key: der, type: 'spki', format: 'der' });
    if (key.asymmetricKeyType !== 'ed25519' || key.export({ type: 'spki', format: 'der' }).compare(der) !== 0 || seen.has(spki)) {
      throw new Error('Expected a unique Ed25519 SPKI public key');
    }
    if (der.toString('base64') !== spki) throw new Error('Expected canonical Base64 for the SPKI public key');
    seen.add(spki);
    return { publisherId, name: name.trim(), spki };
  });
}
