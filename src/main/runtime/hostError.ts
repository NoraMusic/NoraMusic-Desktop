import { randomUUID } from 'node:crypto';
import type { DesktopError, Result, TrackKey } from '../../shared';

export class HostError extends Error {
  constructor(
    readonly code: DesktopError['code'],
    message: string,
    readonly retryable = false,
    readonly action?: DesktopError['action'],
    readonly targetId?: string,
  ) {
    super(message);
  }
}

export function errorResult(problem: unknown): DesktopError {
  if (problem instanceof HostError) {
    const { code, message, retryable, action, targetId } = problem;
    return { code, message, retryable, action, targetId };
  }
  if (problem instanceof Error && problem.name === 'AbortError') {
    return { code: 'CANCELLED', message: '操作已取消', retryable: true };
  }
  return { code: 'UNKNOWN', message: '主进程未能完成操作，请重试。', retryable: true, traceId: randomUUID() };
}

export function ok<T>(data: T): Result<T> {
  return { ok: true, data };
}

export function invalid(message = '命令参数无效'): never {
  throw new HostError('UNKNOWN', message);
}

export function record(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) return invalid();
  return value as Record<string, unknown>;
}

export function text(value: unknown, max = 128): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /\u0000/.test(value)) return invalid();
  return value.trim();
}

export function flag(value: unknown): boolean {
  return typeof value === 'boolean' ? value : invalid();
}

export function integer(value: unknown, min: number, max = Number.MAX_SAFE_INTEGER): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) return invalid();
  return value;
}

export function enumValue<T extends string>(value: unknown, options: readonly T[]): T {
  return typeof value === 'string' && options.includes(value as T) ? value as T : invalid();
}

export function readTrackKey(value: unknown): TrackKey {
  const key = record(value);
  if (key.kind === 'local') return { kind: 'local', fileId: text(key.fileId) };
  if (key.kind !== 'remote') return invalid();
  const platform = text(key.platform);
  if (!/^[a-z0-9._-]{1,128}$/.test(platform)) return invalid();
  return { kind: 'remote', platform, trackId: text(key.trackId, 256) };
}
