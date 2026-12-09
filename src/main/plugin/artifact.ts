import { createHash, createPublicKey, verify, type KeyObject } from 'node:crypto';
import { open } from 'node:fs/promises';
import { fromBuffer, type Entry, type ZipFile } from 'yauzl';
import { compareVersions, iconMimeForPath, isSafeSvgMarkup, validateNmpManifest, type NmpManifest } from './manifest';
import type { PluginCustomUi } from '../../shared';
import { HostError } from '../runtime/hostError';

const MiB = 1024 * 1024;
export const MAX_ARTIFACT = 10 * MiB;
export const MAX_SCRIPT = 4 * MiB;
export const MAX_UI_HTML = 2 * MiB;
export const MAX_ICON = 128 * 1024;
const DISK_NAME = /^[A-Za-z0-9_.-]{1,128}$/;
const RESERVED_NAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;
const decoder = new TextDecoder('utf-8', { fatal: true });

export const sha256 = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
export const isDigest = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);

export interface PublisherKey { publisherId: string; name: string; publicKey: KeyObject; keyId: string }
export interface NmpArtifact {
  manifest: NmpManifest;
  source: string;
  icon?: string;
  customUi?: PluginCustomUi;
  digest: string;
  principal: string;
  publisher?: PublisherKey;
}

export function readPublisher(input: { publisherId: string; name: string; spki: string }): PublisherKey {
  if (!/^[a-z0-9]+(?:[._-][a-z0-9]+)*$/.test(input.publisherId) || input.publisherId.length > 128
    || typeof input.name !== 'string' || !input.name.trim() || input.name.length > 120
    || typeof input.spki !== 'string' || input.spki.length > 128) throw new Error('Invalid publisher key');
  const der = Buffer.from(input.spki, 'base64');
  const publicKey = createPublicKey({ key: der, type: 'spki', format: 'der' });
  if (publicKey.asymmetricKeyType !== 'ed25519' || publicKey.export({ type: 'spki', format: 'der' }).compare(der) !== 0) {
    throw new Error('Invalid Ed25519 key');
  }
  return { publisherId: input.publisherId, name: input.name.trim(), publicKey, keyId: sha256(der) };
}

export async function readBoundedFile(path: string, maximum: number): Promise<Buffer> {
  const file = await open(path, 'r');
  try {
    const stats = await file.stat();
    if (!stats.isFile() || stats.size < 1 || stats.size > maximum) throw new HostError('UNKNOWN', '文件类型或大小不符合要求。');
    const bytes = Buffer.alloc(stats.size + 1);
    let index = 0;
    while (index < bytes.length) {
      const { bytesRead } = await file.read(bytes, index, bytes.length - index, index);
      if (!bytesRead) break;
      index += bytesRead;
    }
    if (index !== stats.size) throw new HostError('UNKNOWN', '读取时文件发生变化，请重新选择。', true);
    return bytes.subarray(0, index);
  } finally { await file.close(); }
}

export async function inspectArtifact(bytes: Buffer, version: string, keys: ReadonlyMap<string, PublisherKey>): Promise<NmpArtifact> {
  if (!bytes.length || bytes.length > MAX_ARTIFACT) throw invalidArchive();
  const digest = sha256(bytes);
  const files = await readZip(bytes).catch(() => { throw invalidArchive(); });
  const manifestFile = files.get('manifest.json');
  if (!manifestFile || manifestFile.length > 64 * 1024) throw invalidArchive();
  let document: unknown;
  try { document = JSON.parse(decoder.decode(manifestFile)); } catch { throw invalidArchive(); }
  const result = validateNmpManifest(document);
  if (!result.ok) throw new HostError('UNKNOWN', `插件清单无效（${result.errors[0]?.path || 'manifest.json'}）。`);
  const manifest = result.data.manifest;
  if (compareVersions(version, manifest.minAppVersion) < 0) throw new HostError('UNKNOWN', '插件需要更高版本的 NoraMusic。');
  const script = files.get(manifest.entry);
  if (!script?.length || script.length > MAX_SCRIPT) throw invalidArchive();
  let source: string;
  try { source = decoder.decode(script); } catch { throw invalidArchive(); }
  let icon: string | undefined;
  if (manifest.icon) {
    const mime = iconMimeForPath(manifest.icon);
    if (mime) {
      const iconBytes = files.get(manifest.icon);
      if (!iconBytes?.length || iconBytes.length > MAX_ICON) {
        throw new HostError('UNKNOWN', `插件图标无效或缺失（${manifest.icon}）。`);
      }
      if (mime === 'image/svg+xml') {
        let svgText: string;
        try { svgText = decoder.decode(iconBytes); } catch { throw new HostError('UNKNOWN', '插件 SVG 图标编码无效。'); }
        if (!isSafeSvgMarkup(svgText)) throw new HostError('UNKNOWN', '插件 SVG 图标包含不安全内容。');
      }
      icon = `data:${mime};base64,${iconBytes.toString('base64')}`;
    } else {
      icon = manifest.icon;
    }
  }
  let customUi: PluginCustomUi | undefined;
  if (manifest.ui?.home) {
    if (manifest.ui.home.startsWith('https://')) {
      customUi = { kind: 'url', url: manifest.ui.home };
    } else {
      const uiBytes = files.get(manifest.ui.home);
      if (!uiBytes?.length || uiBytes.length > MAX_UI_HTML) {
        throw new HostError('UNKNOWN', `插件自定义页面无效或缺失（${manifest.ui.home}）。`);
      }
      try {
        customUi = { kind: 'html', html: decoder.decode(uiBytes) };
      } catch {
        throw new HostError('UNKNOWN', '插件自定义 HTML 页面编码无效。');
      }
    }
  }
  const signature = files.get('signature.json');
  let publisher: PublisherKey | undefined;
  if (signature) {
    try {
      if (signature.length > 4096) throw new Error();
      const { alg, keyId, signature: value } = JSON.parse(decoder.decode(signature));
      publisher = isDigest(keyId) ? keys.get(keyId) : undefined;
      if (alg !== 'Ed25519' || typeof value !== 'string' || !/^[\w+/]{86}==$/.test(value)
        || !publisher || publisher.publisherId !== manifest.publisherId
        || !verify(null, canonicalArtifact(files), publisher.publicKey, Buffer.from(value, 'base64'))) throw new Error();
    } catch {
      throw new HostError('PLUGIN_SIGNATURE_INVALID', '插件的发布者未受信任，或签名校验失败。');
    }
  }
  return {
    manifest,
    source,
    ...(icon ? { icon } : {}),
    ...(customUi ? { customUi } : {}),
    digest,
    principal: publisher ? `ed25519:${publisher.keyId}` : `local:${digest}`,
    publisher,
  };
}

