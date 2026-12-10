import { BsaleDispatchSyncScheduler } from './bsale-dispatch-sync.scheduler';

describe('BsaleDispatchSyncScheduler (S11)', () => {
  const summary = {
    fuseRelations: 1,
    externalShippings: 1,
    closed: 1,
    reviews: 0,
    skipped: 0,
    errors: 0,
    retried: 0,
    recovered: 0,
  };

  it('delegates to the separate sync use case', async () => {
    const sync = { execute: jest.fn().mockResolvedValue(summary) };
    const scheduler = new BsaleDispatchSyncScheduler(sync as any);

    await expect(scheduler.run()).resolves.toEqual(summary);
    expect(sync.execute).toHaveBeenCalledTimes(1);
  });

  it('does not overlap runs and recovers after completion', async () => {
    let release!: (value: typeof summary) => void;
    const pending = new Promise<typeof summary>((resolve) => {
      release = resolve;
    });
    const sync = { execute: jest.fn().mockReturnValue(pending) };
    const scheduler = new BsaleDispatchSyncScheduler(sync as any);

    const first = scheduler.run();
    await expect(scheduler.run()).resolves.toBeNull();
    expect(sync.execute).toHaveBeenCalledTimes(1);

    release(summary);
    await expect(first).resolves.toEqual(summary);
    sync.execute.mockResolvedValue(summary);
    await expect(scheduler.run()).resolves.toEqual(summary);
    expect(sync.execute).toHaveBeenCalledTimes(2);
  });

  it('contains cycle errors so the cron stays alive for the next run', async () => {
    const sync = {
      execute: jest
        .fn()
        .mockRejectedValueOnce(new Error('BSale unavailable'))
        .mockResolvedValueOnce(summary),
    };
    const scheduler = new BsaleDispatchSyncScheduler(sync as any);

    await expect(scheduler.run()).resolves.toBeNull();
    await expect(scheduler.run()).resolves.toEqual(summary);
  });
});
