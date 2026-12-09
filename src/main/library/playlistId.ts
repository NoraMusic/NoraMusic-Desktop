export function isLibraryPlaylistId(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 128 || Buffer.byteLength(value) > 128) return false;
  // Mobile uses a platform ID for saved catalogs and a SHA-256 fingerprint for JSON imports.
  return /^[\w-]+$/.test(value)
    || /^catalog-playlist:[a-z0-9_-]{1,32}:[^\s/\\\x00-\x1f\x7f]+$/.test(value)
    || /^json:[a-f0-9]{64}$/.test(value);
}
