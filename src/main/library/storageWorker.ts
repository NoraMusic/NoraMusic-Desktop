import { parentPort, workerData, type MessagePort } from 'node:worker_threads';
import { backup, DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { mkdirSync, renameSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';

const port = parentPort;
if (!port) throw new Error('Missing storage worker port');
void start(port, workerData.path as string).catch(() => {
  port.postMessage({ id: 0, ok: false });
  port.close();
});

async function start(port: MessagePort, path: string): Promise<void> {
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA busy_timeout = 3000;');
    const version = Number(db.prepare('PRAGMA user_version').get()?.user_version);
    if (version !== 0 && version !== 1) throw new Error('Unsupported desktop storage schema');
    const { select, upsert, remove } = version === 0 ? await migrateToV1(db, path) : statements(db);
    port.on('message', (request) => {
      const { id, method } = request;
      try {
        let value: unknown;
        if (method === 'read') {
          value = select.all(request.namespace).map((row) => JSON.parse(row.body as string));
        } else if (method === 'write') {
          transaction(db, () => {
            for (const row of request.entries) {
              if (row.value === undefined) remove.run(row.namespace, row.id);
              else upsert.run(row.namespace, row.id, JSON.stringify(row.value));
            }
          });
        } else if (method === 'close') {
          db.close();
          port.postMessage({ id, ok: true });
          port.close();
          return;
        } else throw new Error('Unknown storage operation');
        port.postMessage({ id, ok: true, value });
      } catch {
        port.postMessage({ id, ok: false });
      }
    });
    port.postMessage({ id: 0, ok: true });
  } catch (error) {
    db.close();
    throw error;
  }
}

async function migrateToV1(db: DatabaseSync, path: string) {
  const initialized = db.prepare("SELECT 1 FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' LIMIT 1").get();
  if (initialized) await saveMigrationBackup(db, `${path}.before-v1.sqlite`);
  return transaction(db, () => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS documents (
        namespace TEXT NOT NULL,
        item TEXT NOT NULL,
        body TEXT NOT NULL CHECK(json_valid(body)),
        PRIMARY KEY(namespace, item)
      ) STRICT;
    `);
    const prepared = statements(db);
    db.exec('PRAGMA user_version = 1');
    return prepared;
  });
}

function statements(db: DatabaseSync) {
  return {
    select: db.prepare('SELECT body FROM documents WHERE namespace = ?'),
    upsert: db.prepare(`
      INSERT INTO documents (namespace, item, body) VALUES (?, ?, ?)
      ON CONFLICT(namespace, item) DO UPDATE SET body = excluded.body
    `),
    remove: db.prepare('DELETE FROM documents WHERE namespace = ? AND item = ?'),
  };
}

function transaction<T>(db: DatabaseSync, write: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const value = write();
    db.exec('COMMIT');
    return value;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

async function saveMigrationBackup(db: DatabaseSync, target: string): Promise<void> {
  const temporary = `${target}.${randomUUID()}.tmp`;
  try {
    await backup(db, temporary);
    const copy = new DatabaseSync(temporary);
    try {
      const mode = copy.prepare('PRAGMA journal_mode = DELETE').get()?.journal_mode;
      const check = copy.prepare('PRAGMA quick_check').all();
      if (mode !== 'delete' || check.length !== 1 || check[0].quick_check !== 'ok') {
        throw new Error('Desktop storage backup failed validation');
      }
    } finally {
      copy.close();
    }
    renameSync(temporary, target);
  } finally {
    rmSync(temporary, { force: true });
  }
}
