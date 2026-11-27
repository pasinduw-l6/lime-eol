import { Module } from '@nestjs/common';
import { EolSyncModule } from '../modules/eol-sync/eol-sync.module';
import { IssueTrackerModule } from '../modules/issue-tracker/issue-tracker.module';
import { SourceCodeModule } from '../modules/source-code/source-code.module';
import { VersionFileModule } from '../modules/version-file/version-file.module';
import { NotificationsModule } from '../modules/notifications/notifications.module';
import { SecurityModule } from '../modules/security/security.module';
import { EolSyncJob } from './eol-sync.job';
import { SbomJob } from './sbom.job';
import { JiraSyncJob } from './jira-sync.job';
import { NotificationEventsJob } from './notification-events.job';
import { NotificationsJob } from './notifications.job';
import { SourceCodeJob } from './source-code.job';
import { VersionFileJob } from './version-file.job';
import { WorkerHeartbeatService } from './worker-heartbeat.service';
import { CatchUpService } from './catch-up.service';

@Module({
  imports: [NotificationsModule, IssueTrackerModule, EolSyncModule, VersionFileModule, SourceCodeModule, SecurityModule],
  providers: [
    SbomJob,
    WorkerHeartbeatService,
    NotificationsJob,
    NotificationEventsJob,
    JiraSyncJob,
    EolSyncJob,
    VersionFileJob,
    SourceCodeJob,
    CatchUpService,
  ],
})
export class JobsModule {}
