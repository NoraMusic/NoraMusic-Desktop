export interface SourceEpochSnapshot {
  activeSourceId: string | null;
  epoch: number;
}

export interface ResolveLease {
  requestId: string;
  sourceId: string;
  epoch: number;
  signal: AbortSignal;
}

interface PendingResolve {
  sourceId: string;
  epoch: number;
  controller: AbortController;
}

/**
 * Owns the source generation used to reject late resolver results.
 *
 * A source change invalidates every pending lease before publishing the new
 * snapshot. Callers still need to check `isCurrent` after an awaited result.
 */
export class SourceEpochController {
  private activeSourceId: string | null = null;
  private epoch = 0;
  private nextRequest = 0;
  private pending = new Map<string, PendingResolve>();

  snapshot(): SourceEpochSnapshot {
    return {
      activeSourceId: this.activeSourceId,
      epoch: this.epoch,
    };
  }

  activate(sourceId: string): SourceEpochSnapshot {
    const normalized = sourceId.trim();
    if (!normalized) throw new Error('sourceId is required');
    this.cancelPending();
    this.activeSourceId = normalized;
    this.epoch += 1;
    return this.snapshot();
  }

  deactivate(): SourceEpochSnapshot {
    this.cancelPending();
    this.activeSourceId = null;
    this.epoch += 1;
    return this.snapshot();
  }

  beginResolve(): ResolveLease {
    if (!this.activeSourceId) throw new Error('No active source');
    const requestId = `resolve_${++this.nextRequest}`;
    const controller = new AbortController();
    const pending: PendingResolve = {
      sourceId: this.activeSourceId,
      epoch: this.epoch,
      controller,
    };
    this.pending.set(requestId, pending);
    return {
      requestId,
      sourceId: pending.sourceId,
      epoch: pending.epoch,
      signal: controller.signal,
    };
  }

  cancel(requestId: string): boolean {
    const pending = this.pending.get(requestId);
    if (!pending) return false;
    pending.controller.abort();
    this.pending.delete(requestId);
    return true;
  }

  finish(requestId: string): void {
    this.pending.delete(requestId);
  }

  isCurrent(lease: Pick<ResolveLease, 'requestId' | 'sourceId' | 'epoch'>): boolean {
    const pending = this.pending.get(lease.requestId);
    return (
      pending !== undefined &&
      pending.sourceId === lease.sourceId &&
      pending.epoch === lease.epoch &&
      this.activeSourceId === lease.sourceId &&
      this.epoch === lease.epoch &&
      !pending.controller.signal.aborted
    );
  }

  cancelPending(): void {
    for (const pending of this.pending.values()) pending.controller.abort();
    this.pending.clear();
  }

  pendingCount(): number {
    return this.pending.size;
  }
}