/** The fixed schema contains only ASCII paths and safe integers, so key order suffices for JCS. */
export function canonicalArtifact(files: ReadonlyMap<string, Uint8Array>): Buffer {
  const entries = [...files].filter(([path]) => path !== 'signature.json')
    .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  return Buffer.from(JSON.stringify({
    files: entries.map(([path, bytes]) => ({ path, sha256: sha256(bytes), sizeBytes: bytes.length })),
    purpose: 'noramusic-nmp-v1',
  }));
}

async function readZip(bytes: Buffer): Promise<Map<string, Buffer>> {
  const zip = await new Promise<ZipFile>((resolve, reject) => {
    fromBuffer(bytes, { lazyEntries: true, autoClose: false, strictFileNames: true, validateEntrySizes: true },
      (error, zip) => error ? reject(error) : resolve(zip));
  });
  try {
    if (zip.entryCount < 2 || zip.entryCount > 256) throw invalidArchive();
    return await new Promise((resolve, reject) => {
      const files = new Map<string, Buffer>();
      const names = new Map<string, string>();
      const fileNames = new Set<string>();
      const explicit = new Set<string>();
      let total = 0;
      zip.once('error', reject);
      zip.once('end', () => resolve(files));
      zip.on('entry', (entry: Entry) => {
        void read(entry).then(() => zip.readEntry()).catch(reject);
      });
      zip.readEntry();
      async function read(entry: Entry) {
        const dir = entry.fileName.endsWith('/');
        const path = dir ? entry.fileName.slice(0, -1) : entry.fileName;
        const parts = path.split('/');
        const lower = path.toLowerCase();
        const mode = (entry.externalFileAttributes >>> 16) & 0o170000;
        if (path.length > 240 || parts.some((name) => !DISK_NAME.test(name) || name.endsWith('.')
            || RESERVED_NAME.test(name)) || explicit.has(lower)
          || (mode !== 0 && mode !== (dir ? 0o040000 : 0o100000))
          || ![0, 8].includes(entry.compressionMethod) || (entry.generalPurposeBitFlag & 1) !== 0
          || (dir && entry.uncompressedSize !== 0)) throw invalidArchive();
        for (let index = 1; index <= parts.length; index++) {
          const prefix = parts.slice(0, index).join('/');
          const key = prefix.toLowerCase();
          const old = names.get(key);
          if ((old && old !== prefix) || fileNames.has(key) || (index === parts.length && old && !dir)) throw invalidArchive();
          names.set(key, prefix);
        }
        explicit.add(lower);
        if (dir) return;
        fileNames.add(lower);
        total += entry.uncompressedSize;
        if (total > 32 * MiB) throw invalidArchive();
        const stream = await new Promise<NodeJS.ReadableStream>((resolve, reject) => {
          zip.openReadStream(entry, (error, stream) => error ? reject(error) : resolve(stream));
        });
        const chunks: Buffer[] = [];
        let count = 0;
        for await (const value of stream) {
          const chunk = Buffer.from(value);
          count += chunk.length;
          if (count > entry.uncompressedSize) throw invalidArchive();
          chunks.push(chunk);
        }
        files.set(path, Buffer.concat(chunks, count));
      }
    });
  } finally { zip.close(); }
}

function invalidArchive(): HostError { return new HostError('UNKNOWN', '插件包格式无效，或超出了大小限制。'); }
