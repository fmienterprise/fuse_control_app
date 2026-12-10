import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import {
  SyncBsaleDispatchesResult,
  SyncBsaleDispatchesUseCase,
} from '../application/use-cases/sync-bsale-dispatches.use-case';

function cronExpression(): string {
  const minutes = Number.parseInt(process.env.BSALE_DISPATCH_SYNC_INTERVAL_MINUTES ?? '10', 10);
  if (!Number.isFinite(minutes) || minutes <= 0) return '*/10 * * * *';
  if (minutes >= 60) return '0 * * * *';
  return `*/${minutes} * * * *`;
}

/** Separate reverse-dispatch cron; the existing BSale document poller is untouched. */
@Injectable()
export class BsaleDispatchSyncScheduler {
  private readonly logger = new Logger(BsaleDispatchSyncScheduler.name);
  private running = false;

  constructor(private readonly syncDispatches: SyncBsaleDispatchesUseCase) {}

  @Cron(cronExpression())
  async handleCron(): Promise<void> {
    await this.run();
  }

  async run(): Promise<SyncBsaleDispatchesResult | null> {
    if (this.running) return null;
    this.running = true;
    try {
      const result = await this.syncDispatches.execute();
      this.logger.log(
        `[BSALE DISPATCH SYNC] relations=${result.fuseRelations} external=${result.externalShippings} ` +
          `closed=${result.closed} reviews=${result.reviews} skipped=${result.skipped} ` +
          `retried=${result.retried} recovered=${result.recovered} errors=${result.errors}`,
      );
      return result;
    } catch (err: any) {
      this.logger.error(`[BSALE DISPATCH SYNC] ${String(err?.message || err)}`);
      return null;
    } finally {
      this.running = false;
    }
  }
}
