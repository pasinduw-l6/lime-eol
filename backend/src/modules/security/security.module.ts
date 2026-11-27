import { Module } from '@nestjs/common';
import { AccessModule } from '../access/access.module';
import { IntegrationsModule } from '../integrations/integrations.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { SbomScannerService } from './sbom-scanner.service';
import { SecurityAlertsService } from './security-alerts.service';
import { SecurityController } from './security.controller';
import { SecurityService } from './security.service';
import { VulnMatcherService } from './vuln-matcher.service';

/** SBOMs of each project's services and the vulnerabilities in them. */
@Module({
  imports: [AccessModule, IntegrationsModule, NotificationsModule],
  controllers: [SecurityController],
  providers: [SbomScannerService, VulnMatcherService, SecurityAlertsService, SecurityService],
  exports: [SecurityService],
})
export class SecurityModule {}
