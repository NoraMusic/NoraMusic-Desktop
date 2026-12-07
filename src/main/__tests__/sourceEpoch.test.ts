import { describe, expect, it } from 'vitest';
import { SourceEpochController } from '../playback/sourceEpoch';

describe('SourceEpochController', () => {
  it('invalidates old resolve leases when the active source changes', () => {
    const controller = new SourceEpochController();
    controller.activate('source-a');
    const first = controller.beginResolve();
    expect(controller.isCurrent(first)).toBe(true);

    controller.activate('source-b');
    expect(first.signal.aborted).toBe(true);
    expect(controller.isCurrent(first)).toBe(false);

    const second = controller.beginResolve();
    expect(controller.isCurrent(second)).toBe(true);
    controller.finish(second.requestId);
    expect(controller.isCurrent(second)).toBe(false);
  });

  it('cancels all pending work when the source is deactivated', () => {
    const controller = new SourceEpochController();
    controller.activate('source-a');
    const first = controller.beginResolve();
    const second = controller.beginResolve();
    expect(controller.pendingCount()).toBe(2);

    controller.deactivate();
    expect(first.signal.aborted).toBe(true);
    expect(second.signal.aborted).toBe(true);
    expect(controller.pendingCount()).toBe(0);
    expect(controller.snapshot()).toEqual({ activeSourceId: null, epoch: 2 });
  });
});
