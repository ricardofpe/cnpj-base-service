import { Module } from '@nestjs/common';
import { ExternalCnpjModule } from './infrastructure/external/external-cnpj.module';
import { CnpjEnrichmentService } from './application/services/cnpj-enrichment.service';
import { CnpjProspectingService } from './application/services/cnpj-prospecting.service';
import { CnpjRepositoryModule } from './infrastructure/cnpj-repository.module';
import { CnpjController } from './presentation/cnpj.controller';

@Module({
  imports: [CnpjRepositoryModule, ExternalCnpjModule],
  controllers: [CnpjController],
  providers: [CnpjProspectingService, CnpjEnrichmentService],
})
export class CnpjsModule {}
