import { Module } from '@nestjs/common';
import { CnpjRepositoryModule } from '../cnpjs/infrastructure/cnpj-repository.module';
import { BackupInfrastructureModule } from './infrastructure/backup.module';
import { BackupOrchestratorService } from './application/services/backup-orchestrator.service';
import { BackupController } from './presentation/backup.controller';

@Module({
  imports: [CnpjRepositoryModule, BackupInfrastructureModule],
  controllers: [BackupController],
  providers: [BackupOrchestratorService],
})
export class BackupsModule {}
