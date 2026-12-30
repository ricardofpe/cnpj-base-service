import { DeveloperWorkspaceService } from "./application/services/developer-workspace.service";
import { RfbAutoUpdateService } from './application/services/rfb-auto-update.service';
import { RfbUpdateController } from './presentation/controllers/rfb-update.controller';
import { DeveloperWorkspaceController } from "./presentation/controllers/developer-workspace.controller";
import { DigitalPresenceService } from './application/services/digital-presence.service';
import { DigitalPresenceController } from './presentation/controllers/digital-presence.controller';
import { Module } from '@nestjs/common';
import { DatabaseModule } from './infrastructure/database/database.module';
import { BackupInfrastructureModule } from './infrastructure/backup/backup.module';
import { ExternalCnpjModule } from './infrastructure/external/external-cnpj.module';
import { QueryCacheModule } from './infrastructure/cache/cache.module';
import { CnpjProspectingService } from './application/services/cnpj-prospecting.service';
import { CnpjEnrichmentService } from './application/services/cnpj-enrichment.service';
import { AccountantEnrichmentService } from './application/services/accountant-enrichment.service';
import { BackupOrchestratorService } from './application/services/backup-orchestrator.service';
import { SocioInsightService } from './application/services/socio-insight.service';
import { CnpjController } from './presentation/controllers/cnpj.controller';
import { AccountantController } from './presentation/controllers/accountant.controller';
import { BackupController } from './presentation/controllers/backup.controller';
import { SocioController } from './presentation/controllers/socio.controller';

@Module({
  imports: [QueryCacheModule, DatabaseModule, BackupInfrastructureModule, ExternalCnpjModule],
  controllers: [RfbUpdateController, DeveloperWorkspaceController, DigitalPresenceController, CnpjController, AccountantController, SocioController, BackupController],
  providers: [
    DeveloperWorkspaceService,
    RfbAutoUpdateService,
    DigitalPresenceService,
    CnpjProspectingService,
    CnpjEnrichmentService,
    AccountantEnrichmentService,
    SocioInsightService,
    BackupOrchestratorService,
  ],
})
export class AppModule {}

