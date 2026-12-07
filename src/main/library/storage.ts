import { Worker } from 'node:worker_threads';

export interface StorageEntry {
  namespace: string;
  id: string;
  value?: unknown;
}

export interface DesktopStorage {
  read<T>(namespace: string): Promise<T[]>;
  write(entries: StorageEntry[]): Promise<void>;
}

export class SqliteStorage implements DesktopStorage {
  private nextId = 0;
  private closed = false;
  private pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
  private ready: Promise<unknown>;
  private worker: Worker;

  constructor(workerPath: string, databasePath: string) {
    this.worker = new Worker(workerPath, { workerData: { path: databasePath } });
    this.ready = new Promise((resolve, reject) => this.pending.set(0, { resolve, reject }));
    this.worker.on('message', ({ id, ok, value }) => {
      const waiting = this.pending.get(id);
      if (!waiting) return;
      this.pending.delete(id);
      if (ok) waiting.resolve(value);
      else waiting.reject(new Error('Desktop storage operation failed'));
    });
    this.worker.on('error', () => this.fail());
    this.worker.on('exit', () => this.fail());
  }

  async read<T>(namespace: string): Promise<T[]> {
    return await this.call('read', { namespace }) as T[];
  }

  async write(entries: StorageEntry[]): Promise<void> {
    if (entries.length) await this.call('write', { entries });
  }

  async close(): Promise<void> {
    if (!this.closed) await this.call('close');
  }

  private async call(method: string, payload = {}): Promise<unknown> {
    await this.ready;
    if (this.closed) throw new Error('Desktop storage is closed');
    const id = ++this.nextId;
    return await new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      try {
        this.worker.postMessage({ id, method, ...payload });
      } catch (error) {
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  private fail(): void {
    this.closed = true;
    for (const waiting of this.pending.values()) waiting.reject(new Error('Desktop storage worker exited'));
    this.pending.clear();
  }
}
