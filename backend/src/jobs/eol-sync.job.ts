import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { EolSyncService } from '../modules/eol-sync/eol-sync.service';
import { SCHEDULE, TIME_ZONE } from './schedule';

@Injectable()
export class EolSyncJob {
  private readonly logger = new Logger(EolSyncJob.name);

  constructor(private readonly sync: EolSyncService) {}

  @Cron(SCHEDULE.eolSync, { name: 'eol-sync', timeZone: TIME_ZONE })
  async run(): Promise<void> {
    const result = await this.sync.run();

    for (const failure of result.failures) {
      this.logger.warn(`${failure.technology}: ${failure.reason}`);
    }
  }
}
