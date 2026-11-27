import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { notificationConfig, NotificationConfig } from '../config';
import { NotificationsService } from '../modules/notifications/notifications.service';
import { SCHEDULE, TIME_ZONE } from './schedule';

@Injectable()
export class NotificationsJob {
  private readonly logger = new Logger(NotificationsJob.name);

  constructor(
    private readonly notifications: NotificationsService,
    @Inject(notificationConfig.KEY) private readonly config: NotificationConfig,
  ) {}

  @Cron(SCHEDULE.reminders, { name: 'notifications', timeZone: TIME_ZONE })
  async run(): Promise<void> {
    if (!this.config.enabled) {
      this.logger.debug('Skipped — NOTIFY_ENABLED is false.');
      return;
    }

    const result = await this.notifications.run();

    this.logger.log(
      `${result.dryRun ? '[dry run] ' : ''}` +
        `${result.found} due, ${result.skipped} already announced, ` +
        `${result.sent} sent, ${result.failed} failed` +
        `${result.asDigest ? ' (as a digest)' : ''}`,
    );
  }
}
