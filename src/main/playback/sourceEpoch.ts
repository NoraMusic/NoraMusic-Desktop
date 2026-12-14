export interface SourceEpochSnapshot {
  activeSourceIds: string[];
  activeSourceId: string | null;
  epoch: number;
}

export interface ResolveLease {
  requestId: string;
  sourceId?: string;
  epoch: number;
  signal: AbortSignal;
}

interface PendingResolve {
  sourceId?: string;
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
  private activeSourceIds: string[] = [];
  private epoch = 0;
  private nextRequest = 0;
  private pending = new Map<string, PendingResolve>();

  snapshot(): SourceEpochSnapshot {
    return {
      activeSourceIds: [...this.activeSourceIds],
      activeSourceId: this.activeSourceIds[0] ?? null,
      epoch: this.epoch,
    };
  }

  activate(sourceId: string): SourceEpochSnapshot {
    const normalized = sourceId.trim();
    if (!normalized) throw new Error('sourceId is required');
    return this.has(normalized) ? this.snapshot() : this.setActiveSourceIds([...this.activeSourceIds, normalized]);
  }

  deactivate(sourceId?: string): SourceEpochSnapshot {
    return this.setActiveSourceIds(sourceId === undefined ? [] : this.activeSourceIds.filter((id) => id !== sourceId));
  }

  has(sourceId: string): boolean {
    return this.activeSourceIds.includes(sourceId);
  }

  setActiveSourceIds(sourceIds: readonly string[]): SourceEpochSnapshot {
    if (new Set(sourceIds).size !== sourceIds.length || sourceIds.some((id) => !id.trim())) {
      throw new Error('Source IDs must be unique and nonempty');
    }
    if (sourceIds.length === this.activeSourceIds.length && sourceIds.every((id, index) => id === this.activeSourceIds[index])) {
      return this.snapshot();
    }
    this.activeSourceIds = [...sourceIds];
    this.invalidate();
    return this.snapshot();
  }

  invalidate(): void {
    this.epoch += 1;
    this.cancelPending();
  }

  /** A lease without a source ID covers the complete fallback sequence. */
  beginResolve(sourceId?: string): ResolveLease {
    if (!this.activeSourceIds.length || (sourceId !== undefined && !this.has(sourceId))) throw new Error('No active source');
    const requestId = `resolve_${++this.nextRequest}`;
    const controller = new AbortController();
    const pending: PendingResolve = {
      sourceId,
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
    this.pending.delete(requestId);
    pending.controller.abort();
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
      (lease.sourceId === undefined || this.has(lease.sourceId)) &&
      this.epoch === lease.epoch &&
      !pending.controller.signal.aborted
    );
  }

  cancelPending(): void {
    const pending = this.pending;
    this.pending = new Map();
    for (const resolve of pending.values()) resolve.controller.abort();
  }

  pendingCount(): number {
    return this.pending.size;
  }
}
