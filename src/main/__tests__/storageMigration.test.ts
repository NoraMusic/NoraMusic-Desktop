import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { expect, it } from 'vitest';
import { SqliteStorage } from '../library/storage';

const workerSource = fileURLToPath(new URL('../library/storageWorker.ts', import.meta.url));

it('keeps a readable pre-migration backup and rolls back an incompatible database', async () => {
  const scratch = await realpath(tmpdir());
  const dir = await mkdtemp(join(scratch, 'nora-storage-test-'));
  try {
    const worker = join(dir, 'storage-worker.cjs');
    await build({ entryPoints: [workerSource], outfile: worker, platform: 'node', format: 'cjs', bundle: true });
    const path = join(dir, 'library.sqlite');
    const previous = new DatabaseSync(path);
    try {
      previous.exec(`
        PRAGMA journal_mode = WAL;
        CREATE TABLE documents (namespace TEXT NOT NULL, item TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(namespace, item));
      `);
      previous.prepare('INSERT INTO documents VALUES (?, ?, ?)').run('favorite', 'first', '"first"');
      const storage = new SqliteStorage(worker, path);
      try {
        expect(await storage.read('favorite')).toEqual(['first']);
        await storage.write([{ namespace: 'favorite', id: 'second', value: 'second' }]);
      } finally {
        await storage.close();
      }
      expect(version(previous)).toBe(1);
      expect(previous.prepare('SELECT count(*) AS total FROM documents').get()?.total).toBe(2);
    } finally {
      previous.close();
    }

    const backupFile = `${path}.before-v1.sqlite`;
    const backup = new DatabaseSync(backupFile, { readOnly: true });
    try {
      expect(version(backup)).toBe(0);
      expect(backup.prepare('SELECT body FROM documents').all().map(({ body }) => body)).toEqual(['"first"']);
    } finally {
      backup.close();
    }

    const incompatiblePath = join(dir, 'incompatible.sqlite');
    const incompatible = new DatabaseSync(incompatiblePath);
    try {
      incompatible.exec("CREATE TABLE documents (body TEXT); INSERT INTO documents VALUES ('retained');");
    } finally {
      incompatible.close();
    }
    await expect(new SqliteStorage(worker, incompatiblePath).read('favorite')).rejects.toThrow('Desktop storage');
    for (const file of [incompatiblePath, `${incompatiblePath}.before-v1.sqlite`]) {
      const db = new DatabaseSync(file, { readOnly: true });
      try {
        expect(version(db)).toBe(0);
        expect(db.prepare('SELECT body FROM documents').get()?.body).toBe('retained');
      } finally {
        db.close();
      }
    }
  } finally {
    const target = await realpath(dir);
    if (target === dir && dirname(target) === scratch && basename(target).startsWith('nora-storage-test-')) {
      await rm(target, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    }
  }
}, 10_000);

function version(db: DatabaseSync): number {
  return Number(db.prepare('PRAGMA user_version').get()?.user_version);
}
