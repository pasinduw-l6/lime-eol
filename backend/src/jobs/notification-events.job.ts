import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { notificationConfig, NotificationConfig } from '../config';
import { NotificationEventsService } from '../modules/notifications/events/notification-events.service';
import { SCHEDULE, TIME_ZONE } from './schedule';

@Injectable()
export class NotificationEventsJob {
  private readonly logger = new Logger(NotificationEventsJob.name);

  constructor(
    private readonly events: NotificationEventsService,
    @Inject(notificationConfig.KEY) private readonly config: NotificationConfig,
  ) {}

  @Cron(SCHEDULE.events, { name: 'notification-events', timeZone: TIME_ZONE })
  async daily(): Promise<void> {
    if (!this.config.enabled) {
      this.logger.debug('Skipped — NOTIFY_ENABLED is false.');
      return;
    }

    const result = await this.events.daily();
    this.report('daily', result);
  }

  @Cron(SCHEDULE.digest, { name: 'notification-digest', timeZone: TIME_ZONE })
  async weekly(): Promise<void> {
    if (!this.config.enabled) {
      return;
    }

    const result = await this.events.weekly();
    this.report('weekly digest', result);
  }

  private report(
    pass: string,
    result: { dryRun: boolean; found: number; skipped: number; sent: number; failed: number },
  ): void {
    this.logger.log(
      `${result.dryRun ? '[dry run] ' : ''}${pass}: ` +
        `${result.found} found, ${result.skipped} already announced, ` +
        `${result.sent} sent, ${result.failed} failed`,
    );
  }
}
