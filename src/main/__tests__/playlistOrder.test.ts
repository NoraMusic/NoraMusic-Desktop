import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { applyCloudCollections } from '../cloud/applyCloudCollections';
import { parseSnapshot, projectLibrary } from '../cloud/cloudEntities';
import { LibraryService } from '../library/libraryService';
import type { DesktopStorage, StorageEntry } from '../library/storage';

class MemoryStorage implements DesktopStorage {
  readonly rows = new Map<string, Map<string, unknown>>();
  readonly writes: StorageEntry[][] = [];

  async read<T>(namespace: string): Promise<T[]> {
    const bucket = this.rows.get(namespace);
    return bucket ? ([...bucket.values()] as T[]) : [];
  }

  async write(entries: StorageEntry[]): Promise<void> {
    this.writes.push(entries);
    for (const entry of entries) {
      let bucket = this.rows.get(entry.namespace);
      if (!bucket) {
        bucket = new Map();
        this.rows.set(entry.namespace, bucket);
      }
      if (entry.value === undefined) bucket.delete(entry.id);
      else bucket.set(entry.id, structuredClone(entry.value));
    }
  }
}

describe('playlist ordering & cloud sync', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length) {
      rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  function makeArtDir(): string {
    const dir = mkdtempSync(join(tmpdir(), 'nora-pl-order-'));
    tempDirs.push(dir);
    return dir;
  }

  it('places newly created playlists first right after favorites and persists order on single-row reorder', async () => {
    const storage = new MemoryStorage();
    const artDir = makeArtDir();
    const service = new LibraryService(storage, artDir, () => {});
    await service.restore();

    const first = await service.createPlaylist('旧歌单');
    const second = await service.createPlaylist('中歌单');
    const third = await service.createPlaylist('新歌单');

    expect(service.snapshot().playlists.map((p) => p.id)).toEqual([
      'pl_fav',
      third.id,
      second.id,
      first.id,
    ]);

    // Reordering writes ONLY the single playlistOrder row, leaving playlist rows untouched
    const writesBefore = storage.writes.length;
    await service.reorderPlaylists([first.id, third.id, second.id]);
    const reorderWrite = storage.writes[writesBefore];
    expect(reorderWrite).toHaveLength(1);
    expect(reorderWrite[0].namespace).toBe('playlistOrder');
    expect(reorderWrite[0].id).toBe('default');

    // Re-restoring from storage preserves the exact custom order
    const restored = new LibraryService(storage, artDir, () => {});
    await restored.restore();
    expect(restored.snapshot().playlists.map((p) => p.id)).toEqual([
      'pl_fav',
      first.id,
      third.id,
      second.id,
    ]);

    // Creating a new playlist afterwards prepends it while preserving existing relative order
    const newest = await restored.createPlaylist('最新歌单');
    expect(restored.snapshot().playlists.map((p) => p.id)).toEqual([
      'pl_fav',
      newest.id,
      first.id,
      third.id,
      second.id,
    ]);
  });

  it('projects, parses, and applies playlist-order cloud entity across devices', async () => {
    const storageA = new MemoryStorage();
    const serviceA = new LibraryService(storageA, makeArtDir(), () => {});
    await serviceA.restore();

    const p1 = await serviceA.createPlaylist('A');
    const p2 = await serviceA.createPlaylist('B');
    await serviceA.reorderPlaylists([p1.id, p2.id]);

    const projected = projectLibrary(serviceA);
    const orderEntity = projected.get('playlist-order/default');
    expect(orderEntity?.type).toBe('playlist-order');
    expect(orderEntity?.type === 'playlist-order' && orderEntity.value?.ids).toEqual([p1.id, p2.id]);

    // Simulate Device B receiving snapshot containing p1, p2, and playlist-order
    const parsed = parseSnapshot({
      schemaVersion: 1,
      cursor: 3,
      tombstones: [],
      entities: [
        { entityType: 'library-playlist', entityId: p2.id, version: 1, payload: { title: 'B', description: '', tracks: [], createdAtMs: 2000 } },
        { entityType: 'library-playlist', entityId: p1.id, version: 2, payload: { title: 'A', description: '', tracks: [], createdAtMs: 1000 } },
        { entityType: 'playlist-order', entityId: 'default', version: 3, payload: { ids: [p1.id, p2.id], updatedAtMs: 3000 } },
      ],
    });

    const storageB = new MemoryStorage();
    const serviceB = new LibraryService(storageB, makeArtDir(), () => {});
    await serviceB.restore();
    const start = projectLibrary(serviceB);
    await serviceB.applyCloudCollections(() =>
      applyCloudCollections(serviceB, start, projectLibrary(serviceB), parsed.rows, new Map(), () => ({
        namespace: 'cloud',
        id: 'baseline',
        value: [],
      }))
    );

    expect(serviceB.snapshot().playlists.map((p) => p.id)).toEqual(['pl_fav', p1.id, p2.id]);
  });
});
