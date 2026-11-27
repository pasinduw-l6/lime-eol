import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { SecurityService } from '../modules/security/security.service';
import { SCHEDULE, TIME_ZONE } from './schedule';

@Injectable()
export class SbomJob {
  private readonly logger = new Logger(SbomJob.name);

  constructor(private readonly security: SecurityService) {}

  /** 10:00: read every service's PROD branch, check for vulnerabilities, alert Critical and KEV straight away. */
  @Cron(SCHEDULE.sbomScan, { name: 'sbom-scan', timeZone: TIME_ZONE })
  async scan(): Promise<void> {
    const run = await this.security.runAll();
    for (const m of run.messages) this.logger.warn(m);
  }

  /** 10:45: the summary of High findings, escalations, and on Mondays the not-Exact reminder. */
  @Cron(SCHEDULE.sbomDigest, { name: 'sbom-digest', timeZone: TIME_ZONE })
  async digest(): Promise<void> {
    const result = await this.security.dailyAlerts();
    this.logger.log(`security summary: ${result.sent} sent, ${result.skipped} already sent`);
  }
}
