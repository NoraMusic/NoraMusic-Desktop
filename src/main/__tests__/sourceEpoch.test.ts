import { describe, expect, it } from 'vitest';
import { SourceEpochController } from '../playback/sourceEpoch';

describe('SourceEpochController', () => {
  it('keeps a priority order and invalidates both route and source leases on changes', () => {
    const controller = new SourceEpochController();
    controller.activate('source-a');
    const first = controller.beginResolve();
    expect(controller.isCurrent(first)).toBe(true);

    controller.activate('source-b');
    expect(first.signal.aborted).toBe(true);
    expect(controller.isCurrent(first)).toBe(false);
    expect(controller.snapshot()).toEqual({ activeSourceIds: ['source-a', 'source-b'], activeSourceId: 'source-a', epoch: 2 });

    const second = controller.beginResolve('source-b');
    expect(controller.isCurrent(second)).toBe(true);
    controller.setActiveSourceIds(['source-b', 'source-a']);
    expect(second.signal.aborted).toBe(true);
    expect(controller.snapshot()).toEqual({ activeSourceIds: ['source-b', 'source-a'], activeSourceId: 'source-b', epoch: 3 });

    const third = controller.beginResolve();
    controller.deactivate('source-b');
    expect(third.signal.aborted).toBe(true);
    expect(controller.snapshot().activeSourceIds).toEqual(['source-a']);
    expect(() => controller.beginResolve('source-b')).toThrow();
  });

  it('leaves work in progress when an operation keeps the same order', () => {
    const controller = new SourceEpochController();
    controller.activate('source-a');
    const lease = controller.beginResolve();
    controller.activate('source-a');
    controller.setActiveSourceIds(['source-a']);
    controller.deactivate('absent');
    expect(controller.snapshot().epoch).toBe(1);
    expect(controller.isCurrent(lease)).toBe(true);
    controller.finish(lease.requestId);
    expect(controller.isCurrent(lease)).toBe(false);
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
    expect(controller.snapshot()).toEqual({ activeSourceIds: [], activeSourceId: null, epoch: 2 });
  });
});
