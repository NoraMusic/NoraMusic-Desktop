import { randomUUID } from 'node:crypto';
import { HostError } from '../runtime/hostError';
import type { CatalogMethod } from './manifest';

export const MAX_WIRE = 1024 * 1024;
export const RUNNER_WIRE_VERSION = 1;

export type GuestMode = 'nmp' | 'lx' | 'ceru';
export type GuestPhase = CatalogMethod | 'configure' | 'setup' | 'migrate' | 'lx.init' | 'lx.musicUrl' | 'ceru.resolve';
export interface GuestTransport {
  post(message: unknown): void;
  onMessage(receive: (message: unknown) => void): void;
  onExit(receive: () => void): void;
  kill(): void;
}
export type GuestTransportFactory = () => GuestTransport;
export interface HostCallContext {
  phase: GuestPhase;
  signal: AbortSignal;
}
export type GuestRpc = (method: string, args: unknown, context: HostCallContext) => Promise<unknown>;

interface Call {
  id: number;
  phase: GuestPhase;
  settle(error: unknown, value?: unknown): void;
  callbacks: Map<number, AbortController>;
  failure?: HostError;
  requests: number;
}

export class GuestRunner {
  private readonly session = randomUUID();
  private readonly transport: GuestTransport;
  private active?: Call;
  private nextId = 0;
  private tail: Promise<unknown> = Promise.resolve();
  private closed = false;
  private waiting = 0;

  constructor(factory: GuestTransportFactory, private readonly rpc: GuestRpc) {
    this.transport = factory();
    this.transport.onMessage((message) => this.receive(message));
    this.transport.onExit(() => this.close(new HostError('UNKNOWN', '插件运行进程意外退出。', true)));
  }

  get alive(): boolean { return !this.closed; }
  get busy(): boolean { return this.waiting > 0 || this.active !== undefined; }

  start(mode: GuestMode, source: string, info?: object, signal?: AbortSignal, deferSetup = false): Promise<unknown> {
    const phase = mode === 'lx' ? 'lx.init' : deferSetup ? 'configure' : 'setup';
    return this.execute(phase, { type: 'load', mode, phase, source, info: encode(info ?? {}) }, 5000, signal);
  }

  invoke(phase: GuestPhase, input: unknown, budget: number, signal?: AbortSignal): Promise<unknown> {
    return this.execute(phase, { type: 'invoke', phase, encoded: encode(input) }, budget, signal);
  }

  close(error: unknown = new DOMException('Cancelled', 'AbortError')): void {
    if (this.closed) return;
    this.closed = true;
    this.active?.settle(error);
    this.transport.kill();
  }

  private execute(phase: GuestPhase, message: object, budget: number, signal?: AbortSignal): Promise<unknown> {
    if (this.waiting >= 16) return Promise.reject(new HostError('UNKNOWN', '插件请求队列已满。', true));
    this.waiting++;
    const work = this.tail.then(async () => {
      signal?.throwIfAborted();
      if (this.closed) throw new HostError('UNKNOWN', '插件运行进程已关闭。', true);
      return await this.dispatch(phase, message, budget, signal);
    }).finally(() => this.waiting--);
    this.tail = work.catch(() => {});
    return work;
  }

  private dispatch(phase: GuestPhase, message: object, budget: number, signal?: AbortSignal): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const id = ++this.nextId;
      const timeout = setTimeout(() => {
        this.close(this.active?.failure ?? new HostError(
          phase === 'lx.init' ? 'SOURCE_INIT_TIMEOUT' : 'UNKNOWN', '插件运行超时。', true,
        ));
      }, budget);
      const abort = () => this.close(signal?.reason);
      this.active = {
        id, phase, callbacks: new Map(), requests: 0,
        settle: (error, value) => {
          clearTimeout(timeout);
          signal?.removeEventListener('abort', abort);
          for (const callback of this.active?.callbacks.values() ?? []) callback.abort();
          this.active = undefined;
          if (error) reject(error);
          else resolve(value);
        },
      };
      signal?.addEventListener('abort', abort, { once: true });
      try {
        this.send({ ...message, id, budget });
      } catch (error) { this.close(error); }
    });
  }

  private receive(raw: unknown): void {
    if (this.closed || !this.active || !raw || typeof raw !== 'object') return;
    const message = raw as Record<string, unknown>;
    const active = this.active;
    if (message.wire !== RUNNER_WIRE_VERSION || message.session !== this.session || message.id !== active.id) return;
    if (message.type === 'result') {
      try { active.settle(null, decode(message.encoded)); }
      catch { this.close(new HostError('UNKNOWN', '插件返回了无效数据。')); }
    } else if (message.type === 'failed') {
      const error = active.failure ?? new HostError('UNKNOWN', '插件脚本未能完成操作。', true);
      if (active.phase === 'lx.musicUrl' || active.phase === 'ceru.resolve') active.settle(error);
      else this.close(error);
    } else if (message.type === 'hostCancel' && typeof message.rpc === 'number') {
      active.callbacks.get(message.rpc)?.abort();
    } else if (message.type === 'hostCall') {
      void this.hostCall(active, message);
    }
  }

  private async hostCall(active: Call, message: Record<string, unknown>): Promise<void> {
    const { rpc, method, encoded } = message;
    if (typeof rpc !== 'number' || !Number.isSafeInteger(rpc) || active.callbacks.has(rpc) || typeof method !== 'string'
      || active.callbacks.size >= 16 || ++active.requests > 128) {
      this.close(new HostError('UNKNOWN', '插件超出宿主调用限制。'));
      return;
    }
    const controller = new AbortController();
    active.callbacks.set(rpc, controller);
    let response: object;
    try {
      const answer = await this.rpc(method, decode(encoded), { signal: controller.signal, phase: active.phase });
      response = { ok: true, encoded: encode(answer) };
    } catch (error) {
      if (error instanceof HostError && (!active.failure || error.code === 'PLUGIN_PERMISSION_REQUIRED')) active.failure = error;
      response = { ok: false };
    } finally {
      active.callbacks.delete(rpc);
    }
    if (this.active !== active || controller.signal.aborted) return;
    try { this.send({ ...response, type: 'hostResult', id: active.id, rpc }); }
    catch (error) { this.close(error); }
  }

  private send(message: object): void {
    this.transport.post({ ...message, session: this.session, wire: RUNNER_WIRE_VERSION });
  }
}

function encode(value: unknown): string {
  const data = JSON.stringify(value ?? null);
  if (Buffer.byteLength(data) > MAX_WIRE) throw new HostError('UNKNOWN', '插件消息超出大小限制。');
  return data;
}

function decode(input: unknown): unknown {
  if (typeof input !== 'string' || Buffer.byteLength(input) > MAX_WIRE) throw new Error('Invalid wire message');
  return JSON.parse(input);
}
