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
  controllers: [CnpjController, AccountantController, SocioController, BackupController],
  providers: [
    CnpjProspectingService,
    CnpjEnrichmentService,
    AccountantEnrichmentService,
    SocioInsightService,
    BackupOrchestratorService,
  ],
})
export class AppModule {}
