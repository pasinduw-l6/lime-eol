import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { EolSyncJob } from './eol-sync.job';
import { NotificationEventsJob } from './notification-events.job';
import { NotificationsJob } from './notifications.job';
import { SbomJob } from './sbom.job';
import { missedToday, SCHEDULE } from './schedule';

const START_DELAY_MS = 60 * 1000;

/**
 * The server is not on all day. When the worker starts after a daily job's time, that job
 * runs once, a minute after start-up, in schedule order. Re-running is safe: the sync only
 * refreshes data and the notification passes skip whatever they already announced.
 * Set JOBS_CATCH_UP=false to turn it off.
 */
@Injectable()
export class CatchUpService implements OnApplicationBootstrap {
  private readonly logger = new Logger(CatchUpService.name);

  constructor(
    private readonly eolSync: EolSyncJob,
    private readonly reminders: NotificationsJob,
    private readonly events: NotificationEventsJob,
    private readonly sbom: SbomJob,
  ) {}

  onApplicationBootstrap(): void {
    if (process.env['JOBS_CATCH_UP'] === 'false') return;
    setTimeout(() => void this.run(), START_DELAY_MS).unref();
  }

  async run(now = new Date()): Promise<void> {
    const jobs: [string, string, () => Promise<void>][] = [
      ['eol-sync', SCHEDULE.eolSync, () => this.eolSync.run()],
      ['notifications', SCHEDULE.reminders, () => this.reminders.run()],
      ['sbom-scan', SCHEDULE.sbomScan, () => this.sbom.scan()],
      ['sbom-digest', SCHEDULE.sbomDigest, () => this.sbom.digest()],
      ['notification-events', SCHEDULE.events, () => this.events.daily()],
      ['notification-digest', SCHEDULE.digest, () => this.events.weekly()],
    ];

    for (const [name, cron, run] of jobs) {
      if (!missedToday(cron, now)) continue;
      this.logger.log(`${name}: its time (${cron}) passed before the worker started, running it now`);
      try {
        await run();
      } catch (error) {
        this.logger.error(`${name} catch-up failed: ${(error as Error).message}`);
      }
    }
  }
}
